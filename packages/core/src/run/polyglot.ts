/**
 * Polyglot code runners — the pure, testable half of "Code Runners" (apps/web/src/lib/runtimes).
 *
 *   - the language table (which engine runs what, where the code goes)
 *   - language detection from file names and shebangs, and entry-file choice
 *   - Compiler Explorer (godbolt.org) request building, compiler choice and response mapping
 *   - ANSI escape handling (strip, or split into styled segments for display)
 *
 * Nothing here touches the network or the DOM.
 */

/** Where a language runs. "godbolt" sends the source to Compiler Explorer; every other engine runs on this device. */
export type PolyglotEngine = "pyodide" | "browser-js" | "sqljs" | "wasmoon" | "ruby-wasm" | "godbolt";

export interface PolyglotLang {
  id: string;
  label: string;
  engine: PolyglotEngine;
  /** file extensions (lower-case, with the dot) that select this language */
  exts: string[];
  /** default entry file name */
  entry: string;
  /** Monaco language id */
  monaco: string;
  /** Compiler Explorer language id (engine "godbolt" only) */
  godbolt?: string;
}

export const POLYGLOT_LANGS: PolyglotLang[] = [
  { id: "python", label: "Python", engine: "pyodide", exts: [".py"], entry: "main.py", monaco: "python" },
  { id: "javascript", label: "JavaScript", engine: "browser-js", exts: [".js", ".mjs", ".cjs"], entry: "main.js", monaco: "javascript" },
  { id: "typescript", label: "TypeScript", engine: "browser-js", exts: [".ts", ".mts", ".cts"], entry: "main.ts", monaco: "typescript" },
  { id: "jsx", label: "React (JSX/TSX)", engine: "browser-js", exts: [".tsx", ".jsx"], entry: "App.tsx", monaco: "typescript" },
  { id: "sql", label: "SQL (SQLite)", engine: "sqljs", exts: [".sql"], entry: "main.sql", monaco: "sql" },
  { id: "lua", label: "Lua", engine: "wasmoon", exts: [".lua"], entry: "main.lua", monaco: "lua" },
  { id: "ruby", label: "Ruby", engine: "ruby-wasm", exts: [".rb"], entry: "main.rb", monaco: "ruby" },
  { id: "rust", label: "Rust", engine: "godbolt", exts: [".rs"], entry: "main.rs", monaco: "rust", godbolt: "rust" },
  { id: "go", label: "Go", engine: "godbolt", exts: [".go"], entry: "main.go", monaco: "go", godbolt: "go" },
  { id: "c", label: "C", engine: "godbolt", exts: [".c", ".h"], entry: "main.c", monaco: "c", godbolt: "c" },
  { id: "cpp", label: "C++", engine: "godbolt", exts: [".cpp", ".cc", ".cxx", ".hpp", ".hh", ".hxx"], entry: "main.cpp", monaco: "cpp", godbolt: "c++" },
  { id: "zig", label: "Zig", engine: "godbolt", exts: [".zig"], entry: "main.zig", monaco: "plaintext", godbolt: "zig" },
  { id: "java", label: "Java", engine: "godbolt", exts: [".java"], entry: "Main.java", monaco: "java", godbolt: "java" },
  { id: "csharp", label: "C#", engine: "godbolt", exts: [".cs"], entry: "Program.cs", monaco: "csharp", godbolt: "csharp" },
  { id: "kotlin", label: "Kotlin", engine: "godbolt", exts: [".kt", ".kts"], entry: "main.kt", monaco: "kotlin", godbolt: "kotlin" },
  { id: "swift", label: "Swift", engine: "godbolt", exts: [".swift"], entry: "main.swift", monaco: "swift", godbolt: "swift" },
  { id: "haskell", label: "Haskell", engine: "godbolt", exts: [".hs"], entry: "Main.hs", monaco: "plaintext", godbolt: "haskell" },
  { id: "fsharp", label: "F#", engine: "godbolt", exts: [".fs", ".fsx"], entry: "Program.fs", monaco: "fsharp", godbolt: "fsharp" },
  { id: "ocaml", label: "OCaml", engine: "godbolt", exts: [".ml"], entry: "main.ml", monaco: "plaintext", godbolt: "ocaml" },
  { id: "scala", label: "Scala", engine: "godbolt", exts: [".scala"], entry: "Main.scala", monaco: "scala", godbolt: "scala" },
  { id: "dart", label: "Dart", engine: "godbolt", exts: [".dart"], entry: "main.dart", monaco: "dart", godbolt: "dart" },
  { id: "d", label: "D", engine: "godbolt", exts: [".d"], entry: "main.d", monaco: "plaintext", godbolt: "d" },
  { id: "crystal", label: "Crystal", engine: "godbolt", exts: [".cr"], entry: "main.cr", monaco: "plaintext", godbolt: "crystal" },
  { id: "fortran", label: "Fortran", engine: "godbolt", exts: [".f90", ".f95", ".f"], entry: "main.f90", monaco: "plaintext", godbolt: "fortran" },
  { id: "pascal", label: "Pascal", engine: "godbolt", exts: [".pas", ".dpr"], entry: "main.pas", monaco: "pascal", godbolt: "pascal" },
  { id: "ada", label: "Ada", engine: "godbolt", exts: [".adb"], entry: "example.adb", monaco: "plaintext", godbolt: "ada" },
];

