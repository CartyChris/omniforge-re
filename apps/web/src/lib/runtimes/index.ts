/**
 * Code Runners — one API over every runtime (the Linux sandbox terminal and the Code Runners page both use it).
 *
 *   runCode("python", { "main.py": "print(6*7)" })  → { stdout: "42\n", stderr: "", code: 0, durationMs, engine }
 *
 * On this device: Python (Pyodide), JavaScript/TypeScript/React (esbuild-wasm + the sandboxed preview runner), SQL (sql.js),
 * Lua (wasmoon), Ruby (ruby.wasm). Compiled languages (Rust, Go, C, C++, Zig, Java, C#, Kotlin, Swift, Haskell …) run on the
 * Compiler Explorer public API — that sends the code to godbolt.org and needs the user's opt-in (`setRemoteConsent`).
 */
import { POLYGLOT_LANGS, normalizeLang, pickPolyglotEntry, polyglotLang, type PolyglotResult } from "@omniforge/core";
import type { WorkerJob, WorkerReply } from "./protocol";
import { RUBY_VERSION, VERSIONS } from "./protocol";
import { runInFrame } from "./js-frame";
import { ConsentRequiredError, asmOnGodbolt, compilersFor, hasRemoteConsent, runOnGodbolt, setRemoteConsent } from "./godbolt";

export type RuntimeLang = string;
export type RunOutput = { stream: "stdout" | "stderr"; text: string };
export interface RunOptions {
  entry?: string; stdin?: string; args?: string[]; signal?: AbortSignal; onOutput?: (chunk: RunOutput) => void;
  /** extras beyond the stable contract */
  onStatus?: (text: string) => void; timeoutMs?: number; compilerId?: string; compilerArgs?: string;
  /** React only: keep the rendered preview visible inside this element */
  mount?: HTMLElement | null;
}
export type RunResult = PolyglotResult;
export { ConsentRequiredError, hasRemoteConsent, setRemoteConsent, compilersFor };

const warm = new Set<string>();
const ENGINE_LABEL: Record<string, string> = {
  pyodide: `Pyodide ${VERSIONS.pyodide} (CPython 3.14)`, "browser-js": `esbuild ${VERSIONS.esbuild} + browser JS`, sqljs: `SQLite (sql.js ${VERSIONS.sqljs})`,
  wasmoon: `Lua 5.4 (wasmoon ${VERSIONS.wasmoon})`, "ruby-wasm": `Ruby ${RUBY_VERSION} (ruby.wasm)`, godbolt: "Compiler Explorer",
};

/** Every language and where it runs. `ready`: can run right now without downloading an engine (warm on-device engine, or Compiler Explorer opted in and online). */
export function listRuntimes(): { id: string; label: string; engine: string; offline: boolean; sendsCodeTo?: string; ready: boolean }[] {
  const online = typeof navigator === "undefined" || navigator.onLine !== false;
  return POLYGLOT_LANGS.map((l) => {
    const remote = l.engine === "godbolt";
    return {
      id: l.id, label: l.label, engine: ENGINE_LABEL[l.engine]!,
      // Python core, JS/TS transpiling, SQL and Lua are self-hosted; React needs esm.sh for react itself, Ruby its runtime from jsDelivr
      offline: !remote && l.id !== "jsx" && l.engine !== "ruby-wasm",
      ...(remote ? { sendsCodeTo: "godbolt.org" } : {}),
      ready: remote ? online && hasRemoteConsent() : warm.has(l.engine),
    };
  });
}

/* ------------------------------------------------------------- workers */

