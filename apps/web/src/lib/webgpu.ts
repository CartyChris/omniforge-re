/** WebGPU detection shared by the Hardware Lab and the in-browser model provider. */
import type { WebLLMSupport } from "@omniforge/core";

export interface GpuDetails extends WebLLMSupport {
  info?: { vendor?: string; architecture?: string; device?: string; description?: string };
  features?: string[];
  limits?: Record<string, number>;
  fallback?: boolean;
}

const LIMIT_KEYS = ["maxBufferSize", "maxStorageBufferBindingSize", "maxComputeWorkgroupStorageSize", "maxComputeInvocationsPerWorkgroup", "maxComputeWorkgroupSizeX", "maxComputeWorkgroupsPerDimension", "maxStorageBuffersPerShaderStage", "maxTextureDimension2D", "maxBindGroups"];

let cached: Promise<GpuDetails> | null = null;
/** Probe once per page load (requestAdapter is cheap, but its answer does not change). */
export function gpuSupport(refresh = false): Promise<GpuDetails> {
  if (!cached || refresh) cached = probe();
  return cached;
}

async function probe(): Promise<GpuDetails> {
  const gpu = (navigator as Navigator & { gpu?: any }).gpu;
  if (!window.isSecureContext) return { webgpu: false, reason: "WebGPU needs a secure (https) page" };
  if (!gpu) return { webgpu: false, reason: "this browser has no WebGPU (navigator.gpu is missing) — use a recent Chrome, Edge or Safari 26+" };
  let adapter: any;
  try { adapter = await gpu.requestAdapter({ powerPreference: "high-performance" }); } catch (e) { return { webgpu: false, reason: `requesting a GPU adapter failed: ${(e as Error).message}` }; }
  if (!adapter) return { webgpu: false, reason: "the browser exposes WebGPU but returned no GPU adapter (hardware acceleration off, GPU blocklisted, or no GPU)" };
  const info = adapter.info ?? {};
  const limits: Record<string, number> = {};
  for (const k of LIMIT_KEYS) if (typeof adapter.limits?.[k] === "number") limits[k] = adapter.limits[k];
  const features = [...(adapter.features ?? [])].map(String).sort();
  const name = [info.vendor, info.architecture, info.device || info.description].filter(Boolean).join(" ") || "GPU adapter";
  return { webgpu: true, adapter: name, f16: features.includes("shader-f16"), maxBufferSize: limits.maxBufferSize, maxStorageBufferBindingSize: limits.maxStorageBufferBindingSize, info, features, limits, fallback: adapter.isFallbackAdapter === true || info.isFallbackAdapter === true };
}
