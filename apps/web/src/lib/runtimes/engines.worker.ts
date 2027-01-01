/// <reference lib="webworker" />
/**
 * On-device engines that need no DOM, in one Web Worker (terminated and recreated when a run is stopped or times out):
 *   - "bundle": esbuild-wasm (MIT) transpiles + bundles TypeScript/JSX from the virtual file tree (bare imports → esm.sh URLs)
 *   - "transform": esbuild-wasm turns one TypeScript block into JavaScript (the single-file finalizer)
 *   - "sql":    sql.js (SQLite → WebAssembly, MIT)
 *   - "lua":    wasmoon (Lua 5.4 → WebAssembly, MIT)
 *   - "ruby":   ruby.wasm (CRuby 3.4 → WASI, MIT) on @bjorn3/browser_wasi_shim (MIT/Apache-2.0)
 * All of them run under the app's CSP (script-src 'self' 'wasm-unsafe-eval').
 */
import * as esbuild from "esbuild-wasm/esm/browser.js";
import initSqlJs from "sql.js";
import { LuaFactory } from "wasmoon";
import { RubyVM } from "@ruby/wasm-wasi/dist/vm";
import { consolePrinter } from "@ruby/wasm-wasi/dist/console";
import { File, OpenFile, PreopenDirectory, WASI, Directory, type Inode } from "@bjorn3/browser_wasi_shim";
import { esmShUrl, resolveVirtual } from "@omniforge/core";
import { assetUrl, RUBY_VERSION, RUBY_WASM_URL, VERSIONS, type WorkerJob, type WorkerReply } from "./protocol";

const post = (m: WorkerReply) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(m);
const once = <T>(f: () => Promise<T>) => { let p: Promise<T> | null = null; return () => (p ??= f().catch((e) => { p = null; throw e; })); };

const esbuildReady = once(() => esbuild.initialize({ wasmURL: assetUrl("esbuild", "esbuild.wasm"), worker: false }));
const sqlReady = once(() => initSqlJs({ locateFile: () => assetUrl("sqljs", "sql-wasm-browser.wasm") }));
const luaFactory = once(async () => new LuaFactory(assetUrl("wasmoon", "glue.wasm")));
const rubyModule = once(async () => {
  const r = await fetch(RUBY_WASM_URL);
  if (!r.ok) throw new Error(`Couldn't download the Ruby runtime from cdn.jsdelivr.net (HTTP ${r.status})`);
  return WebAssembly.compile(await r.arrayBuffer());
});

/** esbuild over the virtual tree. Bare imports: kept bare ("keep", resolved by an import map in a document) or turned into esm.sh URLs ("url", for workers). */
async function bundle(files: Record<string, string>, entry: string, bare: "keep" | "url", jsx: boolean) {
  await esbuildReady();
  const loaders: Record<string, esbuild.Loader> = { ts: "ts", mts: "ts", cts: "ts", tsx: "tsx", jsx: "jsx", js: "js", mjs: "js", cjs: "js", json: "json", css: "css", txt: "text" };
  const r = await esbuild.build({
    entryPoints: [entry], bundle: true, write: false, format: "esm", target: "es2022", platform: "browser", logLevel: "silent", sourcemap: "inline",
    jsx: "automatic", jsxImportSource: "react", ...(jsx ? {} : {}),
    plugins: [{
      name: "virtual",
      setup(b) {
        b.onResolve({ filter: /.*/ }, (a) => {
          if (a.kind === "entry-point") return { path: a.path, namespace: "v" };
          if (/^(https?:|data:|blob:)/.test(a.path)) return { path: a.path, external: true };
          if (/^\.{0,2}\//.test(a.path)) {
            const hit = resolveVirtual(files, a.importer, a.path);
            return hit ? { path: hit, namespace: "v" } : { errors: [{ text: `Cannot find "${a.path}" (imported from ${a.importer})` }] };
          }
          if (/^node:|^(fs|path|child_process|net|http|https|os|crypto|worker_threads)$/.test(a.path)) return { errors: [{ text: `"${a.path}" is a Node.js module — this is a browser JavaScript runtime (no file system, processes or servers). Use web APIs such as fetch instead.` }] };
          return { path: bare === "url" ? esmShUrl(a.path) : a.path, external: true };
        });
        b.onLoad({ filter: /.*/, namespace: "v" }, (a) => ({ contents: files[a.path] ?? "", loader: loaders[a.path.split(".").pop()!.toLowerCase()] ?? "ts" }));
      },
    }],
  }).catch((e: { errors?: esbuild.Message[] }) => ({ errors: e.errors ?? [{ text: String(e) } as esbuild.Message], outputFiles: [] as esbuild.OutputFile[], warnings: [] as esbuild.Message[] }));
  const fmt = (m: esbuild.Message) => `${m.location ? `${m.location.file}:${m.location.line}:${m.location.column + 1}: ` : ""}error: ${m.text}${m.location?.lineText ? `\n    ${m.location.lineText}` : ""}`;
  if (r.errors.length) return { ok: false as const, errors: r.errors.map(fmt).join("\n") };
  const css = r.outputFiles.filter((f) => f.path.endsWith(".css")).map((f) => f.text).join("\n");
  return { ok: true as const, code: r.outputFiles.find((f) => !f.path.endsWith(".css"))?.text ?? "", css };
}