export const polyglotLang = (id: string) => POLYGLOT_LANGS.find((l) => l.id === id);
export const isRemoteLang = (id: string) => polyglotLang(id)?.engine === "godbolt";

const ALIASES: Record<string, string> = { py: "python", python3: "python", js: "javascript", node: "javascript", ts: "typescript", tsx: "jsx", react: "jsx", sqlite: "sql", sqlite3: "sql", rb: "ruby", rs: "rust", golang: "go", "c++": "cpp", cxx: "cpp", "c#": "csharp", cs: "csharp", kt: "kotlin", hs: "haskell", "f#": "fsharp" };
/** Normalise a user-typed language name ("py", "c++", "C#") to a language id, or undefined. */
export function normalizeLang(name: string): string | undefined {
  const k = name.trim().toLowerCase();
  if (polyglotLang(k)) return k;
  return ALIASES[k];
}

const extOf = (p: string) => { const m = /\.[^./\\]+$/.exec(p.toLowerCase()); return m ? m[0] : ""; };

/** The interpreter named on a `#!` line, e.g. "#!/usr/bin/env -S python3 -u" → "python". */
export function langFromShebang(src: string): string | undefined {
  const m = /^#!\s*(\S+)(?:[ \t]+(.*))?/.exec(src.split("\n", 1)[0] ?? "");
  if (!m) return undefined;
  let prog = m[1]!.split("/").pop()!;
  if (prog === "env") prog = (m[2] ?? "").split(/\s+/).filter((a) => a && !a.startsWith("-"))[0] ?? "";
  prog = prog.replace(/[\d.]+$/, ""); // python3.12 → python
  return ({ python: "python", node: "javascript", deno: "typescript", bun: "typescript", "ts-node": "typescript", tsx: "typescript", ruby: "ruby", lua: "lua", luajit: "lua", sqlite: "sql" } as Record<string, string>)[prog];
}

/** The language of one file: extension first, then a shebang. */
export function runLangFromPath(path: string, content?: string): string | undefined {
  const ext = extOf(path);
  const byExt = ext ? POLYGLOT_LANGS.find((l) => l.exts.includes(ext))?.id : undefined;
  if (byExt) return byExt;
  return content ? langFromShebang(content) : undefined;
}

type Files = Record<string, Uint8Array | string>;
const text = (v: Uint8Array | string | undefined) => (v === undefined ? "" : typeof v === "string" ? v : new TextDecoder().decode(v));

/**
 * Detect the language of a set of files: the entry file decides when given; otherwise the most common
 * recognised language wins (React wins over TS/JS when any .tsx/.jsx is present, since it needs the DOM).
 */
export function detectRunLanguage(files: Files, entry?: string): string | undefined {
  if (entry && entry in files) return runLangFromPath(entry, text(files[entry]));
  const counts = new Map<string, number>();
  for (const [p, c] of Object.entries(files)) { const l = runLangFromPath(p, typeof c === "string" ? c.slice(0, 200) : text(c.slice(0, 200))); if (l) counts.set(l, (counts.get(l) ?? 0) + 1); }
  if (counts.has("jsx")) return "jsx";
  if (counts.has("cpp") && counts.has("c")) return "cpp"; // .h headers count as C
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
}

