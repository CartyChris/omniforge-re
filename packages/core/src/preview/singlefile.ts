/**
 * Single-file finalizer: turn an HTML page that carries source in other languages into one HTML file a browser runs as is.
 *   - <script type="text/wat" data-module="NAME"> blocks are assembled to wasm and inlined (base64) with a tiny loader that
 *     exposes `__wasm.load(NAME, imports?)`, `__wasm.ready` and `__wasm.NAME` (WAT_LOADER_CONTRACT in ai/stack-catalogue.ts);
 *   - TypeScript script blocks (type="text/typescript", lang="ts", or src="x.ts") become JavaScript;
 *   - `.wasm` files the page fetches ("app.wasm") are inlined when they are among the files (data: URL, base64 text or a binary
 *     string) or attached by the user, served to the page's own fetch() calls from memory.
 * Pure: the assembler and the transpiler are passed in (wabt and esbuild in the browser; wabt and TypeScript in tests), so it runs
 * the same in the app and in Node. The loader avoids fetch(data:) because the preview runner's CSP limits connect-src to https:.
 */
import type { GeneratedFile } from "./files.js";
import { fromBase64, toBase64 } from "../linux/hostbridge.js";

export interface SingleFileTools {
  /** WAT text → wasm bytes; throw (ideally with `line`/`column` inside the text) when it does not assemble */
  assembleWat?: (text: string, name: string) => Uint8Array | Promise<Uint8Array>;
  /** TypeScript → JavaScript (types stripped); throw (ideally with `line`/`column`) on a syntax error */
  transpileTs?: (code: string, o: { name: string; module: boolean }) => string | Promise<string>;
}
export interface FinalizeOptions {
  /** the page's path among the files (relative references resolve against it) */
  path?: string;
  /** the other files of the project (scripts, TS modules, .wasm stored as data: URL / base64 / binary string) */
  files?: Record<string, string> | GeneratedFile[];
  /** user-attached binaries by path or file name, e.g. { "app.wasm": bytes } */
  attachments?: Record<string, Uint8Array>;
  tools: SingleFileTools;
}
export interface SingleFileIssue {
  kind: "wat" | "ts" | "wasm";
  /** the file the problem is in (the page, or a TypeScript module it imports) */
  file: string;
  line?: number;
  column?: number;
  /** WAT module name */
  module?: string;
  /** a referenced .wasm file that is not available (attach it, or build it first) */
  missing?: string;
  message: string;
}
export interface FinalizeResult {
  html: string;
  /** other files rewritten for the page (TypeScript modules imported by a TS block, now JavaScript), same paths */
  files: Record<string, string>;
  changed: boolean;
  errors: SingleFileIssue[];
  report: { wat: { name: string; bytes: number }[]; ts: number; wasm: { path: string; bytes: number }[] };
}
export interface SingleFileScan { wat: { name: string; line: number }[]; ts: { line: number; src?: string }[]; wasm: { path: string; ref: string; available: boolean }[] }

