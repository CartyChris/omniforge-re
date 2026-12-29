/** Messages between the page and the runtime workers. */
import type { PolyglotResult } from "@omniforge/core";
import { publicFile, publicFolder, publicUrl } from "../assets";

declare global { const __RUNTIME_VERSIONS__: { pyodide: string; esbuild: string; sqljs: string; wasmoon: string } }

export interface WorkerJob { id: number; op: string; files: Record<string, string>; entry: string; stdin?: string; args?: string[]; [k: string]: unknown }
export type WorkerReply =
  | { id: number; type: "out"; stream: "stdout" | "stderr"; text: string }
  | { id: number; type: "status"; text: string }
  | { id: number; type: "result"; result: Omit<PolyglotResult, "durationMs" | "stdout" | "stderr"> & Partial<Pick<PolyglotResult, "stdout" | "stderr">>; data?: unknown }
  | { id: number; type: "error"; message: string };

export const VERSIONS = __RUNTIME_VERSIONS__;
export const assetUrl = (engine: "pyodide" | "esbuild" | "sqljs" | "wasmoon", file: string) => publicUrl(`/runtimes/${engine}/${VERSIONS[engine]}/${file}`);
/** Pyodide's loader, and the folder it finds the interpreter and standard library in. */
export const pyodideFiles = async () => ({ loader: await publicFile(assetUrl("pyodide", "pyodide.mjs")), indexURL: await publicFolder(assetUrl("pyodide", ""), "pyodide.asm.mjs") });
/** Pyodide's own packages (numpy, pandas, matplotlib …) come from its CDN build of the same version. */
export const PYODIDE_PACKAGES_URL = `https://cdn.jsdelivr.net/pyodide/v${VERSIONS.pyodide}/full/`;
/** Ruby 3.4 + stdlib (30 MB): too large to ship in the app, so it is fetched from jsDelivr once and cached by the browser. Your code is not sent. */
export const RUBY_VERSION = "3.4"; export const RUBY_WASM_PKG = "2.10.1";
export const RUBY_WASM_URL = `https://cdn.jsdelivr.net/npm/@ruby/${RUBY_VERSION}-wasm-wasi@${RUBY_WASM_PKG}/dist/ruby+stdlib.wasm`;
