/**
 * The Code Runners' engine files, self-hosted under /runtimes/<engine>/<version>/ (copied from node_modules at build time,
 * served from node_modules in dev — nothing large is committed). Versioned paths, so a new engine version is a new URL.
 *   - Pyodide (MPL-2.0): CPython compiled to WebAssembly + its standard library
 *   - esbuild-wasm (MIT): the TypeScript/JSX transpiler and bundler
 *   - sql.js (MIT): SQLite compiled to WebAssembly
 *   - wasmoon (MIT): Lua 5.4 compiled to WebAssembly
 * Ruby's 30 MB interpreter is not copied: it is fetched from jsDelivr on first use (see apps/web/src/lib/runtimes/engines.ts).
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
/** A package's folder, also for packages whose "exports" hide ./package.json (sql.js): resolve its entry, walk up to its package.json. */
const pkgDir = (name) => {
  try { return path.dirname(require.resolve(`${name}/package.json`)); } catch { /* subpath not exported */ }
  let d = path.dirname(require.resolve(name));
  for (;;) {
    const pj = path.join(d, "package.json");
    if (fs.existsSync(pj) && JSON.parse(fs.readFileSync(pj, "utf8")).name === name) return d;
    const up = path.dirname(d); if (up === d) throw new Error(`can't find the package folder of ${name}`); d = up;
  }
};
const version = (name) => JSON.parse(fs.readFileSync(path.join(pkgDir(name), "package.json"), "utf8")).version;

/** @returns {{ versions: Record<string, string>, files: { url: string, from: string, type: string }[] }} */
export function runtimeAssets() {
  const v = { pyodide: version("pyodide"), esbuild: version("esbuild-wasm"), sqljs: version("sql.js"), wasmoon: version("wasmoon") };
  const t = { ".wasm": "application/wasm", ".mjs": "text/javascript", ".json": "application/json", ".zip": "application/zip" };
  const files = [
    ...["pyodide.mjs", "pyodide.asm.mjs", "pyodide.asm.wasm", "python_stdlib.zip", "pyodide-lock.json"].map((f) => ({ url: `runtimes/pyodide/${v.pyodide}/${f}`, from: path.join(pkgDir("pyodide"), f) })),
    { url: `runtimes/esbuild/${v.esbuild}/esbuild.wasm`, from: path.join(pkgDir("esbuild-wasm"), "esbuild.wasm") },
    { url: `runtimes/sqljs/${v.sqljs}/sql-wasm-browser.wasm`, from: path.join(pkgDir("sql.js"), "dist/sql-wasm-browser.wasm") },
    { url: `runtimes/wasmoon/${v.wasmoon}/glue.wasm`, from: path.join(pkgDir("wasmoon"), "dist/glue.wasm") },
  ].map((f) => ({ ...f, type: t[path.extname(f.from)] ?? "application/octet-stream" }));
  return { versions: v, files };
}
