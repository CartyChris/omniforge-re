/**
 * Any GGUF model, run inside the browser by llama.cpp compiled to WebAssembly (wllama, MIT), as an ordinary Provider.
 *
 * Like the WebLLM provider, core never imports the runtime: the web app registers an engine with `setGGUFEngineFactory`. This file
 * holds everything that can be decided without a browser — the curated catalogue (every repo, file and byte count read from the
 * Hugging Face API on 2026-12-12), the size → "where can this run" rules, the GGUF header check used on uploads, and parsers for the
 * Hugging Face search and file-list APIs — so all of it is unit-tested.
 *
 * Only models already in this browser's storage (uploaded or downloaded) are listed, so routing never starts a download.
 */
import { finalize } from "../models.js";
import { ProviderError, type ChatEvent, type ChatRequest, type ModelInfo, type Provider, type ProviderConfig, type ProviderStatus } from "../types.js";

/* ------------------------------------------------------------------ catalogue ------------------------------------------------------------------ */

export type GGUFTag = "official" | "uncensored" | "coder" | "gamedev" | "3d" | "reasoning";

export interface GGUFFile {
  /** Path inside the repo. For a split model, the first part (…-00001-of-0000N.gguf). */
  file: string;
  /** Total bytes of all parts. */
  bytes: number;
  /** Every part, in order, when the model is split with llama-gguf-split. */
  parts?: string[];
  quant: string;
}

export interface GGUFCatalogEntry {
  id: string;
  name: string;
  repo: string;
  /** Recommended file first; smaller alternatives after it. */
  files: GGUFFile[];
  licence: string;
  params: string;
  tags: GGUFTag[];
  /** One line on what it is, from its model card. */
  about: string;
  /** Who made the fine-tune or quantisation, when it is not the original lab. */
  by?: string;
}

const f = (file: string, bytes: number, quant: string, parts?: string[]): GGUFFile => ({ file, bytes, quant, ...(parts ? { parts } : {}) });

