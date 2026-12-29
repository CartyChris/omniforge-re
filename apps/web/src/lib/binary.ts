/**
 * Binary Lab runtime: starts the analysis worker for a file, and the hand-off used by "Open in Binary Lab" (bytes fetched through the
 * guarded /api/binary/fetch or the desktop bridge — robots.txt and size limits enforced server-side).
 */
import type { DeepResult } from "@omniforge/core";
import { apiBase } from "@/lib/assets";
import { useApp } from "@/lib/store";
import { createEngine, type LabFile, type LabSummary } from "./binaryEngine";
import { startLab, type Lab } from "./binaryRpc";

export { analyse, loadCapstone, loadWabt, type LabFile } from "./binaryEngine";

/** Open a file in an analysis worker of its own (in the page when workers can't start). Stop it with the signal, or later with `lab.close()`. */
export async function openLab(file: LabFile, o: { onProgress?: (message: string) => void; signal?: AbortSignal } = {}): Promise<{ lab: Lab; summary: LabSummary }> {
  const lab = await startLab(file, { ...o, create: createEngine, spawn: () => new Worker(new URL("./binary.worker.ts", import.meta.url), { type: "module" }) });
  const stop = () => lab.close(); o.signal?.addEventListener("abort", stop, { once: true });
  try { return { lab, summary: await lab.api.open(0) }; }
  catch (e) { lab.close(); throw e; }
  finally { o.signal?.removeEventListener("abort", stop); }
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
export async function deepAnalyse(tool: BinreTool["id"], file: { name: string; base64: () => Promise<string> }, signal?: AbortSignal): Promise<DeepResult> {
  const b = useApp.getState().bridge; if (!b) throw new Error("Deep analysis needs the OmniForge desktop app or companion.");
  return b.post<DeepResult>("/bridge/binre/analyze", { tool, name: file.name, b64: await file.base64(), max: 200 }, signal);
}
