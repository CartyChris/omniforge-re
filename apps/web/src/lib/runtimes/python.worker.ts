/// <reference lib="webworker" />
/**
 * Python (CPython 3.14 via Pyodide, MPL-2.0) in a Web Worker. The interpreter + stdlib are self-hosted under /runtimes/pyodide/<v>/;
 * extra packages Pyodide builds (numpy, pandas, matplotlib …) load from its jsDelivr CDN when imported, pure-Python wheels from PyPI
 * via micropip. Runs under the app's CSP (script-src 'self' 'wasm-unsafe-eval') — no eval needed.
 */
import { PYODIDE_PACKAGES_URL, pyodideFiles, type WorkerJob, type WorkerReply } from "./protocol";

interface PyProxyLike { toJs(o?: unknown): unknown; destroy(): void }
interface Pyodide {
  version: string;
  FS: { mkdirTree(p: string): void; writeFile(p: string, d: string | Uint8Array): void; analyzePath(p: string): { exists: boolean } };
  setStdout(o: { write: (b: Uint8Array) => number }): void; setStderr(o: { write: (b: Uint8Array) => number }): void; setStdin(o: { stdin: () => string | undefined | null }): void;
  loadPackagesFromImports(code: string, o?: { messageCallback?: (m: string) => void; errorCallback?: (m: string) => void }): Promise<unknown>;
  loadPackage(names: string[], o?: { messageCallback?: (m: string) => void; errorCallback?: (m: string) => void }): Promise<unknown>;
  runPythonAsync(code: string, o?: { globals?: unknown }): Promise<unknown>;
  globals: { get(k: string): unknown; set(k: string, v: unknown): void };
  toPy(v: unknown): unknown;
}

const post = (m: WorkerReply) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(m);
let py: Promise<Pyodide> | null = null;
let current = 0;
const dec = { out: new TextDecoder(), err: new TextDecoder() };

function load(): Promise<Pyodide> {
  return (py ??= (async () => {
    const { loader, indexURL } = await pyodideFiles();
    const mod = (await import(/* @vite-ignore */ loader)) as { loadPyodide(o: object): Promise<Pyodide> };
    const p = await mod.loadPyodide({ indexURL, packageBaseUrl: PYODIDE_PACKAGES_URL, env: { HOME: "/home/pyodide", MPLBACKEND: "Agg" } });
    p.setStdout({ write: (b) => { post({ id: current, type: "out", stream: "stdout", text: dec.out.decode(b, { stream: true }) }); return b.length; } });
    p.setStderr({ write: (b) => { post({ id: current, type: "out", stream: "stderr", text: dec.err.decode(b, { stream: true }) }); return b.length; } });
    await p.runPythonAsync(RUNNER);
    return p;
  })().catch((e) => { py = null; throw e; }));
}