/** Hand-picked, verified against huggingface.co/api/models/<repo>?blobs=true. Sizes are exact byte counts or the API's GB rounding ×1e9. */
export const GGUF_CATALOGUE: GGUFCatalogEntry[] = [
  // ---- small: run on phones and on any laptop, with or without WebGPU
  { id: "lfm3-1.7b", name: "LFM3 1.7B", repo: "LiquidAI/LFM3-1.7B-GGUF", files: [f("LFM3-1.7B-Q4_K_M.gguf", 1099627808, "Q4_K_M"), f("LFM3-1.7B-QAD-Q4_0.gguf", 1049615680, "Q4_0"), f("LFM3-1.7B-Q8_0.gguf", 1846238496, "Q8_0")], licence: "LFM Open License (other)", params: "1.7B", tags: ["official"], about: "Liquid AI's LFM3, the official GGUF build." },
  { id: "lfm3-1.7b-uncensored", name: "LFM3 1.7B Uncensored", repo: "AtomicChat/LFM3-1.7B-Uncensored-GGUF", files: [f("LFM3-1.7B-Uncensored-AD-Q4_K_M.gguf", 1132208000, "Q4_K_M"), f("LFM3-1.7B-Uncensored-AD-Q6_K.gguf", 1587969920, "Q6_K")], licence: "LFM Open License (other)", params: "1.7B", tags: ["uncensored"], by: "AtomicChat", about: "Refusal-removed LFM3." },
  { id: "lfm3-1.7b-heretic", name: "LFM3 1.7B Heretic Abliterated", repo: "Vortecks/LFM3-1.7B-Heretic-Abliterated-GGUF", files: [f("LFM3-1.7B-Heretic-Abliterated-Q4_K_M.gguf", 1099627040, "Q4_K_M"), f("LFM3-1.7B-Heretic-Abliterated-Q3_K_M.gguf", 914898720, "Q3_K_M"), f("LFM3-1.7B-Heretic-Abliterated-Q8_0.gguf", 1846237728, "Q8_0")], licence: "LFM Open License (other)", params: "1.7B", tags: ["uncensored"], by: "Vortecks", about: "LFM3 abliterated with Heretic." },
  { id: "lfm3-1.7b-coder", name: "LFM3 1.7B Coder (Qwen4-Max distill)", repo: "AJ-Gonzalez/coder-lfm3-1.7b-qwen4-max", files: [f("Q4_K_M.gguf", 1099627136, "Q4_K_M")], licence: "LFM Open License (other)", params: "1.7B", tags: ["coder"], by: "AJ-Gonzalez", about: "LFM3 fine-tuned on Qwen4-Max coding answers: app and game code on small devices." },
  { id: "minicpm5-2b", name: "MiniCPM5 2B", repo: "openbmb/MiniCPM5-2B-GGUF", files: [f("MiniCPM5-2B-Q4_K_M.gguf", 1561318368, "Q4_K_M"), f("MiniCPM5-2B-Q8_0.gguf", 2679710688, "Q8_0")], licence: "apache-2.0", params: "2B", tags: ["official"], about: "OpenBMB's MiniCPM5 2B, the official GGUF build." },
  { id: "minicpm5-2b-heretic", name: "MiniCPM5 2B Heretic Abliterated", repo: "Abiray/MiniCPM5-2B-heretic-abliterated-GGUF", files: [f("MiniCPM5-2B-heretic-abliterated-Q4_K_M.gguf", 1561320352, "Q4_K_M"), f("MiniCPM5-2B-heretic-abliterated-Q3_K_M.gguf", 1291422624, "Q3_K_M")], licence: "apache-2.0", params: "2B", tags: ["uncensored"], by: "Abiray", about: "MiniCPM5 2B abliterated with Heretic." },
  { id: "nanbeige4.3-3b", name: "Nanbeige4.3 3B", repo: "Nanbeige/Nanbeige4.3-3B-GGUF", files: [f("Nanbeige4.3-3B-Q4_K_M.gguf", 2793675360, "Q4_K_M"), f("Nanbeige4.3-3B-Q8_0.gguf", 4434786912, "Q8_0")], licence: "apache-2.0", params: "3B", tags: ["official", "reasoning"], about: "Nanbeige4.3 3B reasoning model, the official GGUF build." },
  { id: "nanbeige4.3-3b-uncensored", name: "Nanbeige4.3 3B Uncensored", repo: "barozp/Nanbeige4.3-3B-Uncensored-GGUF", files: [f("Nanbeige4.3-3B-Uncensored-Q4_K_M.gguf", 2574807808, "Q4_K_M"), f("Nanbeige4.3-3B-Uncensored-Q8_0.gguf", 4434786848, "Q8_0")], licence: "apache-2.0", params: "3B", tags: ["uncensored", "reasoning"], by: "barozp", about: "Norm-preserving abliteration of Nanbeige4.3 3B, imatrix quants." },
  // ---- 8–9B: need WebGPU and a GPU with ~7 GB free (a Mac with 16 GB+); too big for phones
  { id: "ornith-1.5-9b", name: "Ornith 1.5 9B", repo: "ornith-ai/Ornith-1.5-9B-GGUF", files: [f("Ornith-1.5-9B-Q4_K_M.gguf", 5.78e9, "Q4_K_M"), f("Ornith-1.5-9B-Q8_0.gguf", 9.79e9, "Q8_0")], licence: "mit", params: "9B", tags: ["official", "reasoning"], about: "Ornith-1.5 9B (self-improved model built on Qwen), the official GGUF build." },
  { id: "ornith-1.5-9b-uncensored", name: "Ornith 1.5 9B Uncensored", repo: "mradermacher/Ornith-1.5-9B-uncensored-GGUF", files: [f("Ornith-1.5-9B-uncensored.Q4_K_M.gguf", 5.63e9, "Q4_K_M"), f("Ornith-1.5-9B-uncensored.Q3_K_M.gguf", 4.62e9, "Q3_K_M"), f("Ornith-1.5-9B-uncensored.Q8_0.gguf", 9.53e9, "Q8_0")], licence: "apache-2.0", params: "9B", tags: ["uncensored"], by: "junafinity (quants: mradermacher)", about: "The most-downloaded uncensored Ornith 1.5 9B." },
  { id: "ornith-1.5-9b-crack", name: "Ornith 1.5 9B CRACK (uncensored)", repo: "dealignai/Ornith-1.5-9B-UNCENSORED-GGUF", files: [f("Ornith-1.5-9B-CRACK-Q4_K_M.gguf", 5.63e9, "Q4_K_M"), f("Ornith-1.5-9B-CRACK-Q8_0.gguf", 9.53e9, "Q8_0")], licence: "mit", params: "9B", tags: ["uncensored"], by: "dealignai", about: "CRACK-abliterated Ornith 1.5 9B." },
  { id: "qwen3.5-9b-uncensored-aggressive", name: "Qwen3.5 9B Uncensored (HauhauCS Aggressive)", repo: "HauhauCS/Qwen3.5-9B-Uncensored-HauhauCS-Aggressive", files: [f("Qwen3.5-9B-Uncensored-HauhauCS-Aggressive-Q4_K_M.gguf", 5.63e9, "Q4_K_M"), f("Qwen3.5-9B-Uncensored-HauhauCS-Aggressive-Q8_0.gguf", 9.53e9, "Q8_0")], licence: "apache-2.0", params: "9B", tags: ["uncensored"], by: "HauhauCS", about: "Qwen3.5 9B with refusals removed (card: 0/465 refusals)." },
  { id: "deepseek-v4-pro-qwen3.5-9b-heretic", name: "DeepSeek-V4-Pro distill Qwen3.5 9B Uncensored", repo: "mradermacher/DeepSeek-V4-Pro-Qwen3.5-9B-UNCENSORED-heretic-GGUF", files: [f("DeepSeek-V4-Pro-Qwen3.5-9B-UNCENSORED-heretic.Q4_K_M.gguf", 5.78e9, "Q4_K_M"), f("DeepSeek-V4-Pro-Qwen3.5-9B-UNCENSORED-heretic.Q8_0.gguf", 9.79e9, "Q8_0")], licence: "apache-2.0", params: "9B", tags: ["uncensored", "reasoning"], by: "xtools-at (quants: mradermacher)", about: "Qwen3.5 9B distilled from DeepSeek-V4-Pro, Heretic-uncensored." },
  { id: "qwopus3.5-9b-coder", name: "Qwopus3.5 9B Coder (MTP)", repo: "Jackrong/Qwopus3.5-9B-Coder-MTP-GGUF", files: [f("Qwopus3.5-9B-Coder-MTP-Q4_K_M.gguf", 5.78e9, "Q4_K_M"), f("Qwopus3.5-9B-Coder-MTP-Q8_0.gguf", 9.79e9, "Q8_0")], licence: "apache-2.0", params: "9B", tags: ["coder"], by: "Jackrong", about: "Qwen3.5 9B coding fine-tune with multi-token-prediction layers." },
  { id: "godot-gemma-4-e4b", name: "Godot Gemma 4 E4B (game dev)", repo: "bekoozkan/godot-gemma-4-e4b-it-GGUF", files: [f("gemma-4-e4b-it.Q4_K_M.gguf", 5.34e9, "Q4_K_M"), f("gemma-4-e4b-it.Q3_K_M.gguf", 4.85e9, "Q3_K_M")], licence: "apache-2.0", params: "E4B (~8B total)", tags: ["gamedev", "coder"], by: "bekoozkan", about: "Gemma 4 E4B fine-tuned for the Godot engine and GDScript." },
  // ---- big: run them natively (OmniForge Mac app + Ollama / llama.cpp); listed so the commands are one click away
  { id: "minicpm5-15b-a2.5b", name: "MiniCPM5 15B-A2.5B (MoE)", repo: "openbmb/MiniCPM5-15B-A2.5B-GGUF", files: [f("MiniCPM5-15B-A2.5B-Q4_K_M.gguf", 9.12e9, "Q4_K_M")], licence: "apache-2.0", params: "15B total / 2.5B active", tags: ["official"], about: "OpenBMB's MiniCPM5 mixture-of-experts (the 15B model is A2.5B, not A3B)." },
  { id: "inkling-2-mini", name: "Inkling 2 Mini", repo: "unsloth/Inkling-2-Mini-GGUF", files: [f("Inkling-2-Mini-UD-Q4_K_M.gguf", 16.61e9, "UD-Q4_K_M")], licence: "apache-2.0", params: "Inkling 2 Mini", tags: ["official"], by: "Thinking Machines (quants: unsloth)", about: "Thinking Machines' Inkling 2 Mini." },
  { id: "inkling-2-mini-3d-coder", name: "Inkling 2 Mini 3D Coder (Three.js)", repo: "ccore/Inkling-2-Mini-3D-Coder", files: [f("gguf/Inkling-2-Mini-3D-Coder-Q4_K_M.gguf", 17.48e9, "Q4_K_M")], licence: "apache-2.0", params: "Inkling 2 Mini", tags: ["3d", "gamedev", "coder"], by: "ccore", about: "Early-preview fine-tune that writes Three.js scenes with fewer tokens." },
  { id: "inkling-2-mini-uncensored", name: "Inkling 2 Mini Uncensored", repo: "AtomicChat/Inkling-2-Mini-Uncensored-GGUF", files: [f("Inkling-2-Mini-Uncensored-Q8_0.gguf", 27.82e9, "Q8_0")], licence: "apache-2.0", params: "Inkling 2 Mini", tags: ["uncensored"], by: "AtomicChat", about: "Refusal-removed Inkling 2 Mini." },
  { id: "qwen4-35b-a3b", name: "Qwen4 35B-A3B (MoE)", repo: "unsloth/Qwen4-35B-A3B-GGUF", files: [f("UD-Q4_K_M/Qwen4-35B-A3B-UD-Q4_K_M-00001-of-00002.gguf", 23.7e9, "UD-Q4_K_M")], licence: "apache-2.0", params: "35B total / 3B active", tags: ["official", "coder"], by: "Qwen (quants: unsloth)", about: "Qwen4 35B-A3B; the browser list shows the first part's size, the full model is larger." },
  { id: "qwen4-35b-a3b-uncensored", name: "Qwen4 35B-A3B Uncensored", repo: "AtomicChat/Qwen4-35B-A3B-Uncensored-GGUF", files: [f("Qwen4-35B-A3B-Uncensored-AD-Q4_K_M-00001-of-00002.gguf", 38.58e9, "Q4_K_M", ["Qwen4-35B-A3B-Uncensored-AD-Q4_K_M-00001-of-00002.gguf", "Qwen4-35B-A3B-Uncensored-AD-Q4_K_M-00002-of-00002.gguf"])], licence: "apache-2.0", params: "35B total / 3B active", tags: ["uncensored"], by: "AtomicChat", about: "Refusal-removed Qwen4 35B-A3B (two parts: 24.5 GB + 14.08 GB)." },
];

