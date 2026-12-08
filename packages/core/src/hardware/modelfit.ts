/**
 * "What can this machine run?" — pure model-fit advice from memory/VRAM, for native runtimes (Ollama & co.) and in-browser (WebGPU)
 * models. No model names are hard-coded: native advice is per parameter-count class, browser advice is per catalogue entry the caller
 * passes in (WebLLM's own catalogue), and installed models come from the machine report.
 */
import { estimateMemoryGB } from "../ai/models.js";

/** The desktop engine's `GET /bridge/system/hardware` contract. */
export interface DesktopHardware {
  os: string;
  arch: string;
  cpu: { model: string; cores: number; threads: number };
  memoryBytes: number;
  gpus: { name: string; vendor: string; vramBytes?: number; metal?: boolean | string }[];
  disks: { mount: string; totalBytes: number; freeBytes: number }[];
  battery?: Record<string, unknown> | null;
  appleSilicon: boolean;
  ollama?: { running: boolean; models: { name: string; sizeBytes: number }[] };
}

const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) && x >= 0 ? x : undefined);
const str = (x: unknown) => (typeof x === "string" ? x : "");

/** Validate a hardware report (it crosses a process boundary). Returns a reason instead of throwing. */
export function parseDesktopHardware(x: unknown): { ok: true; value: DesktopHardware } | { ok: false; error: string } {
  if (!x || typeof x !== "object") return { ok: false, error: "the hardware report is not an object" };
  const o = x as Record<string, any>;
  const memoryBytes = num(o.memoryBytes);
  if (memoryBytes === undefined) return { ok: false, error: "the hardware report has no memoryBytes" };
  const cpu = o.cpu && typeof o.cpu === "object" ? { model: str(o.cpu.model), cores: num(o.cpu.cores) ?? 0, threads: num(o.cpu.threads) ?? num(o.cpu.cores) ?? 0 } : { model: "", cores: 0, threads: 0 };
  const gpus = Array.isArray(o.gpus) ? o.gpus.filter((g: any) => g && typeof g === "object").map((g: any) => ({ name: str(g.name), vendor: str(g.vendor), vramBytes: num(g.vramBytes), metal: typeof g.metal === "boolean" || typeof g.metal === "string" ? g.metal : undefined })) : [];
  const disks = Array.isArray(o.disks) ? o.disks.filter((d: any) => d && typeof d === "object").map((d: any) => ({ mount: str(d.mount), totalBytes: num(d.totalBytes) ?? 0, freeBytes: num(d.freeBytes) ?? 0 })) : [];
  const ollama = o.ollama && typeof o.ollama === "object" ? { running: o.ollama.running === true, models: Array.isArray(o.ollama.models) ? o.ollama.models.filter((m: any) => m && typeof m.name === "string").map((m: any) => ({ name: m.name, sizeBytes: num(m.sizeBytes) ?? 0 })) : [] } : undefined;
  return { ok: true, value: { os: str(o.os), arch: str(o.arch), cpu, memoryBytes, gpus, disks, battery: o.battery && typeof o.battery === "object" ? o.battery : null, appleSilicon: o.appleSilicon === true, ollama } };
}

export type FitVerdict = "fits" | "tight" | "too-large" | "unsupported" | "unknown";

export interface MemoryBudget {
  /** Bytes a model may use, or undefined when nothing is known. */
  bytes?: number;
  kind: "unified" | "vram" | "ram" | "unknown";
  /** The value is a lower bound (e.g. navigator.deviceMemory caps at 8 GB). */
  lowerBound?: boolean;
  note: string;
}

const GiB = 1024 ** 3;
/** Share of unified memory macOS lets the GPU wire (Metal's recommended working set is ~2/3 on smaller Macs, ~3/4 on larger ones). */
export const appleGpuShare = (memoryBytes: number) => (memoryBytes >= 64 * GiB ? 0.75 : 0.67);

/** Memory a native runtime (Ollama, llama.cpp, MLX…) can give a model on this machine. */
export function nativeBudget(hw: DesktopHardware | null | undefined): MemoryBudget {
  if (!hw) return { kind: "unknown", note: "Connect the desktop app to read this machine's memory and GPUs." };
  if (hw.appleSilicon) return { bytes: Math.round(hw.memoryBytes * appleGpuShare(hw.memoryBytes)), kind: "unified", note: `Apple Silicon unified memory: about ${Math.round(appleGpuShare(hw.memoryBytes) * 100)}% of RAM is usable by the GPU (Metal).` };
  const vram = Math.max(0, ...hw.gpus.map((g) => g.vramBytes ?? 0));
  if (vram >= 2 * GiB) return { bytes: vram, kind: "vram", note: "Dedicated GPU memory. Larger models can spill to system RAM, but run much slower." };
  return { bytes: Math.round(hw.memoryBytes * 0.7), kind: "ram", note: "No dedicated GPU memory reported: models run on the CPU from system RAM (about 70% usable), which is slow." };
}

export interface BrowserGpuInfo { deviceMemoryGB?: number; webgpu: boolean }

