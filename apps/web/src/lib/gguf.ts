/**
 * The in-browser GGUF engine: llama.cpp in WebAssembly (wllama, MIT) behind core's GGUFEngineLike.
 *
 * - Models live in wllama's OPFS cache (Origin Private File System). Writes go through a worker with sync access handles, which is
 *   what iOS Safari supports; wllama also reopens a handle iOS closes mid-write. Uploaded files and Hugging Face downloads share it.
 * - Safari (iPhone, iPad, Mac) has no JSPI, so wllama needs its "compat" build there; without it WebGPU and models over 4 GB are
 *   off. The compat wasm is served from this app (CSP: no CDN), next to the default build.
 * - The ~11 MB / 18 MB wasm and the JS glue load only when a model is actually loaded or a file is stored.
 */
import { create } from "zustand";
import wasmUrl from "@wllama/wllama/esm/wasm/wllama.wasm?url";
import compatWasmUrl from "@wllama/wllama-compat/wasm/wllama.wasm?url";
import { CPU_ONLY_MAX_BYTES, ggufSplitPart, hfResolveUrl, readGGUFHeader, type GGUFChatParams, type GGUFChunk, type GGUFEngineLike, type GGUFInstalled, type GGUFProgress, type GGUFSupport } from "@omniforge/core";
import { publicFile } from "./assets";
import { gpuSupport } from "./webgpu";

type WllamaMod = typeof import("@wllama/wllama");
type Wllama = InstanceType<WllamaMod["Wllama"]>;
type Cache = InstanceType<WllamaMod["CacheManager"]>;

let mod: Promise<WllamaMod> | null = null;
const lib = () => (mod ??= import("@wllama/wllama").catch((e) => { mod = null; throw e; }));
let cache: Cache | null = null;
const getCache = async () => (cache ??= new (await lib()).CacheManager());

/** iPhone / iPod / Android phone, or an iPad (iPadOS reports a Mac user agent with touch). Phones and tablets get the phone limits. */
export function isMobileDevice(): boolean {
  const ua = navigator.userAgent;
  if (/iPhone|iPod|iPad|Android/.test(ua)) return true;
  return /Macintosh/.test(ua) && (navigator.maxTouchPoints ?? 0) > 1;
}
const needsCompat = () => typeof WebAssembly !== "object" || !("Suspending" in WebAssembly);

const UPLOAD_PREFIX = "upload://";
const nameOfUrl = (u: string) => decodeURIComponent(u.split("/").pop() ?? u);

/** Turn cache entries into models: split parts of one download become one model, keyed by the first part. */
function groupEntries(entries: { name: string; size: number; metadata: { originalURL: string } }[]): (GGUFInstalled & { parts: string[] })[] {
  const out: (GGUFInstalled & { parts: string[] })[] = [];
  const splits = new Map<string, typeof entries>();
  for (const e of entries) {
    const url = e.metadata?.originalURL ?? "";
    if (!/\.gguf$/i.test(url)) continue;
    const sp = ggufSplitPart(url);
    if (sp) { const k = url.replace(/-\d{5}-of-\d{5}\.gguf$/i, ""); splits.set(k, [...(splits.get(k) ?? []), e]); continue; }
    out.push(describe(url, e.name, e.size, [e.name]));
  }
  for (const parts of splits.values()) {
    parts.sort((a, b) => a.metadata.originalURL.localeCompare(b.metadata.originalURL));
    if (parts.length !== ggufSplitPart(parts[0]!.metadata.originalURL)!.total) continue; // a part is missing: not loadable
    out.push(describe(parts[0]!.metadata.originalURL, parts[0]!.name, parts.reduce((a, p) => a + p.size, 0), parts.map((p) => p.name)));
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}
function describe(url: string, key: string, bytes: number, parts: string[]): GGUFInstalled & { parts: string[] } {
  if (url.startsWith(UPLOAD_PREFIX)) return { key, name: nameOfUrl(url), bytes, source: "upload", parts };
  const m = url.match(/^https:\/\/huggingface\.co\/([^/]+\/[^/]+)\/resolve\/[^/]+\/(.+)$/);
  if (m) return { key, name: nameOfUrl(url), bytes, source: "huggingface", repo: m[1], file: decodeURIComponent(m[2]!), parts };
  return { key, name: nameOfUrl(url), bytes, source: "url", parts };
}

/** What happened the last time a model was loaded on this device: what "does it run here?" really means. */
export interface GGUFOutcome { ok: boolean; at: number; detail: string; tokensPerSec?: number; gpu?: boolean }
const OUTCOMES = "omniforge.gguf.outcomes";
export function readOutcomes(): Record<string, GGUFOutcome> { try { return JSON.parse(localStorage.getItem(OUTCOMES) ?? "{}"); } catch { return {}; } }
export function recordOutcome(key: string, o: GGUFOutcome) { try { localStorage.setItem(OUTCOMES, JSON.stringify({ ...readOutcomes(), [key]: o })); } catch { /* private mode */ } useGGUF.setState({ outcomes: readOutcomes() }); }

let engine: Wllama | null = null;
let loadedKey: string | null = null;
let loading: Promise<void> | null = null;
let usedGpu = false;

async function newEngine(): Promise<Wllama> {
  const { Wllama } = await lib(); const compat = needsCompat(); // the one-file edition downloads only the build this browser uses
  const w = new Wllama({ default: compat ? wasmUrl : await publicFile(wasmUrl) }, { suppressNativeLog: true, allowOffline: true });
  w.setCompat({ wasm: compat ? await publicFile(compatWasmUrl) : compatWasmUrl });
  return w;
}

async function unload() { const e = engine; engine = null; loadedKey = null; if (e) await e.exit().catch(() => undefined); }

/** llama.cpp refuses to put a byte that isn't valid UTF-8 into its JSON reply and throws `[json.exception.type_error.316]`;
 *  say what happened instead of showing that text. The text streamed before it has already been shown. */
export async function* guardStream<T>(it: AsyncIterable<T>): AsyncIterable<T> {
  try { yield* it; } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    if (/invalid UTF-8|type_error\.316/i.test(m)) throw new Error("The model produced a byte that isn't valid text, so llama.cpp stopped the answer. The text before it is kept; run it again or lower the temperature.");
    throw e;
  }
}