/* ------------------------------------------------------------------ where can it run ------------------------------------------------------------------ */

export interface GGUFEnv {
  /** WebGPU adapter available *and* usable by the runtime (on Safari that needs the compat build, which the web app ships). */
  webgpu: boolean;
  /** iPhone / iPad / Android phone. */
  phone: boolean;
  /** `crossOriginIsolated`: enables threads and RPC workers. OmniForge's web app is not isolated. */
  isolated?: boolean;
}

export type GGUFTier = "runs" | "may-run" | "webgpu" | "native";
export interface GGUFFit { tier: GGUFTier; reason: string }

const GB = 1e9;
/** One wasm instance has 4 GB. Without WebGPU the whole file is mapped into it, plus the KV cache and compute buffers. */
export const CPU_ONLY_MAX_BYTES = 3.2 * GB;
/**
 * Phones: Safari / Chrome on a phone kill a tab well before the device's RAM is used. These limits are estimates, not measurements:
 * the web app records what really happened on the device (loaded / failed) next to each model and shows that instead once it is known.
 */
export const PHONE_OK_BYTES = 2.0 * GB;
export const PHONE_MAYBE_BYTES = 3.2 * GB;
/** Above this, even a desktop browser with WebGPU is the wrong place; use the Mac app with Ollama / llama.cpp. */
export const BROWSER_MAX_BYTES = 12 * GB;