// The runner: a fresh __main__ namespace per run, the files in /home/pyodide/work, user modules forgotten between runs,
// tracebacks without our frames, SystemExit → exit code, and matplotlib figures returned as PNGs.
const RUNNER = String.raw`
import sys, os, shutil, traceback, base64, io
from pyodide.code import eval_code_async
WORK = "/home/pyodide/work"
async def __omni_run(entry, argv, files):
    # step out first: the previous run left WORK as the cwd, and Emscripten's FS will not remove the cwd ("Resource busy")
    os.chdir(os.path.dirname(WORK))
    if os.path.isdir(WORK): shutil.rmtree(WORK)
    for path, text in files.items():
        full = os.path.join(WORK, path); os.makedirs(os.path.dirname(full), exist_ok=True)
        with open(full, "w") as fh: fh.write(text)
    os.chdir(WORK)
    for name, m in list(sys.modules.items()):
        f = getattr(m, "__file__", None) or ""
        if f.startswith(WORK): del sys.modules[name]
    if WORK not in sys.path: sys.path.insert(0, WORK)
    sys.argv = [entry] + list(argv)
    src = files[entry]
    g = {"__name__": "__main__", "__file__": os.path.join(WORK, entry), "__builtins__": __builtins__}
    code = 0
    if "matplotlib" in src:
        try:
            import matplotlib; matplotlib.use("Agg"); import matplotlib.pyplot as plt; plt.show = lambda *a, **k: None
        except Exception: pass
    try:
        await eval_code_async(src, g, filename=os.path.join(WORK, entry))
    except SystemExit as e:
        c = e.code
        if c is None: code = 0
        elif isinstance(c, int): code = c
        else: print(c, file=sys.stderr); code = 1
    except BaseException as e:
        tb = e.__traceback__
        while tb is not None and not (tb.tb_frame.f_code.co_filename.startswith(WORK)): tb = tb.tb_next
        traceback.print_exception(type(e), e, tb if tb is not None else e.__traceback__)
        code = 1
    sys.stdout.flush(); sys.stderr.flush()
    images = []
    if "matplotlib.pyplot" in sys.modules:
        plt = sys.modules["matplotlib.pyplot"]
        for n in plt.get_fignums():
            b = io.BytesIO(); plt.figure(n).savefig(b, format="png", bbox_inches="tight"); images.append(base64.b64encode(b.getvalue()).decode())
        plt.close("all")
    return [code, images]
`;

self.onmessage = async (e: MessageEvent<WorkerJob>) => {
  const job = e.data; current = job.id;
  try {
    const t = performance.now();
    if (!py) post({ id: job.id, type: "status", text: "Loading Python (Pyodide)…" });
    const p = await load();
    post({ id: job.id, type: "status", text: `Python ready in ${Math.round(performance.now() - t)} ms` });
    const lines = (job.stdin ?? "").split(/(?<=\n)/).filter(Boolean); let i = 0;
    p.setStdin({ stdin: () => (i < lines.length ? lines[i++]!.replace(/\n$/, "") : undefined) });
    const msg = { messageCallback: (m: string) => post({ id: job.id, type: "status", text: m }), errorCallback: (m: string) => post({ id: job.id, type: "out", stream: "stderr", text: `${m}\n` }) };
    // Pyodide-built packages imported by any file (numpy, pandas, matplotlib …)
    for (const [path, code] of Object.entries(job.files)) if (path.endsWith(".py")) await p.loadPackagesFromImports(code, msg);
    // requirements.txt → micropip (pure-Python wheels from PyPI, Pyodide packages from its CDN)
    const req = job.files["requirements.txt"]?.split("\n").map((l) => l.replace(/#.*/, "").trim()).filter(Boolean) ?? [];
    if (req.length) {
      await p.loadPackage(["micropip"], msg);
      p.globals.set("__omni_reqs", p.toPy(req));
      post({ id: job.id, type: "status", text: `Installing ${req.join(", ")} with micropip…` });
      await p.runPythonAsync("import micropip\nawait micropip.install(list(__omni_reqs))");
    }
    p.globals.set("__omni_job", p.toPy({ entry: job.entry, argv: job.args ?? [], files: job.files }));
    const res = (await p.runPythonAsync("await __omni_run(__omni_job['entry'], __omni_job['argv'], __omni_job['files'])")) as PyProxyLike;
    const [code, images] = res.toJs() as [number, string[]]; res.destroy();
    const tail = { out: dec.out.decode(), err: dec.err.decode() };
    if (tail.out) post({ id: job.id, type: "out", stream: "stdout", text: tail.out });
    if (tail.err) post({ id: job.id, type: "out", stream: "stderr", text: tail.err });
    post({ id: job.id, type: "result", result: { code, engine: `Pyodide ${p.version} (CPython 3.14)`, images: images.map((b) => ({ mime: "image/png", base64: b })) } });
  } catch (err) {
    post({ id: job.id, type: "error", message: String((err as Error)?.message ?? err) });
  }
};