function runSql(SQL: Awaited<ReturnType<typeof initSqlJs>>, job: WorkerJob) {
  const db = new SQL.Database();
  const tables: { columns: string[]; values: unknown[][] }[] = [];
  let stdout = ""; let code = 0; let stderr = "";
  try {
    // every .sql file except the entry first (schema / seed files), then the entry
    const order = [...Object.keys(job.files).filter((p) => p.endsWith(".sql") && p !== job.entry).sort(), job.entry];
    for (const p of order) {
      for (const res of db.exec(job.files[p]!)) {
        tables.push({ columns: res.columns, values: res.values as unknown[][] });
        stdout += formatTable(res.columns, res.values as unknown[][]);
      }
    }
    if (!tables.length) stdout += `OK (${db.getRowsModified()} row${db.getRowsModified() === 1 ? "" : "s"} changed)\n`;
  } catch (e) { stderr = `Error: ${(e as Error).message}\n`; code = 1; } finally { db.close(); }
  return { stdout, stderr, code, tables };
}
function formatTable(cols: string[], rows: unknown[][]) {
  const cell = (v: unknown) => (v === null ? "NULL" : v instanceof Uint8Array ? `<blob ${v.length} B>` : String(v));
  const w = cols.map((c, i) => Math.max(c.length, ...rows.map((r) => cell(r[i]).length)));
  const line = (vals: string[]) => vals.map((v, i) => v.padEnd(w[i]!)).join(" | ").trimEnd();
  return `${line(cols)}\n${w.map((n) => "-".repeat(n)).join("-+-")}\n${rows.map((r) => line(r.map(cell))).join("\n")}${rows.length ? "\n" : ""}(${rows.length} row${rows.length === 1 ? "" : "s"})\n\n`;
}

async function runLua(job: WorkerJob) {
  const lua = await (await luaFactory()).createEngine({ injectObjects: false });
  const out = (stream: "stdout" | "stderr", text: string) => post({ id: job.id, type: "out", stream, text });
  const lines = (job.stdin ?? "").split(/(?<=\n)/).filter(Boolean); let i = 0;
  try {
    lua.global.set("print", (...a: unknown[]) => out("stdout", `${a.map((x) => (x === undefined || x === null ? "nil" : String(x))).join("\t")}\n`));
    lua.global.set("__omni_write", (s: unknown) => out("stdout", String(s)));
    lua.global.set("__omni_read", () => (i < lines.length ? lines[i++]!.replace(/\n$/, "") : null));
    lua.global.set("__omni_files", job.files);
    lua.global.set("arg", Object.fromEntries([[0, job.entry], ...(job.args ?? []).map((a, n) => [n + 1, a])]));
    // io.write / io.read on our streams; require() finds the other files ("util" → util.lua)
    await lua.doString(`
      io.write = function(...) for _, v in ipairs({...}) do __omni_write(tostring(v)) end end
      io.read = function() return __omni_read() end
      table.insert(package.searchers, 2, function(name)
        local p = name:gsub("%.", "/") .. ".lua"
        local src = __omni_files[p]
        if src then return load(src, "@" .. p) end
        return "\\n\\tno file '" .. p .. "'"
      end)`);
    await lua.doString(job.files[job.entry]!);
    return { code: 0 };
  } catch (e) { out("stderr", `${(e as Error).message ?? e}\n`); return { code: 1 }; } finally { lua.global.close(); }
}