export function ggufFit(bytes: number, env: GGUFEnv): GGUFFit {
  const size = `${(bytes / GB).toFixed(1)} GB`;
  if (env.phone) {
    if (bytes <= PHONE_OK_BYTES) return { tier: "runs", reason: `${size}: small enough for a phone (estimate).` };
    if (bytes <= PHONE_MAYBE_BYTES) return { tier: "may-run", reason: `${size}: may run on phones with 8–12 GB (iPhone Air / 17 Pro); the system can close the tab when memory runs out.` };
    return { tier: "native", reason: `${size}: too large for a phone browser. Pick a smaller model or quant, or run it on a Mac.` };
  }
  if (bytes <= CPU_ONLY_MAX_BYTES) return { tier: "runs", reason: `${size}: runs in this browser${env.webgpu ? " on the GPU" : " on the CPU (slower without WebGPU)"}.` };
  if (bytes <= BROWSER_MAX_BYTES) {
    if (env.webgpu) return { tier: "webgpu", reason: `${size}: needs WebGPU and about ${((bytes + 1.5 * GB) / GB).toFixed(0)} GB of free GPU memory (a Mac with 16 GB+ unified memory).` };
    return { tier: "native", reason: `${size}: without WebGPU this browser can only hold ${CPU_ONLY_MAX_BYTES / GB} GB (one 4 GB wasm memory). Use a browser with WebGPU or the Mac app.` };
  }
  return { tier: "native", reason: `${size}: too large for a browser. Run it with the Mac app + Ollama or llama.cpp.` };
}

