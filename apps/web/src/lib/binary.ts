/**
 * Binary Lab runtime: lazy loaders for the Capstone and wabt WebAssembly builds (self-hosted, never fetched from a CDN),
 * the in-browser analysis pipeline, and the hand-off used by "Open in Binary Lab" (bytes fetched through the guarded
 * /api/binary/fetch or the desktop bridge — robots.txt and size limits enforced server-side).
 */
import { analyzeProgram, capstoneEngine, parseBinary, splitWat, wasmToWat, SUPPORTED_DISASM_ARCHES, type BinaryInfo, type CapstoneModule, type Program, type WabtModule, type WatFunction, type DeepResult } from "@omniforge/core";
import { apiBase } from "@/lib/assets";
import { useApp } from "@/lib/store";

let csP: Promise<CapstoneModule> | null = null;
let wabtP: Promise<WabtModule> | null = null;

/** Capstone (BSD-3-Clause) compiled to WebAssembly — ~3 MB, loaded only when a native binary is opened. */
export function loadCapstone(): Promise<CapstoneModule> {
  return (csP ??= (async () => {
    const [mod, url] = await Promise.all([import("@alexaltea/capstone-js"), import("@alexaltea/capstone-js/dist/capstone.wasm?url")]);
    const factory = ((mod as { default?: unknown }).default ?? mod) as (o: { locateFile: (p: string) => string }) => Promise<CapstoneModule>;
    return factory({ locateFile: () => url.default });
  })().catch((e) => { csP = null; throw e; }));
}

/** wabt (Apache-2.0) — the wasm is embedded in its JS; loaded only when a WebAssembly module is opened. */
export function loadWabt(): Promise<WabtModule> {
  return (wabtP ??= (async () => {
    const mod = await import("wabt");
    const factory = ((mod as { default?: unknown }).default ?? mod) as () => Promise<WabtModule>;
    return factory();
  })().catch((e) => { wabtP = null; throw e; }));
}

export interface LabFile { name: string; bytes: Uint8Array; source?: string }
export interface Analysis { info: BinaryInfo; program?: Program; wat?: WatFunction[]; watText?: string; disasmError?: string; ms: number; /** Architectures in a universal Mach-O, in file order. */ slices?: string[] }

/** Parse, then disassemble (native) or convert to WAT (WebAssembly). Throws only when the file is not a supported binary. */
export async function analyse(file: LabFile, sliceIndex = 0): Promise<Analysis> {
  const t0 = performance.now();
  let info = parseBinary(file.bytes);
  const slices = info.slices?.map((s) => s.arch);
  if (info.slices?.length) info = info.slices[Math.min(sliceIndex, info.slices.length - 1)]!.info;
  const out: Analysis = { info, ms: 0, slices };
  if (info.format === "wasm") {
    try { const wabt = await loadWabt(); out.watText = wasmToWat(wabt, file.bytes); out.wat = splitWat(out.watText); }
    catch (e) { out.disasmError = `wasm2wat failed: ${(e as Error).message}`; }
  } else if (SUPPORTED_DISASM_ARCHES.includes(info.arch)) {
    try { const cs = await loadCapstone(); out.program = analyzeProgram(file.bytes, info, capstoneEngine(cs, info.arch, info.endian)); }
    catch (e) { out.disasmError = `Disassembly failed: ${(e as Error).message}`; }
  } else out.disasmError = `No disassembler for architecture “${info.arch}”.`;
  out.ms = Math.round(performance.now() - t0);
  return out;
}

/* ---------------- "Open in Binary Lab" hand-off ---------------- */

let pending: LabFile | null = null;
export const takePendingBinary = () => { const p = pending; pending = null; return p; };

/** Download a binary named by a crawl through the guarded server path (or the desktop bridge for local addresses). */
export async function fetchBinary(url: string, signal?: AbortSignal): Promise<LabFile> {
  const { bridge, settings } = useApp.getState();
  const viaBridge = !!bridge && settings.preferBridge;
  const res = viaBridge
    ? await bridge!.raw("POST", "/bridge/binary/fetch", { url }, signal)
    : await fetch(`${apiBase()}/api/binary/fetch`, { method: "POST", signal, headers: { "content-type": "application/json" }, body: JSON.stringify({ url }) });
  if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error(j.error ?? `Download failed (${res.status})`); }
  const bytes = new Uint8Array(await res.arrayBuffer());
  const final = res.headers.get("x-final-url") ?? url;
  let name = new URL(final).pathname.split("/").pop() || "download.bin"; try { name = decodeURIComponent(name); } catch { /* a stray % in the address: keep it as is */ }
  return { name, bytes, source: final };
}
export async function openInBinaryLab(url: string): Promise<void> { pending = await fetchBinary(url); }

/* ---------------- desktop deep analysis (Ghidra / radare2 / rizin via the bridge) ---------------- */

/** Mirrors DeepToolStatus in packages/server/src/bridge/binre.ts. */
export interface BinreTool { id: "ghidra" | "radare2" | "rizin"; name: string; status: "available" | "not-installed"; path?: string; version?: string; install: string; decompiler: string }
export async function binreStatus(): Promise<BinreTool[] | null> {
  const b = useApp.getState().bridge; if (!b) return null;
  return b.get<BinreTool[]>("/bridge/binre/status");
}
export async function deepAnalyse(tool: BinreTool["id"], file: LabFile, signal?: AbortSignal): Promise<DeepResult> {
  const b = useApp.getState().bridge; if (!b) throw new Error("Deep analysis needs the OmniForge desktop app or companion.");
  let bin = ""; for (let i = 0; i < file.bytes.length; i += 0x8000) bin += String.fromCharCode(...file.bytes.subarray(i, i + 0x8000));
  return b.post<DeepResult>("/bridge/binre/analyze", { tool, name: file.name, b64: btoa(bin), max: 200 }, signal);
}
