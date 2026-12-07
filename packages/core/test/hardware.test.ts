import { describe, expect, it } from "vitest";
import { browserBudget, browserModelAdvice, installedModelAdvice, largestNativeClass, nativeBudget, nativeSizeAdvice, parseDesktopHardware, verdict, type DesktopHardware } from "../src/hardware/modelfit";
import { compareMatrices, gflops, matmulCPU, matmulFlops, seededMatrix } from "../src/hardware/matmul";

const GiB = 1024 ** 3;
const mac = (gb: number): DesktopHardware => ({ os: "macOS 15", arch: "arm64", cpu: { model: "Apple M3", cores: 8, threads: 8 }, memoryBytes: gb * GiB, gpus: [{ name: "Apple M3", vendor: "Apple", metal: true }], disks: [], appleSilicon: true });
const pc = (ramGB: number, vramGB?: number): DesktopHardware => ({ os: "Linux", arch: "x64", cpu: { model: "x", cores: 8, threads: 16 }, memoryBytes: ramGB * GiB, gpus: vramGB ? [{ name: "GPU", vendor: "NVIDIA", vramBytes: vramGB * GiB }] : [], disks: [], appleSilicon: false });

describe("model fit", () => {
  it("Apple Silicon: unified memory, ~2/3 usable below 64 GB, 3/4 above", () => {
    expect(nativeBudget(mac(16))).toMatchObject({ kind: "unified", bytes: Math.round(16 * GiB * 0.67) });
    expect(nativeBudget(mac(128)).bytes).toBe(Math.round(128 * GiB * 0.75));
  });
  it("discrete GPU uses VRAM; no GPU falls back to 70% of RAM (CPU)", () => {
    expect(nativeBudget(pc(64, 24))).toMatchObject({ kind: "vram", bytes: 24 * GiB });
    expect(nativeBudget(pc(32))).toMatchObject({ kind: "ram", bytes: Math.round(32 * GiB * 0.7) });
    expect(nativeBudget(pc(32, 1)).kind).toBe("ram"); // a 1 GB GPU is not a usable model budget
    expect(nativeBudget(null).kind).toBe("unknown"); expect(nativeBudget(null).bytes).toBeUndefined();
  });
  it("verdict thresholds: ≤85% fits, ≤100% tight, above too large; unknown without data", () => {
    const b = { bytes: 100, kind: "vram" as const, note: "" };
    expect(verdict(85, b)).toBe("fits"); expect(verdict(86, b)).toBe("tight"); expect(verdict(100, b)).toBe("tight"); expect(verdict(101, b)).toBe("too-large");
    expect(verdict(undefined, b)).toBe("unknown"); expect(verdict(5, { kind: "unknown", note: "" })).toBe("unknown");
    expect(verdict(200, { ...b, lowerBound: true })).toBe("unknown"); // a lower bound can't prove it doesn't fit
  });
  it("size classes: a 16 GB Mac comfortably runs 14B but not 32B; a 24 GB GPU reaches 32B", () => {
    const m16 = nativeSizeAdvice(nativeBudget(mac(16)));
    expect(m16.find((r) => r.label.startsWith("8B"))!.verdict).toBe("fits");
    expect(m16.find((r) => r.label.startsWith("32B"))!.verdict).toBe("too-large");
    expect(largestNativeClass(nativeBudget(mac(16)))).toBe(14);
    expect(largestNativeClass(nativeBudget(pc(64, 24)))).toBe(32);
    expect(largestNativeClass(nativeBudget(mac(8)))).toBe(3);
    expect(largestNativeClass({ kind: "unknown", note: "" })).toBeNull();
  });
  it("installed Ollama models are judged by file size", () => {
    const rows = installedModelAdvice([{ name: "small", sizeBytes: 2e9 }, { name: "huge", sizeBytes: 40e9 }, { name: "nosize", sizeBytes: 0 }], nativeBudget(mac(16)));
    expect(rows.map((r) => r.verdict)).toEqual(["fits", "too-large", "unknown"]);
    expect(rows[1]!.reason).toMatch(/more than/);
  });
  it("browser budget: desktop report wins; deviceMemory is a capped lower bound; no WebGPU → unknown", () => {
    expect(browserBudget(mac(32), { webgpu: true }).kind).toBe("unified");
    expect(browserBudget(pc(16), { webgpu: true })).toMatchObject({ kind: "ram", bytes: 8 * GiB });
    expect(browserBudget(null, { webgpu: true, deviceMemoryGB: 8 })).toMatchObject({ bytes: 4 * GiB, lowerBound: true });
    expect(browserBudget(null, { webgpu: true, deviceMemoryGB: 4 }).lowerBound).toBe(false);
    expect(browserBudget(mac(32), { webgpu: false }).kind).toBe("unknown");
  });
  it("browser catalogue: f16 builds are unsupported without shader-f16; VRAM drives the verdict", () => {
    const rows = browserModelAdvice([{ id: "a-q4f16_1", vramMB: 1000, requiredFeatures: ["shader-f16"] }, { id: "b-q4f32_1", vramMB: 1000 }, { id: "c", vramMB: 9000 }], { bytes: 4 * GiB, kind: "ram", note: "" }, { f16: false });
    expect(rows.map((r) => r.verdict)).toEqual(["unsupported", "fits", "too-large"]);
    expect(browserModelAdvice([{ id: "a", vramMB: 1000, requiredFeatures: ["shader-f16"] }], { bytes: 4 * GiB, kind: "ram", note: "" }, { f16: true })[0]!.verdict).toBe("fits");
  });
  it("parses the bridge hardware contract defensively", () => {
    const ok = parseDesktopHardware({ os: "macOS", arch: "arm64", cpu: { model: "M2", cores: 8 }, memoryBytes: 17179869184, gpus: [{ name: "M2", vendor: "Apple", metal: "Metal 3" }, null], disks: [{ mount: "/", totalBytes: 5e11, freeBytes: 1e11 }], appleSilicon: true, ollama: { running: true, models: [{ name: "x:7b", sizeBytes: 4e9 }, { bad: 1 }] } });
    expect(ok.ok).toBe(true);
    if (ok.ok) { expect(ok.value.cpu.threads).toBe(8); expect(ok.value.gpus).toHaveLength(1); expect(ok.value.ollama!.models).toHaveLength(1); expect(ok.value.battery).toBeNull(); }
    expect(parseDesktopHardware({ os: "x" })).toEqual({ ok: false, error: expect.stringMatching(/memoryBytes/) });
    expect(parseDesktopHardware("nope").ok).toBe(false);
  });
});