async function runRuby(job: WorkerJob) {
  const enc = new TextEncoder();
  const root = new Map<string, Inode>();
  for (const [p, c] of Object.entries(job.files)) {
    const parts = p.split("/"); let dir = root;
    for (const d of parts.slice(0, -1)) { let n = dir.get(d); if (!(n instanceof Directory)) { n = new Directory(new Map()); dir.set(d, n); } dir = (n as Directory).contents; }
    dir.set(parts[parts.length - 1]!, new File(enc.encode(c)));
  }
  const fds = [new OpenFile(new File(enc.encode(job.stdin ?? ""))), new OpenFile(new File([])), new OpenFile(new File([])), new PreopenDirectory("/work", root)];
  const wasi = new WASI(["ruby"], [], fds, { debug: false });
  const printer = consolePrinter({ stdout: (s: string) => post({ id: job.id, type: "out", stream: "stdout", text: s }), stderr: (s: string) => post({ id: job.id, type: "out", stream: "stderr", text: s }) });
  const { vm } = await RubyVM.instantiateModule({ module: await rubyModule(), wasip1: wasi, addToImports: (i: WebAssembly.Imports) => printer.addToImports(i), setMemory: (m: WebAssembly.Memory) => printer.setMemory(m) });
  const q = (s: string) => JSON.stringify(s); // a JSON string is a valid Ruby double-quoted literal for these inputs
  const code = vm.eval(`
    $stdout.sync = true; $stderr.sync = true
    Dir.chdir("/work"); $LOAD_PATH.unshift("/work")
    ARGV.replace([${(job.args ?? []).map(q).join(", ")}]); $0 = ${q(job.entry)}
    begin
      load ${q(`/work/${job.entry}`)}
      0
    rescue SystemExit => e
      e.status
    rescue Exception => e
      bt = (e.backtrace || []).reject { |l| l.start_with?("<internal") || l.include?("/usr/local/lib/ruby") }
      $stderr.puts "#{bt.first || ${q(job.entry)}}: #{e.message} (#{e.class})"
      bt.drop(1).each { |l| $stderr.puts "\\tfrom #{l}" }
      1
    end`);
  return { code: Number(code.toString()) };
}

self.onmessage = async (e: MessageEvent<WorkerJob>) => {
  const job = e.data;
  try {
    if (job.op === "bundle") {
      const t = performance.now();
      const r = await bundle(job.files, job.entry, job.bare as "keep" | "url", !!job.jsx);
      post({ id: job.id, type: "result", result: { code: r.ok ? 0 : 1, engine: `esbuild ${VERSIONS.esbuild}` }, data: { ...r, ms: Math.round(performance.now() - t) } });
    } else if (job.op === "transform") {
      // single-file finalizer: one TypeScript block → JavaScript (types stripped, not checked); errors keep their line/column
      await esbuildReady();
      const data = await esbuild.transform(String(job.code ?? ""), { loader: (job.loader as esbuild.Loader | undefined) ?? "ts", target: "es2022", sourcefile: job.entry, logLevel: "silent" })
        .then((r) => ({ ok: true as const, code: r.code }))
        .catch((e: { errors?: esbuild.Message[] }) => ({ ok: false as const, errors: (e.errors ?? [{ text: String(e) } as esbuild.Message]).map((m) => ({ text: m.text, line: m.location?.line, column: m.location ? m.location.column + 1 : undefined })) }));
      post({ id: job.id, type: "result", result: { code: data.ok ? 0 : 1, engine: `esbuild ${VERSIONS.esbuild}` }, data });
    } else if (job.op === "sql") {
      const SQL = await sqlReady();
      const r = runSql(SQL, job);
      post({ id: job.id, type: "result", result: { ...r, engine: `SQLite (sql.js ${VERSIONS.sqljs})` } });
    } else if (job.op === "lua") {
      const r = await runLua(job);
      post({ id: job.id, type: "result", result: { ...r, engine: `Lua 5.4 (wasmoon ${VERSIONS.wasmoon})` } });
    } else if (job.op === "ruby") {
      post({ id: job.id, type: "status", text: "Loading Ruby (ruby.wasm, ~30 MB on first use)…" });
      const r = await runRuby(job);
      post({ id: job.id, type: "result", result: { ...r, engine: `Ruby ${RUBY_VERSION} (ruby.wasm)` } });
    } else throw new Error(`Unknown op ${job.op}`);
  } catch (err) {
    post({ id: job.id, type: "error", message: String((err as Error)?.message ?? err) });
  }
};