const WAT_TYPE = /^(?:text|application)\/(?:x-)?wat$/i;
const TS_TYPE = /^(?:text|application)\/(?:x-)?(?:typescript|ts)$/i;
const RESERVED = new Set(["load", "ready", "bytes", "names", "then"]);
const SCRIPT_RE = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
const IMPORT_RE = /(\bimport\s*(?:[\w*{}\s,$]+\s*from\s*)?|\bexport\s*(?:\*|\{[^}]*\})\s*from\s*|\bimport\s*\(\s*)(["'])([^"'\n]+)\2/g;
const WASM_REF_RE = /["'`]((?:\.{0,2}\/)?[\w@%~+.\-/]*\.wasm)(?:[?#][^"'`]*)?["'`]/g;
export const LOADER_MARK = "data-omniforge-loader";

const attr = (attrs: string, name: string): string | undefined => {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i").exec(attrs);
  return m ? (m[1] ?? m[2] ?? m[3] ?? "") : undefined;
};
const dropAttrs = (attrs: string, names: string[]) => names.reduce((a, n) => a.replace(new RegExp(`\\s${n}(?![\\w-])(?:\\s*=\\s*(?:"[^"]*"|'[^']*'|[^\\s"'>]+))?`, "gi"), ""), ` ${attrs.trim()}`).replace(/\s+$/, "").replace(/^\s+$/, "");
const isLocal = (u: string) => !/^(?:[a-z][\w+.-]*:|\/\/|#)/i.test(u);
const normPath = (base: string, rel: string) => {
  const parts = rel.startsWith("/") ? [] : base.split("/").slice(0, -1);
  for (const seg of rel.replace(/^\//, "").split(/[?#]/)[0]!.split("/")) { if (seg === "..") parts.pop(); else if (seg && seg !== ".") parts.push(seg); }
  return parts.join("/");
};
const lineIndex = (s: string) => { const starts = [0]; for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) === 10) starts.push(i + 1); return (at: number) => { let lo = 0, hi = starts.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid]! <= at) lo = mid; else hi = mid - 1; } return lo + 1; }; };
const toMap = (f: FinalizeOptions["files"]): Map<string, string> => new Map((Array.isArray(f) ? f.map((x) => [x.path, x.content] as const) : Object.entries(f ?? {})).map(([p, c]) => [p.replace(/^\.?\//, ""), c]));
const isWasm = (b: Uint8Array) => b.length >= 8 && b[0] === 0 && b[1] === 0x61 && b[2] === 0x73 && b[3] === 0x6d;

/**
 * The bytes of a .wasm file as a workspace stores it: a data: URL, base64 text (wasm starts "AGFzbQ"), or a binary string
 * (one char per byte). null when the content is not a WebAssembly module (e.g. binary that was decoded as UTF-8 and damaged).
 */
export function wasmBytesFromStored(content: string): Uint8Array | null {
  const t = content.trim();
  let bytes: Uint8Array | null = null;
  const data = /^data:[\w.+/-]*(?:;[\w.+-]+=[\w.+-]+)*;base64,([A-Za-z0-9+/=\s]+)$/i.exec(t);
  if (data) bytes = fromBase64(data[1]!);
  else if (/^AGFzbQ[A-Za-z0-9+/=\s]*$/.test(t)) bytes = fromBase64(t);
  else if (content.charCodeAt(0) === 0 && content.slice(1, 4) === "asm" && !/[^\x00-\xff]/.test(content)) { bytes = new Uint8Array(content.length); for (let i = 0; i < content.length; i++) bytes[i] = content.charCodeAt(i); }
  return bytes && isWasm(bytes) ? bytes : null;
}

interface Block { start: number; end: number; attrs: string; inner: string; innerAt: number }
const blocks = (html: string): Block[] => [...html.matchAll(SCRIPT_RE)].map((m) => ({ start: m.index!, end: m.index! + m[0].length, attrs: m[1]!, inner: m[2]!, innerAt: m.index! + m[0].indexOf(">") + 1 }));
const watName = (b: Block, i: number) => (attr(b.attrs, "data-module") || attr(b.attrs, "id") || (i ? `module${i + 1}` : "module")).trim();
const tsKind = (b: Block): { module: boolean; src?: string } | null => {
  const type = (attr(b.attrs, "type") ?? "").trim(); const lang = (attr(b.attrs, "lang") ?? "").trim().toLowerCase(); const src = attr(b.attrs, "src");
  const ts = TS_TYPE.test(type) || lang === "ts" || lang === "typescript" || (!!src && isLocal(src) && /\.m?ts(?:[?#].*)?$/i.test(src) && !/^text\/(?!javascript|ecmascript)/i.test(type));
  if (!ts) return null;
  return { module: /^module$/i.test(type), src: src && isLocal(src) ? src : undefined };
};
const hasEsm = (code: string) => /^\s*(?:import\s*(?:[\w*{$]|["'])|export\s)/m.test(code);

/** The page's script files (local src) and every local module they import, transitively. */
function pageScripts(html: string, path: string, files: Map<string, string>): string[] {
  const out: string[] = []; const queue: string[] = [];
  for (const b of blocks(html)) { const s = attr(b.attrs, "src"); if (s && isLocal(s)) queue.push(normPath(path, s)); }
  const addImports = (from: string, code: string) => { for (const m of code.matchAll(IMPORT_RE)) if (/^\.{0,2}\//.test(m[3]!)) queue.push(normPath(from, m[3]!)); };
  for (const b of blocks(html)) addImports(path, b.inner);
  while (queue.length) { const p = queue.shift()!; const hit = [p, `${p}.js`, `${p}.ts`, `${p}.mjs`].find((x) => files.has(x)); if (!hit || out.includes(hit)) continue; out.push(hit); addImports(hit, files.get(hit)!); }
  return out;
}

/** What a page needs from the finalizer (cheap, synchronous): WAT modules, TypeScript blocks and the .wasm files it fetches. */
export function scanSingleFile(html: string, o: Omit<FinalizeOptions, "tools"> = {}): SingleFileScan {
  const path = (o.path ?? "index.html").replace(/^\.?\//, ""); const files = toMap(o.files); const at = lineIndex(html);
  const out: SingleFileScan = { wat: [], ts: [], wasm: [] };
  let w = 0;
  for (const b of blocks(html)) {
    if (WAT_TYPE.test((attr(b.attrs, "type") ?? "").trim())) { out.wat.push({ name: watName(b, w++), line: at(b.innerAt) }); continue; }
    const k = tsKind(b); if (k) out.ts.push({ line: at(b.innerAt), ...(k.src ? { src: k.src } : {}) });
  }
  // .wasm the page's scripts load (string literals ending in .wasm); the WAT source and an earlier loader are not scripts that load anything
  const own = blocks(html).filter((b) => !WAT_TYPE.test((attr(b.attrs, "type") ?? "").trim()) && !b.attrs.includes(LOADER_MARK)).map((b) => `${b.attrs}\n${b.inner}`);
  const code = [...own, ...pageScripts(html, path, files).map((p) => files.get(p)!)].join("\n");
  const prev = previousInlined(html); const seen = new Set<string>();
  for (const m of code.matchAll(WASM_REF_RE)) {
    const ref = m[1]!; if (!isLocal(ref)) continue;
    const p = normPath(path, ref); if (seen.has(p)) continue; seen.add(p);
    out.wasm.push({ path: p, ref, available: !!wasmSource(p, files, o.attachments, prev) });
  }
  return out;
}
export const needsFinalize = (s: SingleFileScan) => s.wat.length + s.ts.length + s.wasm.length > 0;

/** .wasm files a page finalized earlier already carries (so finalizing a downloaded single file again keeps them) */
function previousInlined(html: string): Record<string, Uint8Array> {
  const loader = blocks(html).find((b) => b.attrs.includes(LOADER_MARK));
  const m = loader && /\bF = (\{[^\n]*?\}), E = /.exec(loader.inner);
  if (!m) return {};
  try { return Object.fromEntries(Object.entries(JSON.parse(m[1]!) as Record<string, string>).map(([k, v]) => [k, fromBase64(v)])); } catch { return {}; }
}
function wasmSource(p: string, files: Map<string, string>, att?: Record<string, Uint8Array>, prev?: Record<string, Uint8Array>): Uint8Array | null {
  const name = p.split("/").pop()!;
  for (const a of [att?.[p], att?.[name]]) if (a && isWasm(a)) return a;
  for (const k of [p, `${p}.b64`, `${p}.base64`]) { const c = files.get(k); if (c !== undefined) { const b = wasmBytesFromStored(c); if (b) return b; } }
  const old = prev?.[p]; return old && isWasm(old) ? old : null;
}
/** a relative import from a TypeScript file that names a TypeScript module ("./util", "./util.ts", or the NodeNext "./util.js") */
const tsImport = (files: Map<string, string>, from: string, spec: string): string | undefined => {
  if (!/^\.{0,2}\//.test(spec)) return undefined;
  const p = normPath(from, spec);
  return [p, `${p}.ts`, p.replace(/\.m?js$/, ".ts")].find((x) => files.has(x) && /\.m?ts$/.test(x));
};
const toolPos = (e: unknown) => { const x = e as { line?: unknown; column?: unknown; message?: unknown }; return { line: typeof x?.line === "number" ? x.line : undefined, column: typeof x?.column === "number" ? x.column : undefined, message: String(x?.message ?? e).trim() }; };
const js = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c");

/** The loader injected once into the page (see WAT_LOADER_CONTRACT). Modules without imports are instantiated at once (synchronously when the engine allows). */
export function wasmLoader(mods: Record<string, string>, files: Record<string, string>, errors: Record<string, string>): string {
  return `<script ${LOADER_MARK}>/* OmniForge single-file loader: WebAssembly assembled from the text/wat blocks below${Object.keys(files).length ? " and inlined .wasm files" : ""} (base64). */
(function () {
  var B = ${js(mods)}, F = ${js(files)}, E = ${js(errors)};
  function bytes(s) { var b = atob(s), u = new Uint8Array(b.length); for (var i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; }
  var W = window.__wasm = window.__wasm || {}, M = {}, I = {};
  W.names = Object.keys(B);
  W.bytes = function (n) { if (E[n]) throw new Error(E[n]); if (!B[n]) throw new Error('No WebAssembly module "' + n + '": declare it as a text/wat script with data-module="' + n + '"'); return bytes(B[n]); };
  function mod(n) { return M[n] || (M[n] = Promise.resolve().then(function () { return WebAssembly.compile(W.bytes(n)); })); }
  W.load = function (n, imports) {
    if (!imports && I[n]) return I[n];
    var p = mod(n).then(function (m) {
      var need = WebAssembly.Module.imports(m);
      if (need.length && !imports) throw new Error('WebAssembly module "' + n + '" imports ' + need.map(function (i) { return i.module + "." + i.name; }).join(", ") + ': pass them, e.g. __wasm.load("' + n + '", { ' + need[0].module + ": { " + need[0].name + ": ... } })");
      return WebAssembly.instantiate(m, imports || {});
    }).then(function (inst) { W[n] = inst; return inst; });
    if (!imports) I[n] = p;
    return p;
  };
  Object.keys(E).forEach(function (n) { console.error(E[n]); });
  W.names.forEach(function (n) {
    try { var m = new WebAssembly.Module(bytes(B[n])); M[n] = Promise.resolve(m); if (!WebAssembly.Module.imports(m).length) { W[n] = new WebAssembly.Instance(m, {}); I[n] = Promise.resolve(W[n]); } } catch (e) { /* too large to compile synchronously on this thread: __wasm.ready compiles it */ }
  });
  var bad = Object.keys(E);
  W.ready = (bad.length ? Promise.reject(new Error(E[bad[0]])) : Promise.all(W.names.map(function (n) {
    return mod(n).then(function (m) { return WebAssembly.Module.imports(m).length ? null : W.load(n); });
  }))).then(function () { return W; });
  W.ready.catch(function () { /* reported above; awaiting code still sees the rejection */ });
  if (Object.keys(F).length && window.fetch) {
    var f0 = window.fetch;
    var hit = function (u) { try { u = new URL(u, location.href).pathname; } catch (e) { /* keep as is */ } u = decodeURIComponent(String(u).split(/[?#]/)[0]); for (var k in F) if (u === k || u.slice(-k.length - 1) === "/" + k) return k; return null; };
    window.fetch = function (input, init) {
      var k = hit(typeof input === "string" ? input : input && input.url !== undefined ? input.url : String(input));
      if (k) return Promise.resolve(new Response(bytes(F[k]), { status: 200, headers: { "content-type": "application/wasm" } }));
      return f0.apply(this, arguments);
    };
  }
})();
</script>`;
}

/** Put the loader early in <head> (after <meta charset> so the encoding declaration stays within the first 1024 bytes). */
function injectLoader(html: string, loader: string): string {
  const prev = new RegExp(`<script\\b[^>]*${LOADER_MARK}[^>]*>[\\s\\S]*?<\\/script\\s*>\\s*`, "i");
  html = html.replace(prev, "");
  const charset = /<meta\b[^>]*charset[^>]*>/i.exec(html);
  if (charset && /<head\b[^>]*>/i.test(html.slice(0, charset.index + 1))) return html.slice(0, charset.index + charset[0].length) + loader + html.slice(charset.index + charset[0].length);
  if (/<head\b[^>]*>/i.test(html)) return html.replace(/<head\b[^>]*>/i, (h) => h + loader);
  if (/<html\b[^>]*>/i.test(html)) return html.replace(/<html\b[^>]*>/i, (h) => `${h}<head>${loader}</head>`);
  return loader + html;
}

/**
 * Finalize a page: assemble WAT, transpile TypeScript, inline fetched .wasm files. Problems are reported (with line numbers in the
 * page) instead of thrown, and the page still renders: a failed TypeScript block becomes a script that logs the error, a failed
 * WAT module makes `__wasm.load(NAME)` reject with the assembler's message.
 */
export async function finalizeSingleFile(html: string, o: FinalizeOptions): Promise<FinalizeResult> {
  const path = (o.path ?? "index.html").replace(/^\.?\//, ""); const files = toMap(o.files); const at = lineIndex(html);
  const errors: SingleFileIssue[] = []; const report: FinalizeResult["report"] = { wat: [], ts: 0, wasm: [] };
  const mods: Record<string, string> = {}; const modErr: Record<string, string> = {}; const outFiles: Record<string, string> = {};
  const edits: { start: number; end: number; text: string }[] = [];
  const transpile = async (code: string, name: string, module: boolean, file: string, line0: number): Promise<string | null> => {
    if (!o.tools.transpileTs) { errors.push({ kind: "ts", file, line: line0, message: "No TypeScript transpiler is available." }); return null; }
    try { const js = await o.tools.transpileTs(code, { name, module }); report.ts++; return js; }
    catch (e) { const p = toolPos(e); errors.push({ kind: "ts", file, line: p.line !== undefined ? line0 + p.line - 1 : line0, column: p.column, message: p.message }); return null; }
  };
  const tsModules = new Set<string>();
  let w = 0;
  for (const b of blocks(html)) {
    const type = (attr(b.attrs, "type") ?? "").trim();
    if (WAT_TYPE.test(type)) {
      const name = watName(b, w++); const line0 = at(b.innerAt);
      if (RESERVED.has(name) || mods[name] !== undefined || modErr[name] !== undefined) {
        const why = RESERVED.has(name) ? `"${name}" is reserved by the loader (__wasm.${name}); rename the module` : `two WAT modules are named "${name}"; give each a unique data-module`;
        errors.push({ kind: "wat", file: path, line: line0, module: name, message: why }); modErr[name] ??= `WAT module "${name}": ${why}`; continue;
      }
      if (!o.tools.assembleWat) { errors.push({ kind: "wat", file: path, line: line0, module: name, message: "No WebAssembly assembler is available." }); modErr[name] = `WAT module "${name}" was not assembled (no assembler available)`; continue; }
      try { const bytes = await o.tools.assembleWat(b.inner, name); mods[name] = toBase64(bytes); report.wat.push({ name, bytes: bytes.length }); }
      catch (e) {
        const p = toolPos(e); const line = p.line !== undefined ? line0 + p.line - 1 : line0;
        errors.push({ kind: "wat", file: path, line, column: p.column, module: name, message: p.message });
        modErr[name] = `WAT module "${name}" did not assemble (${path} line ${line}${p.column ? `:${p.column}` : ""}): ${p.message}`;
      }
      continue;
    }
    const k = tsKind(b); if (!k) continue;
    let code = b.inner; let file = path; let line0 = at(b.innerAt);
    if (k.src) {
      const p = normPath(path, k.src); const c = files.get(p);
      if (c === undefined) { errors.push({ kind: "ts", file: path, line: at(b.start), message: `${k.src} is referenced but is not among the files.` }); continue; }
      code = c; file = p; line0 = 1;
    }
    const module = k.module || hasEsm(code);
    for (const m of code.matchAll(IMPORT_RE)) { const hit = tsImport(files, file, m[3]!); if (hit) tsModules.add(hit); }
    const out = await transpile(code, file, module, file, line0);
    const keep = dropAttrs(b.attrs, ["type", "lang", "src"]);
    const text = out === null
      ? `<script${keep}>console.error(${js(`TypeScript in ${file} did not transpile: ${errors.at(-1)?.message ?? "error"}`)});</script>`
      : `<script${keep}${module ? ' type="module"' : ""}>/* TypeScript transpiled to JavaScript by OmniForge */\n${out.replace(/<\/script/gi, "<\\/script")}</script>`;
    edits.push({ start: b.start, end: b.end, text });
  }
  // TypeScript modules imported by TypeScript blocks: transpiled in place (same path) so the page's module graph still resolves
  const done = new Set<string>();
  for (let q = [...tsModules]; q.length;) {
    const p = q.shift()!; if (done.has(p)) continue; done.add(p);
    const src = files.get(p)!; const out = await transpile(src, p, true, p, 1);
    if (out !== null) outFiles[p] = out;
    for (const m of src.matchAll(IMPORT_RE)) { const hit = tsImport(files, p, m[3]!); if (hit && !done.has(hit)) q.push(hit); }
  }
  let out = html;
  for (const e of edits.sort((a, b) => b.start - a.start)) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  // fetched .wasm files
  const scan = scanSingleFile(html, { path, files: o.files, attachments: o.attachments });
  const inl: Record<string, string> = {}; const prev = previousInlined(html);
  for (const r of scan.wasm) {
    const bytes = wasmSource(r.path, files, o.attachments, prev);
    if (bytes) { inl[r.path] = toBase64(bytes); report.wasm.push({ path: r.path, bytes: bytes.length }); continue; }
    const stored = files.get(r.path);
    errors.push({ kind: "wasm", file: path, missing: r.path, message: stored !== undefined ? `${r.path} is among the files but is not a WebAssembly module (binary text may have been damaged); attach the built file instead.` : `The page loads ${r.ref}, which is not among the files: build it, then attach the .wasm to inline it.` });
  }
  if (Object.keys(mods).length || Object.keys(modErr).length || Object.keys(inl).length) out = injectLoader(out, wasmLoader(mods, inl, modErr));
  return { html: out, files: outFiles, changed: out !== html || Object.keys(outFiles).length > 0, errors, report };
}

/** "index.html:14:5 — WAT module “math”: unexpected token …" */
export function formatIssue(i: SingleFileIssue): string {
  const where = `${i.file}${i.line ? `:${i.line}${i.column ? `:${i.column}` : ""}` : ""}`;
  const what = i.kind === "wat" ? `WAT module “${i.module}”` : i.kind === "ts" ? "TypeScript" : "WebAssembly file";
  return `${where} — ${what}: ${i.message}`;
}

/** The files with a finalize result applied (entry HTML and transpiled TS modules replaced), ready for buildHtmlDocument. */
export function applyFinalized(files: GeneratedFile[], entry: string, r: Pick<FinalizeResult, "html" | "files">): GeneratedFile[] {
  return files.map((f) => { const p = f.path.replace(/^\.?\//, ""); return p === entry ? { ...f, content: r.html } : r.files[p] !== undefined ? { ...f, content: r.files[p]! } : f; });
}