/** Refuse before writing gigabytes that cannot fit, saying how much is missing. `bytes` is what still has to be written. */
async function checkSpace(bytes: number, what: string) {
  const { usage = 0, quota } = await navigator.storage.estimate().catch(() => ({ usage: 0, quota: undefined }));
  if (quota && quota - usage < bytes * 1.02) throw new Error(`Not enough browser storage: ${what} ${(bytes / 1e9).toFixed(2)} GB and this site may use ${(Math.max(0, quota - usage) / 1e9).toFixed(2)} GB more. Free space on the device or remove a model.`);
}

export const ggufClient: GGUFEngineLike & {
  upload(file: File, onProgress?: (p: GGUFProgress) => void, signal?: AbortSignal): Promise<GGUFInstalled>;
  downloadHF(repo: string, files: string[], onProgress?: (p: GGUFProgress) => void, signal?: AbortSignal, bytes?: number): Promise<GGUFInstalled>;
  remove(key: string): Promise<void>;
  unload(): Promise<void>;
  storage(): Promise<{ usage?: number; quota?: number; persisted?: boolean }>;
  usingGpu(): boolean;
} = {
  async support(): Promise<GGUFSupport> {
    const phone = isMobileDevice();
    const isolated = typeof crossOriginIsolated === "boolean" && crossOriginIsolated;
    if (typeof WebAssembly !== "object") return { ok: false, reason: "this browser has no WebAssembly", webgpu: false, phone, compat: false, isolated };
    if (!navigator.storage?.getDirectory) return { ok: false, reason: "this browser has no Origin Private File System (needed to keep models); in Safari, leave Private Browsing", webgpu: false, phone, compat: false, isolated };
    const g = await gpuSupport();
    return { ok: true, webgpu: g.webgpu, phone, compat: needsCompat(), isolated };
  },

  async installed() {
    const c = await getCache();
    return groupEntries(await c.list()).map(({ parts: _p, ...m }) => m);
  },

  async load(key, onProgress) {
    if (loadedKey === key && engine) return;
    if (loading) await loading.catch(() => undefined);
    const run = async () => {
      const c = await getCache();
      const m = groupEntries(await c.list()).find((x) => x.key === key);
      if (!m) throw new Error("This model is no longer in the browser's storage.");
      await unload();
      onProgress?.({ loaded: 0, total: m.bytes, text: "Opening the model file…" });
      const blobs = await Promise.all(m.parts.map(async (n) => { const b = await c.open(n); if (!b) throw new Error(`Part ${n} is missing from storage`); return b; }));
      const phone = isMobileDevice();
      const g = await gpuSupport();
      const base = { n_ctx: phone ? 2048 : 4096, n_batch: phone ? 256 : 512, rpc_workers: 0 };
      onProgress?.({ loaded: 0, total: m.bytes, text: g.webgpu ? "Loading onto the GPU (WebGPU)…" : "Loading into memory (CPU)…" });
      let w = await newEngine();
      try { await w.loadModel(blobs, base); usedGpu = g.webgpu; }
      catch (e) {
        await w.exit().catch(() => undefined);
        // WebGPU can fail on a weak or busy GPU; the CPU path still works for anything that fits one wasm memory.
        if (!g.webgpu || m.bytes > CPU_ONLY_MAX_BYTES) throw e;
        onProgress?.({ loaded: 0, total: m.bytes, text: `WebGPU failed (${(e as Error).message}); retrying on the CPU…` });
        w = await newEngine();
        await w.loadModel(blobs, { ...base, n_gpu_layers: 0 }); usedGpu = false;
      }
      engine = w; loadedKey = key;
      onProgress?.({ loaded: m.bytes, total: m.bytes, text: "Ready" });
    };
    loading = run();
    try { await loading; } finally { loading = null; }
  },

  loaded: async () => loadedKey,
  usingGpu: () => usedGpu,

  async *stream(params: GGUFChatParams, signal?: AbortSignal): AsyncIterable<GGUFChunk> {
    if (!engine) throw new Error("No GGUF model is loaded");
    const it = await engine.createChatCompletion({ messages: params.messages, max_tokens: params.max_tokens ?? 512, temperature: params.temperature ?? 0.7, stream: true, abortSignal: signal });
    let finish: string | null | undefined; let usage: { input: number; output: number } | undefined; let pieces = 0;
    for await (const c of guardStream(it)) {
      const ch = c.choices?.[0];
      const text = ch?.delta?.content;
      if (text) { pieces++; yield { text }; }
      if (ch?.finish_reason) finish = ch.finish_reason;
      // llama.cpp reports token counts in `timings` (as llama-server does); OpenAI-style `usage` when present
      if (c.usage) usage = { input: c.usage.prompt_tokens ?? 0, output: c.usage.completion_tokens ?? 0 };
      else if (c.timings?.predicted_n) usage = { input: c.timings.prompt_n ?? 0, output: c.timings.predicted_n };
    }
    yield { finish: finish === "length" ? "length" : finish === "stop" ? "stop" : "other", usage: usage ?? { input: 0, output: pieces } };
  },

  /** Copy a .gguf picked on this device (iPhone Files, Mac Finder, …) into the browser's storage, checking it really is GGUF first. */
  async upload(file, onProgress, signal) {
    if (!file.size) throw new Error("This file is empty.");
    readGGUFHeader(new Uint8Array(await file.slice(0, 1 << 20).arrayBuffer())); // throws a readable error when it is not GGUF
    await checkSpace(file.size, "the file is");
    await navigator.storage.persist?.().catch(() => false);
    const c = await getCache();
    const url = `${UPLOAD_PREFIX}${file.size}-${file.lastModified}/${encodeURIComponent(file.name.endsWith(".gguf") ? file.name : `${file.name}.gguf`)}`;
    const name = await c.getNameFromURL(url);
    let done = 0;
    const counter = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, ctl) {
        if (signal?.aborted) throw new DOMException("Upload cancelled", "AbortError");
        done += chunk.byteLength; onProgress?.({ loaded: done, total: file.size, text: "Copying into this browser's storage…" }); ctl.enqueue(chunk);
      },
    });
    try {
      await c.write(name, file.stream().pipeThrough(counter), { originalURL: url, originalSize: file.size, etag: `upload-${file.size}-${file.lastModified}` });
      const stored = await c.getSize(name);
      if (stored !== file.size) throw new Error(`Only ${stored} of ${file.size} bytes were stored (storage full?)`);
    } catch (e) { await c.delete(name).catch(() => undefined); throw e; }
    return describe(url, name, file.size, [name]);
  },

  async downloadHF(repo, files, onProgress, signal, bytes = 0) {
    const c = await getCache();
    const urls = files.map((f) => hfResolveUrl(repo, f));
    const sizes = new Array<number>(urls.length).fill(0); const got = new Array<number>(urls.length).fill(0);
    if (bytes) { // an interrupted download continues, so what is already stored does not need new space
      const stored = await Promise.all(urls.map(async (u) => Math.max(0, await c.getSize(await c.getNameFromURL(u)))));
      const left = bytes - stored.reduce((a, b) => a + b, 0);
      if (left > 0) await checkSpace(left, "the download still needs");
    }
    await navigator.storage.persist?.().catch(() => false);
    const total = () => { const known = sizes.reduce((a, b) => a + b, 0); return sizes.every((s) => s > 0) ? known : Math.max(bytes, known); }; // parts not started yet still count
    for (let i = 0; i < urls.length; i++) {
      await c.download(urls[i]!, { signal, connections: isMobileDevice() ? 2 : 4, progressCallback: (p) => { got[i] = p.loaded; sizes[i] = p.total; onProgress?.({ loaded: got.reduce((a, b) => a + b, 0), total: total(), text: urls.length > 1 ? `Downloading part ${i + 1} of ${urls.length}…` : "Downloading…" }); } });
    }
    const m = groupEntries(await c.list()).find((x) => x.repo === repo && x.file === files[0]);
    if (!m) throw new Error("The download finished but the model is not in storage.");
    try { readGGUFHeader(new Uint8Array(await (await c.open(m.parts[0]!))!.slice(0, 1 << 20).arrayBuffer())); }
    catch (e) { for (const n of m.parts) await c.delete(n); throw new Error(`The downloaded file was deleted: ${(e as Error).message}`); }
    const { parts: _p, ...rest } = m; return rest;
  },

  async remove(key) {
    const c = await getCache();
    const m = groupEntries(await c.list()).find((x) => x.key === key);
    if (loadedKey === key) await unload();
    for (const n of m?.parts ?? [key]) await c.delete(n);
  },

  unload,
  async storage() { const e = await navigator.storage?.estimate?.().catch(() => undefined); return { usage: e?.usage, quota: e?.quota, persisted: await navigator.storage?.persisted?.().catch(() => undefined) }; },
};

export const useGGUF = create<{ busy: string | null; progress: GGUFProgress | null; error: string | null; outcomes: Record<string, GGUFOutcome> }>(() => ({ busy: null, progress: null, error: null, outcomes: readOutcomes() }));