/** The file of an entry to suggest for this device: the recommended one if it runs, else the largest alternative that does. */
export function pickGGUFFile(e: GGUFCatalogEntry, env: GGUFEnv): GGUFFile {
  const rank: Record<GGUFTier, number> = { runs: 3, "may-run": 2, webgpu: 1, native: 0 };
  const r = (x: GGUFFile) => rank[ggufFit(x.bytes, env).tier];
  const best = Math.max(...e.files.map(r));
  if (r(e.files[0]!) === best) return e.files[0]!;
  return e.files.filter((x) => r(x) === best).sort((a, b) => b.bytes - a.bytes)[0]!;
}

/** Quant tag from a GGUF filename (Q4_K_M, IQ4_XS, UD-Q4_K_M, Q8_0, BF16 …). */
export function ggufQuant(file: string): string {
  const base = file.split("/").pop()!.replace(/-\d{5}-of-\d{5}\.gguf$/i, ".gguf");
  const m = base.match(/(?:^|[-_.])((?:UD-)?(?:I?Q\d(?:_[A-Z0-9]+)*|[BF]F?16|F32|MXFP4(?:_MOE)?|TQ\d_\d))(?=[-_.]|\.gguf$)/i);
  return m ? m[1]!.toUpperCase() : "";
}

/** `ollama run hf.co/<repo>:<quant>` — Ollama pulls GGUF repos from Hugging Face directly. */
export function ollamaCommand(repo: string, quant?: string): string { return `ollama run hf.co/${repo}${quant ? `:${quant}` : ""}`; }
export function llamaCppCommand(repo: string, quant?: string): string { return `llama-server -hf ${repo}${quant ? `:${quant}` : ""}`; }

/** Download URL of a file (any revision, path segments encoded). */
export function hfResolveUrl(repo: string, file: string, revision = "main"): string {
  return `https://huggingface.co/${repo}/resolve/${encodeURIComponent(revision)}/${file.split("/").map(encodeURIComponent).join("/")}`;
}

/* ------------------------------------------------------------------ GGUF header ------------------------------------------------------------------ */

export interface GGUFHeader { version: number; tensors: number; kv: number; meta: Record<string, string | number | boolean> }

const GGUF_TYPES_FIXED: Record<number, number> = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8 };

/**
 * Validate the start of a file as GGUF (magic "GGUF", version 1–3) and read the leading scalar/string metadata — general.name,
 * general.architecture, …, stopping at the first value it cannot read from the bytes given (e.g. the large tokenizer arrays).
 * Throws a message a user can act on when the bytes are not GGUF.
 */