/** Choose the entry file for a language: explicit, the language's default name, a conventional name, or the first file with its extension. */
export function pickPolyglotEntry(lang: string, files: Files, entry?: string): string {
  if (entry) { if (!(entry in files)) throw new Error(`Entry file ${entry} is not among the files`); return entry; }
  const L = polyglotLang(lang); if (!L) throw new Error(`Unknown language "${lang}"`);
  const names = Object.keys(files);
  if (L.entry in files) return L.entry;
  const conventional = ["main", "index", "app", "Main", "Program", "App", "example"];
  const ofLang = names.filter((p) => L.exts.includes(extOf(p)) || (!extOf(p) && langFromShebang(text(files[p])) === lang)).filter((p) => !/\.(h|hpp|hh|hxx)$/.test(p))
    .sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b));
  for (const c of conventional) { const hit = ofLang.find((p) => p.split("/").pop()!.replace(/\.[^.]+$/, "") === c); if (hit) return hit; }
  if (ofLang[0]) return ofLang[0];
  if (names.length === 1) return names[0]!;
  throw new Error(`No ${L.label} file to run (expected ${L.exts.join(", ")})`);
}

/* ------------------------------------------------------------------ ANSI */

// CSI sequences (colours, cursor moves), OSC sequences (titles, links) and lone ESC + one char.
const ANSI_RE = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;
/** Remove every ANSI escape (colours, cursor moves, titles). */
export const stripAnsiAll = (s: string) => s.replace(ANSI_RE, "");

