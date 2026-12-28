/**
 * Downloads the engine files a program needs. Every file has one fixed address, size and SHA-256 (engines.generated.ts); bytes that do not
 * match are refused, wherever they came from. Verified files are kept in the browser's cache, so each engine downloads once.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { inflateSync } from "fflate";
import { BOXEDWINE, ENGINE_FILES } from "./engines.generated.js";

export interface EngineCache { get(sha: string): Promise<Uint8Array | undefined>; set(sha: string, bytes: Uint8Array): Promise<void> }
export interface EngineProgress { done: number; total: number; file: string }
export interface LoadOptions {
  fetch?: typeof fetch; cache?: EngineCache; signal?: AbortSignal; onProgress?: (p: EngineProgress) => void;
  /** This app's own range proxy for the Wine archive: GitHub's download sends no CORS headers, so a page cannot read it directly. */
  wineUrl?: string;
  stallMs?: number;
  /** Or the archive itself, picked by the user. Its entries are checked like any download. */
  wineZip?: Blob;
}
type WineName = keyof typeof BOXEDWINE.files;
const wineFile = (n: string) => (BOXEDWINE.files as Record<string, { size: number; sha256: string; range: readonly number[]; deflate: boolean }>)[n];
export const engineFile = (n: string): { size: number; sha256: string } | undefined => ENGINE_FILES[n] ?? wineFile(n);
/** Bytes that travel over the network for these files. */
export const downloadSize = (names: string[]) => names.reduce((t, n) => t + (ENGINE_FILES[n]?.size ?? wineFile(n)?.range[1] ?? 0), 0);

const hex = (b: Uint8Array) => { let r = ""; for (const x of b) r += x.toString(16).padStart(2, "0"); return r; };
export async function sha256Hex(b: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle; // absent on plain-http pages
  return hex(subtle ? new Uint8Array(await subtle.digest("SHA-256", b as Uint8Array<ArrayBuffer>)) : sha256(b));
}

/** A connection that delivers nothing for this long is given up, and the file is tried once more. */
export const STALL_MS = 45_000;
async function alive<T>(p: Promise<T>, ms: number): Promise<T> { let t: ReturnType<typeof setTimeout>; try { return await Promise.race([p, new Promise<never>((_, no) => { t = setTimeout(() => no(new Error("the connection stopped")), ms); })]); } finally { clearTimeout(t!); } }
async function body(res: Response, size: number, onBytes: (n: number) => void, stall: number): Promise<Uint8Array> {
  const out = new Uint8Array(size); let at = 0;
  if (!res.body) { const b = new Uint8Array(await res.arrayBuffer()); onBytes(b.length); return b; }
  const r = res.body.getReader();
  for (;;) { const { value, done } = await alive(r.read(), stall).catch((e) => { void r.cancel().catch(() => {}); throw e; }); if (done) break; if (at + value.length > size) { await r.cancel().catch(() => {}); throw new Error("it is larger than expected"); } out.set(value, at); at += value.length; onBytes(value.length); }
  if (at !== size) throw new Error(`it stopped after ${at} of ${size} bytes`);
  return out;
}
/** Runs `job` on every item, at most `width` at a time, and stops at the first failure. */
async function pool<T>(items: T[], width: number, job: (x: T, i: number) => Promise<void>) { let i = 0; await Promise.all(Array.from({ length: Math.min(width, items.length) }, async () => { while (i < items.length) { const n = i++; await job(items[n]!, n); } })); }

const CHUNK = 4 * 1024 * 1024;
export async function loadEngineFiles(names: string[], o: LoadOptions = {}): Promise<{ name: string; bytes: Uint8Array }[]> {
  const f = o.fetch ?? fetch.bind(globalThis); const stall = o.stallMs ?? STALL_MS; const total = downloadSize(names); let done = 0; const out = new Map<string, Uint8Array>();
  let told = 0; // a page redraws on every report: ten a second are plenty, one per 64 KB chunk made a 98 MB download take a minute
  const add = (n: number, file: string) => { done += n; const now = Date.now(); if (now - told < 100 && done < total) return; told = now; o.onProgress?.({ done, total, file }); };
  const once = async (name: string): Promise<Uint8Array> => {
    const e = ENGINE_FILES[name]; let got = 0; const count = (n: number) => { got += n; add(n, name); };
    try {
      if (e) { const res = await alive(f(e.url, { signal: o.signal, credentials: "omit", referrerPolicy: "no-referrer" }), stall); if (!res.ok) throw new Error(`the server answered HTTP ${res.status}`); return await body(res, e.size, count, stall); }
      const w = wineFile(name)!; const [start, len] = [w.range[0]!, w.range[1]!]; let raw: Uint8Array;
      if (o.wineZip) { raw = new Uint8Array(await o.wineZip.slice(start, start + len).arrayBuffer()); count(raw.length); }
      else {
        if (!o.wineUrl) throw new Error("the Wine archive has to be added by hand here");
        raw = new Uint8Array(len); const parts = Array.from({ length: Math.ceil(len / CHUNK) }, (_, i) => i * CHUNK);
        // no-store: Chromium lets only one request at a time use a URL's cache entry, so parallel ranges would wait 20 s for each other
        await pool(parts, 3, async (at) => { const n = Math.min(CHUNK, len - at); const res = await alive(f(o.wineUrl!, { signal: o.signal, cache: "no-store", headers: { range: `bytes=${start + at}-${start + at + n - 1}` } }), stall); if (res.status !== 206) throw new Error(`the server answered HTTP ${res.status}`); raw.set(await body(res, n, count, stall), at); });
      }
      return w.deflate ? inflateSync(raw, { out: new Uint8Array(w.size) }) : raw;
    } catch (err) { add(-got, name); throw err; }
  };
  await pool(names, 4, async (name) => {
    const e = engineFile(name); if (!e) throw new Error(`Unknown engine file ${name}`);
    const wire = downloadSize([name]);
    const kept = await o.cache?.get(e.sha256).catch(() => undefined);
    if (kept && kept.length === e.size && (await sha256Hex(kept)) === e.sha256) { add(wire, name); out.set(name, kept); return; }
    let last: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      o.signal?.throwIfAborted();
      try {
        const b = await once(name); const got = await sha256Hex(b);
        if (b.length !== e.size || got !== e.sha256) { add(-wire, name); throw new Error("its contents are not the expected ones, so it was not used"); }
        out.set(name, b); await o.cache?.set(e.sha256, b).catch(() => {}); return;
      } catch (err) { if (o.signal?.aborted) throw err; last = err; }
    }
    throw new Error(`Could not get ${name.split("/").pop()}: ${(last as Error).message}`);
  });
  return names.map((name) => ({ name, bytes: out.get(name)! }));
}
export const WINE_FILES = Object.keys(BOXEDWINE.files) as WineName[];

/** Verified files in the browser's Cache storage. Undefined where the browser has none (opaque origins, some private windows). */
export function browserEngineCache(name = "omniforge-launch"): EngineCache | undefined {
  try { if (typeof caches === "undefined") return undefined; } catch { return undefined; } // Safari throws in an opaque origin
  const key = (sha: string) => `https://launch.invalid/${sha}`;
  return {
    async get(sha) { const r = await (await caches.open(name)).match(key(sha)); return r ? new Uint8Array(await r.arrayBuffer()) : undefined; },
    async set(sha, b) { await (await caches.open(name)).put(key(sha), new Response(b as Uint8Array<ArrayBuffer>)); },
  };
}