class WorkerHost {
  private w: Worker | null = null; private seq = 0;
  constructor(private make: () => Worker) {}
  run(job: Omit<WorkerJob, "id">, o: RunOptions, timeoutMs: number): Promise<{ result: Extract<WorkerReply, { type: "result" }>["result"]; data?: unknown; stdout: string; stderr: string; stopped?: "abort" | "timeout" }> {
    const w = (this.w ??= this.make()); const id = ++this.seq;
    let stdout = ""; let stderr = "";
    return new Promise((resolve, reject) => {
      const cleanup = () => { w.removeEventListener("message", onMsg); w.removeEventListener("error", onErr); clearTimeout(timer); o.signal?.removeEventListener("abort", onAbort); };
      const kill = (why: "abort" | "timeout") => { cleanup(); w.terminate(); if (this.w === w) this.w = null; resolve({ result: { code: why === "abort" ? 130 : 124, engine: "", timedOut: why === "timeout" }, stdout, stderr: stderr + (why === "abort" ? "Stopped.\n" : `Timed out after ${Math.round(timeoutMs / 1000)} s — stopped.\n`), stopped: why }); };
      const onAbort = () => kill("abort");
      const onErr = (e: ErrorEvent) => { cleanup(); w.terminate(); if (this.w === w) this.w = null; reject(new Error(e.message || "The runtime worker crashed")); };
      const onMsg = (e: MessageEvent<WorkerReply>) => {
        const m = e.data; if (m.id !== id) return;
        if (m.type === "out") { if (m.stream === "stderr") stderr += m.text; else stdout += m.text; o.onOutput?.({ stream: m.stream, text: m.text }); }
        else if (m.type === "status") o.onStatus?.(m.text);
        else if (m.type === "result") { cleanup(); resolve({ result: m.result, data: m.data, stdout, stderr }); }
        else if (m.type === "error") { cleanup(); reject(new Error(m.message)); }
      };
      const timer = setTimeout(() => kill("timeout"), timeoutMs);
      if (o.signal?.aborted) return kill("abort");
      w.addEventListener("message", onMsg); w.addEventListener("error", onErr); o.signal?.addEventListener("abort", onAbort);
      w.postMessage({ ...job, id });
    });
  }
}
const python = new WorkerHost(() => new Worker(new URL("./python.worker.ts", import.meta.url), { type: "module", name: "python" }));
const engines = new WorkerHost(() => new Worker(new URL("./engines.worker.ts", import.meta.url), { type: "module", name: "engines" }));

/**
 * TypeScript → JavaScript with esbuild in the engines worker (types stripped, not checked). Throws an Error carrying the 1-based
 * line/column of the first syntax error, as the single-file finalizer expects.
 */
export async function transformTs(code: string, o: { name: string; signal?: AbortSignal; loader?: "ts" | "tsx" | "jsx" }): Promise<string> {
  const r = await engines.run({ op: "transform", files: {}, entry: o.name, code, loader: o.loader }, { signal: o.signal }, 60_000);
  const d = r.data as { ok: true; code: string } | { ok: false; errors: { text: string; line?: number; column?: number }[] } | undefined;
  if (r.stopped) throw new Error(r.stopped === "abort" ? "Stopped." : "Transpiling TypeScript timed out.");
  if (!d) throw new Error("The TypeScript transpiler returned nothing.");
  if (!d.ok) { const e = d.errors[0]; throw Object.assign(new Error(e?.text ?? "TypeScript did not transpile"), { line: e?.line, column: e?.column }); }
  return d.code;
}

const decode = (files: Record<string, Uint8Array | string>) => Object.fromEntries(Object.entries(files).map(([p, c]) => [p.replace(/^\.?\/+/, ""), typeof c === "string" ? c : new TextDecoder().decode(c)]));