export interface AnsiSegment { text: string; fg?: string; bold?: boolean; dim?: boolean; italic?: boolean; underline?: boolean }
const BASE = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"];
/** Split text with SGR colour codes into styled segments (fg is a colour name like "red"/"bright-blue" or "#rrggbb"). Other escapes are dropped. */
export function ansiSegments(s: string): AnsiSegment[] {
  const out: AnsiSegment[] = [];
  let st: Omit<AnsiSegment, "text"> = {};
  let last = 0;
  const push = (t: string) => { if (!t) return; const prev = out[out.length - 1]; if (prev && JSON.stringify({ ...prev, text: "" }) === JSON.stringify({ ...st, text: "" })) prev.text += t; else out.push({ text: t, ...st }); };
  for (const m of s.matchAll(ANSI_RE)) {
    push(s.slice(last, m.index)); last = m.index! + m[0].length;
    const sgr = /^\u001b\[([\d;]*)m$/.exec(m[0]); if (!sgr) continue;
    const codes = (sgr[1] || "0").split(";").map((n) => Number(n || 0));
    for (let i = 0; i < codes.length; i++) {
      const c = codes[i]!;
      if (c === 0) st = {};
      else if (c === 1) st = { ...st, bold: true };
      else if (c === 2) st = { ...st, dim: true };
      else if (c === 3) st = { ...st, italic: true };
      else if (c === 4) st = { ...st, underline: true };
      else if (c === 22) st = { ...st, bold: undefined, dim: undefined };
      else if (c === 23) st = { ...st, italic: undefined };
      else if (c === 24) st = { ...st, underline: undefined };
      else if (c >= 30 && c <= 37) st = { ...st, fg: BASE[c - 30] };
      else if (c >= 90 && c <= 97) st = { ...st, fg: `bright-${BASE[c - 90]}` };
      else if (c === 39) st = { ...st, fg: undefined };
      else if (c === 38 && codes[i + 1] === 2) { const [r, g, b] = codes.slice(i + 2, i + 5); st = { ...st, fg: `#${[r, g, b].map((v) => (v ?? 0).toString(16).padStart(2, "0")).join("")}` }; i += 4; }
      else if (c === 38 && codes[i + 1] === 5) { const n = codes[i + 2] ?? 0; st = { ...st, fg: n < 8 ? BASE[n] : n < 16 ? `bright-${BASE[n - 8]}` : undefined }; i += 2; }
    }
    for (const k of Object.keys(st) as (keyof typeof st)[]) if (st[k] === undefined) delete st[k];
  }
  push(s.slice(last));
  return out;
}

/* ------------------------------------------------------------- results */

export interface RunChunk { stream: "stdout" | "stderr"; text: string }
export interface RunImage { mime: string; base64: string; name?: string }
/** The result of one run. The first five fields are the stable contract; the rest are optional extras for the UI. */
export interface PolyglotResult {
  stdout: string; stderr: string; code: number; durationMs: number; engine: string;
  /** compiler output (godbolt): warnings and errors, ANSI stripped */
  build?: { stdout: string; stderr: string; code: number };
  /** figures (matplotlib) */
  images?: RunImage[];
  /** the text a React component rendered */
  rendered?: string;
  /** SQL result tables */
  tables?: { columns: string[]; values: unknown[][] }[];
  /** notes about how the code was adapted to run (e.g. Java's public class) */
  notes?: string[];
  timedOut?: boolean;
}

/* -------------------------------------------------- Compiler Explorer */

export const GODBOLT_ORIGIN = "https://godbolt.org";
export interface GodboltCompiler { id: string; name: string; lang?: string; supportsExecute?: boolean; semver?: string; instructionSet?: string }

const UNSTABLE = /trunk|nightly|snapshot|beta|\bdev\b|assert|experimental|\(main\)|latest|-rc|rc\d|preview/i;
const verKey = (v: string) => (v.match(/\d+/g) ?? []).slice(0, 4).map((n) => Number(n));
const cmpVer = (a: number[], b: number[]) => { for (let i = 0; i < Math.max(a.length, b.length); i++) { const d = (a[i] ?? -1) - (b[i] ?? -1); if (d) return d; } return 0; };
const family = (id: string) => id.replace(/\d.*$/, "");

/**
 * Pick the compiler to run with: the language's Compiler Explorer default when it can execute; otherwise the newest
 * stable x86-64/JVM compiler of the default's family that can, then the newest stable one of any family.
 */
export function pickCompiler(compilers: GodboltCompiler[], defaultId?: string): GodboltCompiler | undefined {
  const exec = compilers.filter((c) => c.supportsExecute);
  const def = exec.find((c) => c.id === defaultId);
  if (def) return def;
  const stable = exec.filter((c) => !UNSTABLE.test(`${c.id} ${c.name} ${c.semver ?? ""}`) && (!c.instructionSet || ["amd64", "java", "x86"].includes(c.instructionSet)) && /\d/.test(c.semver || c.name));
  const newest = (list: GodboltCompiler[]) => [...list].sort((a, b) => cmpVer(verKey(b.semver || b.name), verKey(a.semver || a.name)))[0];
  const fam = defaultId ? stable.filter((c) => family(c.id) === family(defaultId)) : [];
  return newest(fam) ?? newest(stable) ?? exec[0];
}

/**
 * Compiler Explorer compiles `example.<ext>`, so a Java `public class Main` fails ("should be declared in a file named
 * Main.java"). Dropping `public` from top-level types is harmless for a single program; we report it as a note.
 */
export function adaptSourceForGodbolt(lang: string, source: string): { source: string; notes: string[] } {
  if (lang !== "java") return { source, notes: [] };
  let n = 0;
  const out = source.replace(/^(\s*)public\s+((?:(?:final|abstract|sealed|strictfp)\s+)*(?:class|interface|enum|record)\s)/gm, (_m, ind: string, rest: string) => { n++; return `${ind}${rest}`; });
  return { source: out, notes: n ? [`Compiler Explorer compiles one file named example.java, so "public" was dropped from ${n} top-level type${n === 1 ? "" : "s"}.`] : [] };
}

export interface GodboltRequestOptions { args?: string[]; stdin?: string; compilerArgs?: string; /** assembly instead of running */ asm?: boolean }
/** The POST body for /api/compiler/<id>/compile. Extra files (headers, modules) go in `files`. */
export function godboltRequest(lang: string, source: string, extraFiles: Record<string, string> = {}, o: GodboltRequestOptions = {}) {
  const L = polyglotLang(lang); if (!L?.godbolt) throw new Error(`${lang} does not run on Compiler Explorer`);
  const files = Object.entries(extraFiles).map(([filename, contents]) => ({ filename, contents }));
  const options = o.asm
    ? { userArguments: o.compilerArgs ?? "", compilerOptions: {}, filters: { binary: false, commentOnly: true, demangle: true, directives: true, intel: true, labels: true, libraryCode: false, trim: false }, tools: [] }
    : { userArguments: o.compilerArgs ?? "", executeParameters: { args: o.args ?? [], stdin: o.stdin ?? "" }, compilerOptions: { executorRequest: true }, filters: { execute: true }, tools: [] };
  return { source, options, lang: L.godbolt, ...(files.length ? { files } : {}), allowStoreCodeDebug: false };
}

interface GbLine { text?: string }
interface GbResult { code?: number; stdout?: GbLine[]; stderr?: GbLine[]; didExecute?: boolean; timedOut?: boolean; truncated?: boolean; buildResult?: GbResult; asm?: GbLine[]; execResult?: GbResult }
const lines = (l?: GbLine[]) => (l ?? []).map((x) => stripAnsiAll(x.text ?? "")).join("\n");
const withNl = (s: string) => (s && !s.endsWith("\n") ? `${s}\n` : s);

/** Map a Compiler Explorer execute response to a run result (exit code -1 + build output when the build failed). */
export function godboltResult(json: unknown, compilerName: string, durationMs: number): PolyglotResult {
  const r = (json ?? {}) as GbResult;
  const b = r.buildResult;
  const build = b ? { stdout: withNl(lines(b.stdout)), stderr: withNl(lines(b.stderr)), code: b.code ?? 0 } : undefined;
  const engine = `Compiler Explorer · ${compilerName}`;
  if (!r.didExecute) {
    const why = build && build.code !== 0 ? `Build failed (exit ${build.code}).` : r.timedOut ? "Timed out." : withNl(lines(r.stderr)).trim() || "The program did not run.";
    return { stdout: "", stderr: withNl(build?.stderr ? `${build.stderr}${why}` : why), code: build && build.code !== 0 ? build.code : r.code ?? -1, durationMs, engine, build, timedOut: !!r.timedOut };
  }
  let stderr = withNl(lines(r.stderr));
  if (r.timedOut) stderr += "Compiler Explorer stopped the program: it ran too long.\n";
  if (r.truncated) stderr += "(output truncated by Compiler Explorer)\n";
  return { stdout: withNl(lines(r.stdout)), stderr, code: r.code ?? 0, durationMs, engine, build, timedOut: !!r.timedOut };
}

/** Assembly text from a Compiler Explorer asm response (or the build errors when it failed). */
export function godboltAsm(json: unknown): { asm: string; ok: boolean } {
  const r = (json ?? {}) as GbResult;
  if (r.code && r.code !== 0 && !(r.asm?.length)) return { asm: withNl(lines(r.stderr)) || "Compilation failed.", ok: false };
  return { asm: (r.asm ?? []).map((l) => l.text ?? "").join("\n"), ok: true };
}

/** A human message for a failed HTTP call to Compiler Explorer (rate limit, overload). */
export function godboltHttpError(status: number, retryAfter?: string | null): string {
  if (status === 429) return `godbolt.org is rate-limiting requests (HTTP 429)${retryAfter ? ` — try again in ${retryAfter} s` : " — wait a minute and try again"}.`;
  if (status >= 500) return `godbolt.org had a server error (HTTP ${status}) — it may be overloaded; try again shortly.`;
  return `godbolt.org rejected the request (HTTP ${status}).`;
}

/* ---------------------------------------------------- JS module bundling */

/** The esm.sh URL for a bare npm import (react and react-dom pinned so every package shares one React). */
export function esmShUrl(spec: string, reactVersion = "19.2.0"): string {
  const m = /^(@[^/]+\/[^/]+|[^/@][^/]*)(@[^/]+)?(\/.*)?$/.exec(spec);
  if (!m) return `https://esm.sh/${spec}`;
  const [, name, ver, sub = ""] = m;
  if (name === "react" || name === "react-dom") return `https://esm.sh/${name}@${ver ? ver.slice(1) : reactVersion}${sub}`;
  return `https://esm.sh/${name}${ver ?? ""}${sub}?external=react,react-dom`;
}
/** An import map for a React document so "react" from user code and from esm.sh packages resolve to one copy. */
export function reactImportMap(reactVersion = "19.2.0") {
  const r = `https://esm.sh/react@${reactVersion}`; const d = `https://esm.sh/react-dom@${reactVersion}`;
  return { imports: { react: r, "react/": `${r}/`, "react-dom": d, "react-dom/": `${d}/` } };
}
/** Resolve a relative import inside the virtual file tree ("./util" from "src/main.ts" → "src/util.ts"). */
export function resolveVirtual(files: Record<string, unknown>, from: string, spec: string): string | undefined {
  const dir = from.includes("/") ? from.slice(0, from.lastIndexOf("/")) : "";
  const parts = (dir ? `${dir}/${spec}` : spec).split("/");
  const stack: string[] = [];
  for (const p of parts) { if (p === "" || p === ".") continue; if (p === "..") stack.pop(); else stack.push(p); }
  const base = stack.join("/");
  for (const c of [base, ...[".ts", ".tsx", ".js", ".jsx", ".mjs", ".mts", ".json", ".css"].map((e) => base + e), ...["index.ts", "index.tsx", "index.js", "index.jsx"].map((i) => `${base}/${i}`)]) if (c in files) return c;
  // TS-style "./util.js" that refers to util.ts
  const noJs = base.replace(/\.(m?js|jsx)$/, ""); if (noJs !== base) for (const e of [".ts", ".tsx", ".mts"]) if (noJs + e in files) return noJs + e;
  return undefined;
}