export function readGGUFHeader(bytes: Uint8Array): GGUFHeader {
  if (bytes.length < 24) throw new Error("This file is too small to be a GGUF model.");
  const magic = String.fromCharCode(bytes[0]!, bytes[1]!, bytes[2]!, bytes[3]!);
  if (magic !== "GGUF") {
    const hint = magic.startsWith("PK") ? " It looks like a zip archive; unzip it first." : bytes[0] === 0x7b ? " It looks like JSON (a config file, not the weights)." : "";
    throw new Error(`Not a GGUF file (it starts with ${JSON.stringify(magic)}, a GGUF model starts with "GGUF").${hint}`);
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = dv.getUint32(4, true);
  if (version < 1 || version > 3) throw new Error(`Unsupported GGUF version ${version} (llama.cpp reads versions 1–3).`);
  const big = (o: number) => Number(dv.getBigUint64(o, true));
  const tensors = big(8);
  const kv = big(16);
  if (tensors > 1e6 || kv > 1e6) throw new Error("This GGUF header is corrupt (impossible tensor or key count).");
  const meta: GGUFHeader["meta"] = {};
  const dec = new TextDecoder();
  let o = 24;
  const str = (): string => { const n = big(o); o += 8; if (n > 1 << 20 || o + n > bytes.length) throw new RangeError(); const s = dec.decode(bytes.subarray(o, o + n)); o += n; return s; };
  try {
    for (let i = 0; i < kv; i++) {
      const key = str();
      const t = dv.getUint32(o, true); o += 4;
      if (t === 8) { meta[key] = str(); continue; }
      if (t === 9) { // array: skip fixed-size element arrays, stop on string arrays (tokenizer vocab) – everything useful comes before them
        const et = dv.getUint32(o, true); const n = big(o + 4); o += 12;
        const w = GGUF_TYPES_FIXED[et]; if (!w) break;
        o += w * n; if (o > bytes.length) break; continue;
      }
      const w = GGUF_TYPES_FIXED[t]; if (!w || o + w > bytes.length) break;
      meta[key] = t === 7 ? bytes[o] !== 0 : t === 0 ? dv.getUint8(o) : t === 1 ? dv.getInt8(o) : t === 2 ? dv.getUint16(o, true) : t === 3 ? dv.getInt16(o, true) : t === 4 ? dv.getUint32(o, true) : t === 5 ? dv.getInt32(o, true) : t === 6 ? dv.getFloat32(o, true) : t === 12 ? dv.getFloat64(o, true) : Number(t === 10 ? dv.getBigUint64(o, true) : dv.getBigInt64(o, true));
      o += w;
    }
  } catch { /* ran past the bytes given: keep what was read */ }
  return { version, tensors, kv, meta };
}

/** A split model's part number from its name, e.g. "x-00002-of-00003.gguf" → {index: 2, total: 3}. */
export function ggufSplitPart(file: string): { index: number; total: number } | null {
  const m = file.match(/-(\d{5})-of-(\d{5})\.gguf$/i);
  return m ? { index: Number(m[1]), total: Number(m[2]) } : null;
}

/* ------------------------------------------------------------------ Hugging Face API ------------------------------------------------------------------ */

/** "owner/name" as Hugging Face allows it: each part starts with a letter or digit, so "." / ".." can never reach a URL path. */
export function isHFRepoId(id: unknown): id is string { return typeof id === "string" && id.length <= 200 && /^[A-Za-z0-9][\w.-]*\/[A-Za-z0-9][\w.-]*$/.test(id); }

export interface HFModelHit { id: string; downloads: number; likes: number; updated?: string; gated: boolean }

/** `GET https://huggingface.co/api/models?search=<q>&filter=gguf&sort=downloads&limit=30` */
export function hfSearchUrl(q: string, limit = 30): string {
  return `https://huggingface.co/api/models?search=${encodeURIComponent(q.trim())}&filter=gguf&sort=downloads&direction=-1&limit=${limit}`;
}
export function parseHFSearch(json: unknown): HFModelHit[] {
  if (!Array.isArray(json)) return [];
  return json.filter((m): m is Record<string, any> => !!m && isHFRepoId(m.id)).map((m) => ({
    id: m.id, downloads: Number(m.downloads) || 0, likes: Number(m.likes) || 0, updated: typeof m.lastModified === "string" ? m.lastModified : typeof m.createdAt === "string" ? m.createdAt : undefined, gated: !!m.gated && m.gated !== "false",
  }));
}

/** `GET https://huggingface.co/api/models/<repo>?blobs=true` */
export function hfRepoUrl(repo: string): string { if (!isHFRepoId(repo)) throw new Error(`“${repo}” is not a Hugging Face repo id (owner/name).`); return `https://huggingface.co/api/models/${repo.split("/").map(encodeURIComponent).join("/")}?blobs=true`; }

export interface HFRepoFiles { repo: string; licence?: string; gated: boolean; files: GGUFFile[]; projectors: GGUFFile[] }

/** GGUF files of a repo, split parts merged into one entry (bytes summed), multimodal projectors kept apart. Sorted small → large. */
export function parseHFRepoFiles(json: unknown): HFRepoFiles {
  const d = (json ?? {}) as Record<string, any>;
  const sib: { rfilename: string; size?: number; lfs?: { size?: number } }[] = Array.isArray(d.siblings) ? d.siblings.filter((s: any) => typeof s?.rfilename === "string") : [];
  const ggufs = sib.filter((s) => /\.gguf$/i.test(s.rfilename)).map((s) => ({ file: s.rfilename, bytes: Number(s.size ?? s.lfs?.size) || 0 }));
  const groups = new Map<string, { file: string; bytes: number }[]>();
  const files: GGUFFile[] = []; const projectors: GGUFFile[] = [];
  for (const g of ggufs) {
    if (/mmproj/i.test(g.file)) { projectors.push({ file: g.file, bytes: g.bytes, quant: ggufQuant(g.file) }); continue; }
    const p = ggufSplitPart(g.file);
    if (!p) { files.push({ file: g.file, bytes: g.bytes, quant: ggufQuant(g.file) }); continue; }
    const key = g.file.replace(/-\d{5}-of-\d{5}\.gguf$/i, "");
    groups.set(key, [...(groups.get(key) ?? []), g]);
  }
  for (const parts of groups.values()) {
    parts.sort((a, b) => a.file.localeCompare(b.file));
    const total = ggufSplitPart(parts[0]!.file)!.total;
    if (parts.length !== total) continue; // incomplete upload: not loadable
    files.push({ file: parts[0]!.file, bytes: parts.reduce((a, x) => a + x.bytes, 0), quant: ggufQuant(parts[0]!.file), parts: parts.map((x) => x.file) });
  }
  files.sort((a, b) => a.bytes - b.bytes);
  const cd = (d.cardData ?? {}) as Record<string, unknown>;
  return { repo: typeof d.id === "string" ? d.id : "", licence: typeof cd.license === "string" ? cd.license : undefined, gated: !!d.gated && d.gated !== "false", files, projectors };
}

/* ------------------------------------------------------------------ engine + provider ------------------------------------------------------------------ */

export interface GGUFInstalled {
  /** Storage key. */
  key: string;
  name: string;
  bytes: number;
  source: "upload" | "huggingface" | "url";
  /** Repo + file when it came from Hugging Face. */
  repo?: string;
  file?: string;
}
export interface GGUFSupport { ok: boolean; reason?: string; webgpu: boolean; phone: boolean; compat: boolean; isolated: boolean }
export interface GGUFProgress { loaded: number; total: number; text: string }
export interface GGUFChatParams { messages: { role: "system" | "user" | "assistant"; content: string }[]; temperature?: number; max_tokens?: number }
export interface GGUFChunk { text?: string; finish?: "stop" | "length" | "other"; usage?: { input: number; output: number } }

export interface GGUFEngineLike {
  support(): Promise<GGUFSupport>;
  installed(): Promise<GGUFInstalled[]>;
  load(key: string, onProgress?: (p: GGUFProgress) => void): Promise<void>;
  loaded(): Promise<string | null>;
  stream(params: GGUFChatParams, signal?: AbortSignal): AsyncIterable<GGUFChunk>;
}

export type GGUFEngineFactory = () => GGUFEngineLike | null;
let factory: GGUFEngineFactory | null = null;
export function setGGUFEngineFactory(fn: GGUFEngineFactory | null) { factory = fn; }
export function ggufEngine(): GGUFEngineLike | null { return factory?.() ?? null; }

const textOf = (c: ChatRequest["messages"][number]["content"]) => (typeof c === "string" ? c : c.filter((p) => p.type === "text").map((p) => (p as { text: string }).text).join("\n"));

export function toGGUFParams(req: ChatRequest): GGUFChatParams {
  if (req.messages.some((m) => typeof m.content !== "string" && m.content.some((p) => p.type === "image"))) throw new ProviderError("In-browser GGUF models take text only here; remove the image or pick another model.", 400, "gguf");
  const messages: GGUFChatParams["messages"] = [];
  let system = req.system ?? "";
  if (req.json) system += `${system ? "\n\n" : ""}Reply with one JSON value only, no prose.${typeof req.json === "object" ? ` It must match this JSON schema: ${JSON.stringify(req.json)}` : ""}`;
  if (system) messages.push({ role: "system", content: system });
  for (const m of req.messages) {
    if (m.role === "tool") messages.push({ role: "user", content: `[tool result${m.name ? ` from ${m.name}` : ""}]\n${textOf(m.content)}` });
    else messages.push({ role: m.role, content: textOf(m.content) });
  }
  const p: GGUFChatParams = { messages };
  if (req.temperature !== undefined) p.temperature = req.temperature;
  if (req.maxTokens) p.max_tokens = req.maxTokens;
  return p;
}

const abortError = () => { const e = new Error("The operation was aborted."); e.name = "AbortError"; return e; };

export class GGUFProvider implements Provider {
  readonly kind = "gguf" as const;
  constructor(readonly cfg: ProviderConfig, private engine: GGUFEngineLike | null = ggufEngine()) {}
  get id() { return this.cfg.id; }
  get label() { return this.cfg.label; }
  get local() { return true; }

  private async ready(): Promise<GGUFEngineLike> {
    if (!this.engine) throw new ProviderError("In-browser GGUF models run only in the OmniForge web app (llama.cpp in WebAssembly).", undefined, this.id);
    const s = await this.engine.support();
    if (!s.ok) throw new ProviderError(`This browser cannot run GGUF models: ${s.reason ?? "WebAssembly SIMD is missing"}.`, undefined, this.id);
    return this.engine;
  }

  async listModels(): Promise<ModelInfo[]> {
    const e = await this.ready();
    const loaded = await e.loaded();
    return (await e.installed()).map((m) => finalize({ id: m.key, name: m.name, provider: this.id, local: true, quantization: ggufQuant(m.file ?? m.name) || undefined, memoryGB: Math.round((m.bytes / GB) * 10) / 10, family: "gguf", loaded: loaded === m.key }));
  }

  async *chat(req: ChatRequest): AsyncGenerator<ChatEvent> {
    const e = await this.ready();
    const params = toGGUFParams(req);
    if (!(await e.installed()).some((m) => m.key === req.model)) throw new ProviderError(`“${req.model}” is not on this device. Upload or download it on the Local Models page first (GGUF models are never downloaded automatically).`, 409, this.id);
    if (req.signal?.aborted) throw abortError();
    if ((await e.loaded()) !== req.model) await e.load(req.model);
    if (req.signal?.aborted) throw abortError();
    let finish: "stop" | "length" | "other" = "other";
    let usage: { input: number; output: number } | null = null;
    try {
      for await (const c of e.stream(params, req.signal)) {
        if (req.signal?.aborted) break;
        if (c.text) yield { type: "text", text: c.text };
        if (c.finish) finish = c.finish;
        if (c.usage) usage = c.usage;
      }
    } catch (err) {
      if (req.signal?.aborted) throw abortError();
      throw err instanceof ProviderError ? err : new ProviderError(`GGUF: ${(err as Error).message}`, undefined, this.id);
    }
    if (req.signal?.aborted) throw abortError();
    if (usage) yield { type: "usage", ...usage };
    yield { type: "done", finish };
  }

  async health(): Promise<ProviderStatus> {
    const t = Date.now();
    try {
      const e = await this.ready();
      const n = (await e.installed()).length;
      const s = await e.support();
      return { ok: true, latencyMs: Date.now() - t, models: n, version: s.webgpu ? "llama.cpp · WebGPU" : "llama.cpp · CPU", detail: n ? undefined : "No GGUF model on this device yet" };
    } catch (err) {
      return { ok: false, latencyMs: Date.now() - t, error: (err as Error).message };
    }
  }
}