describe("matmul reference", () => {
  it("multiplies a known 2×2 and 3×3", () => {
    expect(Array.from(matmulCPU(new Float32Array([1, 2, 3, 4]), new Float32Array([5, 6, 7, 8]), 2))).toEqual([19, 22, 43, 50]);
    const I = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]); const M = new Float32Array([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(Array.from(matmulCPU(M, I, 3))).toEqual(Array.from(M));
    expect(() => matmulCPU(M, I, 2)).toThrow();
  });
  it("seeded matrices are deterministic and in [-1, 1)", () => {
    const a = seededMatrix(16, 7), b = seededMatrix(16, 7), c = seededMatrix(16, 8);
    expect(Array.from(a)).toEqual(Array.from(b)); expect(Array.from(a)).not.toEqual(Array.from(c));
    expect(Math.min(...a)).toBeGreaterThanOrEqual(-1); expect(Math.max(...a)).toBeLessThan(1);
  });
  it("comparison accepts f32 rounding noise and catches a wrong element, NaN and a size mismatch", () => {
    const n = 64; const ref = matmulCPU(seededMatrix(n, 1), seededMatrix(n, 2), n);
    const noisy = ref.map((v) => v * (1 + 1e-6));
    expect(compareMatrices(ref, noisy, n).ok).toBe(true);
    const bad = ref.slice(); bad[100] = bad[100]! + 0.5;
    const r = compareMatrices(ref, bad, n); expect(r.ok).toBe(false); expect(r.mismatches).toBe(1); expect(r.first!.index).toBe(100);
    const nan = ref.slice(); nan[3] = NaN; expect(compareMatrices(ref, nan, n).ok).toBe(false);
    expect(compareMatrices(ref, new Float32Array(10), n).ok).toBe(false);
    expect(compareMatrices(ref, new Float32Array(n * n), n).ok).toBe(false); // all zeros (e.g. a shader that never wrote) fails
  });
  it("FLOP arithmetic", () => {
    expect(matmulFlops(512)).toBe(2 * 512 ** 3);
    expect(gflops(matmulFlops(1000, 2), 1000)).toBeCloseTo(4, 6);
    expect(() => gflops(1, 0)).toThrow();
  });
});
