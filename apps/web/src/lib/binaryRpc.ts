/**
 * The line between the Binary Lab page and its engine (binaryEngine.ts). The engine normally lives in a worker, which gets the file's
 * bytes once and is ended to stop it. When a worker can't start, the same engine runs in the page. Whatever goes wrong becomes an error
 * for every question still open: nothing waits for ever.
 */
import type { createEngine, Engine, LabFile, LabSummary } from "./binaryEngine";

type Arrow<F> = F extends (...a: infer A) => infer R ? (...a: A) => Promise<Awaited<R>> : never;
export type LabApi = { [K in Exclude<keyof Engine, "open">]: Arrow<Engine[K]> } & { open(slice?: number): Promise<LabSummary> };
export interface Lab { api: LabApi; /** "page": a worker could not start, so long steps make the page pause */ mode: "worker" | "page"; size: number; close(): void }

const METHODS = ["open", "overview", "hashes", "sections", "strings", "hex", "functions", "fn", "wat", "callGraph", "prompt", "reportJson", "reportMarkdown", "investigation", "base64"] as const satisfies readonly (keyof Engine)[];
type Method = (typeof METHODS)[number];
// a method added to the engine and forgotten above is a type error here
const complete: Exclude<keyof Engine, Method> extends never ? true : false = true; void complete;

export type ToWorker = { type: "file"; name: string; bytes: Uint8Array } | { type: "call"; id: number; method: Method; args: unknown[] };
export type FromWorker = { type: "ready" } | { type: "progress"; message: string } | { type: "result"; id: number; value: unknown } | { type: "error"; id: number; message: string };
/** The parts of a Worker used here, so tests can stand one in. */
export interface WorkerLike { postMessage(m: ToWorker, transfer: Transferable[]): void; terminate(): void; onmessage: ((e: MessageEvent) => void) | null; onerror: ((e: ErrorEvent) => void) | null; onmessageerror: ((e: MessageEvent) => void) | null }

type Create = typeof createEngine;
const run = (engine: Engine, method: Method, args: unknown[], onProgress: (m: string) => void): unknown =>
  method === "open" ? engine.open(args[0] as number | undefined, onProgress) : (engine[method] as (...a: unknown[]) => unknown)(...args);

/** The worker's side: returns its message handler. */
export function serveEngine(create: Create, post: (m: FromWorker) => void) {
  let engine: Engine | null = null;
  return async (m: ToWorker) => {
    if (m.type === "file") { engine = create({ name: m.name, bytes: m.bytes }); return; }
    try {
      if (!engine) throw new Error("No file is open.");
      post({ type: "result", id: m.id, value: await run(engine, m.method, m.args, (message) => post({ type: "progress", message })) });
    } catch (e) { post({ type: "error", id: m.id, message: (e as Error)?.message || String(e) }); }
  };
}

const stopped = () => new DOMException("Stopped", "AbortError");
export interface StartOptions { create: Create; spawn: () => WorkerLike; onProgress?: (message: string) => void; signal?: AbortSignal; /** how long a worker may take to load before the page does the work itself */ startMs?: number }

/** Start an engine for a file. In a worker the bytes are handed over: `file.bytes` is empty afterwards unless it was a view of a larger buffer. */
export async function startLab(file: LabFile, o: StartOptions): Promise<Lab> {
  const size = file.bytes.length; const progress = (m: string) => o.onProgress?.(m);
  const w = await startWorker(o);
  if (o.signal?.aborted) { w?.terminate(); throw stopped(); }
  const api = (call: (method: Method, args: unknown[]) => Promise<unknown>) => Object.fromEntries(METHODS.map((m) => [m, (...args: unknown[]) => call(m, args)])) as unknown as LabApi;
  if (!w) {
    let engine: Engine | null = o.create(file);
    return { mode: "page", size, close: () => { engine = null; }, api: api(async (m, args) => {
      await new Promise((r) => setTimeout(r, 0)); // let the page show what was clicked first
      if (!engine) throw stopped();
      const value = await run(engine, m, args, progress); if (!engine) throw stopped(); return value;
    }) };
  }
  let next = 0; let dead: Error | null = null; const open = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  const end = (e: Error) => { if (dead) return; dead = e; w.terminate(); for (const p of open.values()) p.reject(e); open.clear(); };
  w.onmessage = (e) => {
    const m = e.data as FromWorker;
    if (m.type === "progress") progress(m.message);
    else if (m.type === "result") { open.get(m.id)?.resolve(m.value); open.delete(m.id); }
    else if (m.type === "error") { open.get(m.id)?.reject(new Error(m.message)); open.delete(m.id); }
  };
  w.onerror = (e) => end(new Error(`The analysis stopped unexpectedly${e.message ? `: ${e.message}` : ""}. The file may be too large for this device. Open it again to retry.`));
  w.onmessageerror = () => end(new Error("The analysis sent something the browser could not read. Open the file again to retry."));
  const { buffer, byteLength } = file.bytes;
  const bytes = byteLength === buffer.byteLength ? file.bytes : file.bytes.slice(); // handing over a view would take the rest of its buffer too
  w.postMessage({ type: "file", name: file.name, bytes }, [bytes.buffer as ArrayBuffer]);
  return { mode: "worker", size, close: () => end(stopped()), api: api((method, args) => new Promise((resolve, reject) => {
    if (dead) { reject(dead); return; }
    const id = ++next; open.set(id, { resolve, reject });
    try { w.postMessage({ type: "call", id, method, args }, []); } catch (e) { open.delete(id); reject(e as Error); }
  })) };
}

/** A worker that has loaded, or null. The file is only sent after that, so a worker that never starts can't take it along. */
function startWorker(o: StartOptions): Promise<WorkerLike | null> {
  let w: WorkerLike;
  try { w = o.spawn(); } catch { return Promise.resolve(null); }
  return new Promise((resolve) => {
    const done = (ok: boolean) => { clearTimeout(timer); o.signal?.removeEventListener("abort", give); if (!ok) w.terminate(); w.onmessage = w.onerror = null; resolve(ok ? w : null); };
    const give = () => done(false); const timer = setTimeout(give, o.startMs ?? 20_000);
    o.signal?.addEventListener("abort", give, { once: true });
    w.onmessage = (e) => { if ((e.data as FromWorker).type === "ready") done(true); };
    w.onerror = give;
  });
}
