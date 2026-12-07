/**
 * Main-thread client for the WebLLM worker. Implements core's WebLLMEngineLike so the WebLLMProvider can stream from it, and adds the
 * download/delete/size operations the Local Models page needs. The 7 MB runtime loads only when something actually asks for it.
 */
import { create } from "zustand";
import { toWebLLMCatalogue, weightBytesFromNdarrayCache, type WebLLMCatalogEntry, type WebLLMChatParams, type WebLLMChunk, type WebLLMEngineLike, type WebLLMProgress } from "@omniforge/core";
import { gpuSupport } from "./webgpu";

type Pending = { resolve: (v: any) => void; reject: (e: Error) => void; onProgress?: (p: WebLLMProgress) => void; onChunk?: (c: WebLLMChunk) => void };

let worker: Worker | null = null;
let seq = 0;
const pending = new Map<number, Pending>();

function getWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL("./webllm.worker.ts", import.meta.url), { type: "module", name: "webllm" });
  worker.onmessage = (ev) => {
    const m = ev.data as { id: number; ok?: boolean; value?: unknown; error?: string; progress?: WebLLMProgress; chunk?: WebLLMChunk };
    const p = pending.get(m.id); if (!p) return;
    if (m.progress) return p.onProgress?.(m.progress);
    if (m.chunk) return p.onChunk?.(m.chunk);
    pending.delete(m.id);
    if (m.ok) p.resolve(m.value); else p.reject(new Error(m.error ?? "WebLLM worker error"));
  };
  worker.onerror = (e) => { const err = new Error(`The WebLLM worker failed to start: ${e.message || "script error"}`); for (const p of pending.values()) p.reject(err); pending.clear(); worker?.terminate(); worker = null; };
  return worker;
}

function call<T>(op: string, args?: unknown, hooks: Omit<Pending, "resolve" | "reject"> = {}): Promise<T> {
  const id = ++seq;
  return new Promise<T>((resolve, reject) => { pending.set(id, { resolve, reject, ...hooks }); getWorker().postMessage({ id, op, args }); });
}

let catalogue: Promise<WebLLMCatalogEntry[]> | null = null;

export const webllmClient: WebLLMEngineLike & {
  download(id: string, onProgress?: (p: WebLLMProgress) => void): Promise<void>;
  remove(id: string): Promise<void>;
  weightBytes(e: WebLLMCatalogEntry): Promise<number | undefined>;
} = {
  support: () => gpuSupport(),
  catalogue() { catalogue ??= call<unknown>("catalogue").then(toWebLLMCatalogue).catch((e) => { catalogue = null; throw e; }); return catalogue; },
  cached: (ids) => call("cached", { ids }),
  async load(id, onProgress) { await call("load", { model: id }, { onProgress }); },
  loaded: () => call("loaded"),
  async *stream(params: WebLLMChatParams) {
    const q: WebLLMChunk[] = []; let done = false; let err: Error | null = null; let wake: (() => void) | null = null;
    call("chat", { params }, { onChunk: (c) => { q.push(c); wake?.(); } }).then(() => { done = true; wake?.(); }, (e) => { err = e; done = true; wake?.(); });
    while (!done || q.length) { if (q.length) { yield q.shift()!; continue; } await new Promise<void>((r) => (wake = r)); wake = null; }
    if (err) throw err;
  },
  async interrupt() { if (worker) await call("interrupt"); },
  /** Downloading = loading once: WebLLM fetches into the Cache API, then the model is on the GPU, ready. */
  async download(id, onProgress) { await this.load(id, onProgress); },
  async remove(id) { await call("delete", { model: id }); },
  async weightBytes(e) {
    try { const r = await fetch(`${e.model.replace(/\/$/, "")}/resolve/main/ndarray-cache.json`); if (!r.ok) return undefined; return weightBytesFromNdarrayCache(await r.json()); } catch { return undefined; }
  },
};

/** UI state for downloads (shared by Local Models and the provider). */
export const useWebLLM = create<{ busy: string | null; progress: WebLLMProgress | null; error: string | null }>(() => ({ busy: null, progress: null, error: null }));