/** Memory an in-browser WebGPU model can use. Browsers do not report VRAM, so this is an estimate, labelled as such. */
export function browserBudget(hw: DesktopHardware | null | undefined, b: BrowserGpuInfo): MemoryBudget {
  if (!b.webgpu) return { kind: "unknown", note: "WebGPU is unavailable, so no in-browser model can run." };
  if (hw) {
    const n = nativeBudget(hw);
    if (n.kind === "unified" || n.kind === "vram") return { ...n, note: `${n.note} Browsers add some overhead; treat this as an upper estimate.` };
    return { bytes: Math.round(hw.memoryBytes * 0.5), kind: "ram", note: "Integrated GPU sharing system RAM: about half is a realistic budget for the browser." };
  }
  if (b.deviceMemoryGB) return { bytes: Math.round(b.deviceMemoryGB * GiB * 0.5), kind: "ram", lowerBound: b.deviceMemoryGB >= 8, note: `From the browser's device-memory hint (${b.deviceMemoryGB} GB${b.deviceMemoryGB >= 8 ? ", which browsers cap at 8 — the machine may have more" : ""}); browsers do not report GPU memory.` };
  return { kind: "unknown", note: "This browser reports neither device memory nor GPU memory." };
}

/** fits ≤ 85% of the budget, tight ≤ 100%, otherwise too large. */
export function verdict(needBytes: number | undefined, budget: MemoryBudget): FitVerdict {
  if (!needBytes || !budget.bytes) return "unknown";
  if (needBytes <= budget.bytes * 0.85) return "fits";
  if (needBytes <= budget.bytes) return "tight";
  return budget.lowerBound ? "unknown" : "too-large";
}

export interface FitRow { label: string; needBytes?: number; verdict: FitVerdict; reason: string }

/** Parameter-count classes for native q4 models (billions). Classes, not product names. */
export const NATIVE_SIZE_CLASSES = [1, 3, 8, 14, 32, 70, 120] as const;

/** Advice per size class at 4-bit quantisation (Ollama's default), including KV cache for a 4k context. */
export function nativeSizeAdvice(budget: MemoryBudget, quant = "q4_K_M"): FitRow[] {
  return NATIVE_SIZE_CLASSES.map((b) => {
    const gb = estimateMemoryGB(b, quant)!;
    const need = Math.round(gb * 1e9);
    const v = verdict(need, budget);
    return { label: `${b}B parameters (${quant})`, needBytes: need, verdict: v, reason: reasonFor(v, need, budget) };
  });
}

/** The largest size class that fits comfortably, or null. */
export function largestNativeClass(budget: MemoryBudget): number | null {
  const rows = nativeSizeAdvice(budget);
  let best: number | null = null;
  rows.forEach((r, i) => { if (r.verdict === "fits") best = NATIVE_SIZE_CLASSES[i]!; });
  return best;
}

/** Advice for models already installed in Ollama (file size + ~15% runtime overhead + 0.5 GB). */
export function installedModelAdvice(models: { name: string; sizeBytes: number }[], budget: MemoryBudget): FitRow[] {
  return models.map((m) => {
    const need = m.sizeBytes ? Math.round((estimateMemoryGB(undefined, undefined, m.sizeBytes) ?? 0) * 1e9) : undefined;
    const v = verdict(need, budget);
    return { label: m.name, needBytes: need, verdict: v, reason: reasonFor(v, need, budget) };
  });
}

/** Advice for in-browser catalogue entries: VRAM from the catalogue, plus WebGPU feature checks. */
export function browserModelAdvice(entries: { id: string; vramMB?: number; requiredFeatures?: string[] }[], budget: MemoryBudget, gpu: { f16?: boolean }): FitRow[] {
  return entries.map((e) => {
    if (e.requiredFeatures?.includes("shader-f16") && gpu.f16 === false) return { label: e.id, needBytes: e.vramMB ? e.vramMB * 1048576 : undefined, verdict: "unsupported" as const, reason: "Needs WebGPU shader-f16, which this GPU/browser lacks." };
    const need = e.vramMB ? Math.round(e.vramMB * 1048576) : undefined;
    const v = verdict(need, budget);
    return { label: e.id, needBytes: need, verdict: v, reason: reasonFor(v, need, budget) };
  });
}

const gb = (n: number) => `${(n / 1e9).toFixed(1)} GB`;
function reasonFor(v: FitVerdict, need: number | undefined, b: MemoryBudget): string {
  if (v === "unknown") return !need ? "Size not reported." : b.lowerBound ? `Needs ≈${gb(need)}; the browser only reveals a lower bound of memory.` : "Memory of this machine is unknown.";
  const have = b.bytes!;
  if (v === "fits") return `Needs ≈${gb(need!)} of ${gb(have)} available.`;
  if (v === "tight") return `Needs ≈${gb(need!)} of ${gb(have)} — close the other apps, expect slowdowns.`;
  return `Needs ≈${gb(need!)}, more than the ${gb(have)} available.`;
}