/** Run code. Resolves with the program's output and exit code (non-zero for errors); rejects only when the runtime itself can't run (e.g. ConsentRequiredError, network failure). */
export async function runCode(lang: RuntimeLang, files: Record<string, Uint8Array | string>, o: RunOptions = {}): Promise<RunResult> {
  const id = normalizeLang(lang); const L = id ? polyglotLang(id) : undefined;
  if (!id || !L) throw new Error(`Unknown language "${lang}". Supported: ${POLYGLOT_LANGS.map((l) => l.id).join(", ")}`);
  const src = decode(files);
  const entry = pickPolyglotEntry(id, src, o.entry?.replace(/^\.?\/+/, ""));
  const t0 = performance.now();
  const done = (r: Omit<RunResult, "durationMs">): RunResult => ({ ...r, durationMs: Math.round(performance.now() - t0) });

  if (L.engine === "godbolt") {
    const r = await runOnGodbolt(id, src, { entry, stdin: o.stdin, args: o.args, compilerId: o.compilerId, compilerArgs: o.compilerArgs, signal: o.signal, timeoutMs: o.timeoutMs });
    // Compiler Explorer answers once, so the "stream" is the whole result (compiler warnings are in r.build)
    if (r.stdout) o.onOutput?.({ stream: "stdout", text: r.stdout });
    if (r.stderr) o.onOutput?.({ stream: "stderr", text: r.stderr });
    return r;
  }

  if (L.engine === "pyodide") {
    const r = await python.run({ op: "python", files: src, entry, stdin: o.stdin, args: o.args }, o, o.timeoutMs ?? 300_000);
    if (!r.stopped) warm.add("pyodide");
    return done({ ...r.result, engine: r.result.engine || ENGINE_LABEL.pyodide!, stdout: r.stdout, stderr: r.stderr });
  }

  if (L.engine === "sqljs" || L.engine === "wasmoon" || L.engine === "ruby-wasm") {
    const op = L.engine === "sqljs" ? "sql" : L.engine === "wasmoon" ? "lua" : "ruby";
    const r = await engines.run({ op, files: src, entry, stdin: o.stdin, args: o.args }, o, o.timeoutMs ?? (op === "ruby" ? 180_000 : 60_000));
    if (!r.stopped) warm.add(L.engine);
    // sql.js returns its whole output at once
    const stdout = r.stdout + (r.result.stdout ?? ""); const stderr = r.stderr + (r.result.stderr ?? "");
    if (r.result.stdout) o.onOutput?.({ stream: "stdout", text: r.result.stdout });
    if (r.result.stderr) o.onOutput?.({ stream: "stderr", text: r.result.stderr });
    return done({ ...r.result, engine: r.result.engine || ENGINE_LABEL[L.engine]!, stdout, stderr });
  }

  // JavaScript / TypeScript / React: bundle in the engines worker, then execute in the sandboxed runner frame
  const react = id === "jsx";
  o.onStatus?.("Bundling with esbuild…");
  const b = await engines.run({ op: "bundle", files: src, entry, bare: react ? "keep" : "url", jsx: react }, o, o.timeoutMs ?? 60_000);
  if (b.stopped) return done({ stdout: "", stderr: b.stderr, code: b.result.code, engine: ENGINE_LABEL["browser-js"]!, timedOut: b.result.timedOut });
  const out = b.data as { ok: true; code: string; css: string } | { ok: false; errors: string };
  warm.add("browser-js");
  if (!out.ok) { o.onOutput?.({ stream: "stderr", text: `${out.errors}\n` }); return done({ stdout: "", stderr: `${out.errors}\n`, code: 1, engine: ENGINE_LABEL["browser-js"]!, build: { stdout: "", stderr: `${out.errors}\n`, code: 1 } }); }
  o.onStatus?.(react ? "Rendering…" : "Running…");
  const r = await runInFrame(react ? "react" : "worker", out.code, out.css, { mount: o.mount, stdin: o.stdin, args: o.args, entry, signal: o.signal, timeoutMs: o.timeoutMs ?? 60_000, onOutput: o.onOutput });
  return done({ stdout: r.stdout, stderr: r.stderr, code: r.code, engine: react ? `esbuild ${VERSIONS.esbuild} + React 19 (esm.sh)` : `esbuild ${VERSIONS.esbuild} + browser JS (not Node)`, ...(r.rendered !== undefined ? { rendered: r.rendered } : {}), timedOut: r.timedOut });
}

/** Assembly for a compiled language (Compiler Explorer, needs consent like a run). */
export async function compileToAsm(lang: RuntimeLang, files: Record<string, Uint8Array | string>, o: { entry?: string; compilerId?: string; compilerArgs?: string; signal?: AbortSignal } = {}) {
  const id = normalizeLang(lang); if (!id || polyglotLang(id)?.engine !== "godbolt") throw new Error(`${lang} has no assembly view (it doesn't compile to native code here)`);
  const src = decode(files);
  return asmOnGodbolt(id, src, { entry: pickPolyglotEntry(id, src, o.entry), compilerId: o.compilerId, compilerArgs: o.compilerArgs, signal: o.signal });
}
