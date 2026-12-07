/** WebGPU compute benchmark: tiled f32 matrix multiply in WGSL, timed, read back and verified against the CPU reference. */
import { compareMatrices, gflops, matmulFlops, seededMatrix, type MatrixComparison } from "@omniforge/core";

export const MATMUL_WGSL = /* wgsl */ `
struct Dims { n: u32 }
@group(0) @binding(0) var<storage, read> A: array<f32>;
@group(0) @binding(1) var<storage, read> B: array<f32>;
@group(0) @binding(2) var<storage, read_write> C: array<f32>;
@group(0) @binding(3) var<uniform> dims: Dims;
const T: u32 = 16u;
var<workgroup> As: array<array<f32, 16>, 16>;
var<workgroup> Bs: array<array<f32, 16>, 16>;
@compute @workgroup_size(16, 16)
fn main(@builtin(global_invocation_id) gid: vec3<u32>, @builtin(local_invocation_id) lid: vec3<u32>) {
  let n = dims.n;
  let row = gid.y;
  let col = gid.x;
  var acc = 0.0;
  let tiles = (n + T - 1u) / T;
  for (var t = 0u; t < tiles; t = t + 1u) {
    let ac = t * T + lid.x;
    let br = t * T + lid.y;
    var a = 0.0;
    if (row < n && ac < n) { a = A[row * n + ac]; }
    var b = 0.0;
    if (br < n && col < n) { b = B[br * n + col]; }
    As[lid.y][lid.x] = a;
    Bs[lid.y][lid.x] = b;
    workgroupBarrier();
    for (var k = 0u; k < T; k = k + 1u) { acc = acc + As[lid.y][k] * Bs[k][lid.x]; }
    workgroupBarrier();
  }
  if (row < n && col < n) { C[row * n + col] = acc; }
}`;

export interface GpuBenchResult { n: number; reps: number; ms: number; gflops: number; check: MatrixComparison; adapter: string }

/** Run `reps` timed multiplies (after one warm-up) and verify the output against `reference` (CPU A·B). */
export async function runGpuMatmul(n: number, reps: number, reference: Float32Array): Promise<GpuBenchResult> {
  const gpu = (navigator as any).gpu;
  if (!gpu) throw new Error("WebGPU is not available in this browser");
  const adapter = await gpu.requestAdapter({ powerPreference: "high-performance" });
  if (!adapter) throw new Error("No WebGPU adapter");
  const device = await adapter.requestDevice();
  let lost: string | null = null; void device.lost.then((i: any) => { lost = i?.message || "device lost"; });
  try {
    const bytes = n * n * 4;
    const U = (globalThis as any).GPUBufferUsage;
    const mk = (usage: number, data?: Float32Array) => { const b = device.createBuffer({ size: bytes, usage, mappedAtCreation: !!data }); if (data) { new Float32Array(b.getMappedRange()).set(data); b.unmap(); } return b; };
    const a = mk(U.STORAGE, seededMatrix(n, 1)), b = mk(U.STORAGE, seededMatrix(n, 2)), c = mk(U.STORAGE | U.COPY_SRC), read = device.createBuffer({ size: bytes, usage: U.COPY_DST | U.MAP_READ });
    const dims = device.createBuffer({ size: 16, usage: U.UNIFORM | U.COPY_DST }); device.queue.writeBuffer(dims, 0, new Uint32Array([n, 0, 0, 0]));
    device.pushErrorScope("validation");
    const module = device.createShaderModule({ code: MATMUL_WGSL });
    const pipeline = device.createComputePipeline({ layout: "auto", compute: { module, entryPoint: "main" } });
    const bind = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [a, b, c, dims].map((buffer, binding) => ({ binding, resource: { buffer } })) });
    const groups = Math.ceil(n / 16);
    const dispatch = (times: number) => { const enc = device.createCommandEncoder(); for (let i = 0; i < times; i++) { const p = enc.beginComputePass(); p.setPipeline(pipeline); p.setBindGroup(0, bind); p.dispatchWorkgroups(groups, groups); p.end(); } device.queue.submit([enc.finish()]); };
    dispatch(1); await device.queue.onSubmittedWorkDone(); // warm-up: pipeline compile + first touch
    const t0 = performance.now(); dispatch(reps); await device.queue.onSubmittedWorkDone(); const ms = performance.now() - t0;
    const verr = await device.popErrorScope(); if (verr) throw new Error(`WebGPU validation error: ${verr.message}`);
    if (lost) throw new Error(`The GPU device was lost: ${lost}`);
    const enc = device.createCommandEncoder(); enc.copyBufferToBuffer(c, 0, read, 0, bytes); device.queue.submit([enc.finish()]);
    await read.mapAsync((globalThis as any).GPUMapMode.READ);
    const out = new Float32Array(read.getMappedRange().slice(0)); read.unmap();
    const info = adapter.info ?? {};
    return { n, reps, ms, gflops: gflops(matmulFlops(n, reps), ms), check: compareMatrices(reference, out, n), adapter: [info.vendor, info.architecture].filter(Boolean).join(" ") || "GPU" };
  } finally { device.destroy(); }
}

/** CPU baseline in a worker (keeps the page responsive); also produces the reference the GPU is verified against. */
export function runCpuMatmul(n: number): Promise<{ ms: number; gflops: number; result: Float32Array }> {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL("./bench.worker.ts", import.meta.url), { type: "module", name: "cpu-bench" });
    w.onmessage = (e) => { w.terminate(); if (e.data.error) reject(new Error(e.data.error)); else resolve({ ms: e.data.ms, gflops: gflops(matmulFlops(n), e.data.ms), result: e.data.result }); };
    w.onerror = (e) => { w.terminate(); reject(new Error(e.message || "CPU benchmark worker failed")); };
    w.postMessage({ n });
  });
}
