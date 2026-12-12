import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  BROWSER_MAX_BYTES, CPU_ONLY_MAX_BYTES, GGUF_CATALOGUE, GGUFProvider, PHONE_MAYBE_BYTES, PHONE_OK_BYTES, ggufFit, ggufQuant, ggufSplitPart, hfRepoUrl, hfResolveUrl, hfSearchUrl,
  ollamaCommand, parseHFRepoFiles, parseHFSearch, pickGGUFFile, readGGUFHeader, toGGUFParams, type GGUFChatParams, type GGUFChunk, type GGUFEngineLike, type GGUFInstalled,
} from "../src/ai/providers/gguf";
import { configFromPreset, createProvider } from "../src/ai/registry";
import { collect, ProviderError } from "../src/ai/types";

/** A real llama-architecture GGUF written by llama.cpp's gguf-py (see apps/web/e2e/fixtures/make-tiny-gguf.py). */
const TINY = new Uint8Array(readFileSync(fileURLToPath(new URL("../../../apps/web/e2e/fixtures/tiny-llama.gguf", import.meta.url))));
const GB = 1e9;

describe("readGGUFHeader", () => {
  it("reads the real file's header and leading metadata", () => {
    const h = readGGUFHeader(TINY);
    expect(h).toMatchObject({ version: 3, tensors: 21, kv: 20 });
    expect(h.meta).toMatchObject({ "general.architecture": "llama", "general.name": "OmniForge tiny test llama", "llama.block_count": 2, "llama.embedding_length": 64, "llama.context_length": 512 });
  });
  it("keeps what it could read from a truncated prefix (uploads only read the first MB)", () => {
    const h = readGGUFHeader(TINY.subarray(0, 120));
    expect(h.version).toBe(3);
    expect(h.meta["general.architecture"]).toBe("llama");
    expect(h.meta["llama.block_count"]).toBeUndefined();
  });
  it("rejects files that are not GGUF, with a useful hint", () => {
    const zip = new Uint8Array(64); zip.set([0x50, 0x4b, 3, 4]);
    expect(() => readGGUFHeader(zip)).toThrow(/Not a GGUF file.*zip archive/);
    expect(() => readGGUFHeader(new TextEncoder().encode(`{"architectures":["LlamaForCausalLM"],"hidden_size":4096}`))).toThrow(/JSON/);
    expect(() => readGGUFHeader(new Uint8Array(10))).toThrow(/too small/);
    const v9 = TINY.slice(0, 64); v9[4] = 9;
    expect(() => readGGUFHeader(v9)).toThrow(/Unsupported GGUF version 9/);
    const corrupt = TINY.slice(0, 64); corrupt[15] = 0x7f;
    expect(() => readGGUFHeader(corrupt)).toThrow(/corrupt/);
  });
});

describe("names and URLs", () => {
  it("extracts quant tags", () => {
    expect(ggufQuant("LFM3-1.7B-Q4_K_M.gguf")).toBe("Q4_K_M");
    expect(ggufQuant("Ornith-1.5-9B-uncensored.Q8_0.gguf")).toBe("Q8_0");
    expect(ggufQuant("Cyber-Ornith-1.5-9B-OBLITERATED.i1-IQ4_XS.gguf")).toBe("IQ4_XS");
    expect(ggufQuant("UD-Q4_K_M/Qwen4-35B-A3B-UD-Q4_K_M-00001-of-00002.gguf")).toBe("UD-Q4_K_M");
    expect(ggufQuant("Q4_K_M.gguf")).toBe("Q4_K_M");
    expect(ggufQuant("model-bf16.gguf")).toBe("BF16");
    expect(ggufQuant("tiny-llama.gguf")).toBe("");
  });
  it("recognises split parts", () => {
    expect(ggufSplitPart("a-00002-of-00003.gguf")).toEqual({ index: 2, total: 3 });
    expect(ggufSplitPart("a.gguf")).toBeNull();
  });
  it("builds Hugging Face URLs with each path segment encoded", () => {
    expect(hfResolveUrl("ccore/Inkling-2-Mini-3D-Coder", "gguf/Inkling 2.gguf")).toBe("https://huggingface.co/ccore/Inkling-2-Mini-3D-Coder/resolve/main/gguf/Inkling%202.gguf");
    expect(hfSearchUrl(" ornith 9b ")).toBe("https://huggingface.co/api/models?search=ornith%209b&filter=gguf&sort=downloads&direction=-1&limit=30");
    expect(hfRepoUrl("a/b")).toBe("https://huggingface.co/api/models/a/b?blobs=true");
    for (const bad of ["../x", "a/..", "a", "a/b/c", "a/ b", "https://huggingface.co/a/b"]) expect(() => hfRepoUrl(bad)).toThrow(/not a Hugging Face repo id/);
    expect(ollamaCommand("ornith-ai/Ornith-1.5-9B-GGUF", "Q4_K_M")).toBe("ollama run hf.co/ornith-ai/Ornith-1.5-9B-GGUF:Q4_K_M");
  });
});

describe("Hugging Face parsers", () => {
  it("parses search hits and drops malformed ids", () => {
    expect(parseHFSearch([{ id: "ornith-ai/Ornith-1.5-9B-GGUF", downloads: 4914842, likes: 2928, createdAt: "2026-08-19T00:00:00Z" }, { id: "../evil" }, { id: 3 }, null, { id: "g/x", gated: "auto" }])).toEqual([
      { id: "ornith-ai/Ornith-1.5-9B-GGUF", downloads: 4914842, likes: 2928, updated: "2026-08-19T00:00:00Z", gated: false },
      { id: "g/x", downloads: 0, likes: 0, updated: undefined, gated: true },
    ]);
    expect(parseHFSearch({ error: "rate limited" })).toEqual([]);
  });
  it("groups split parts, drops incomplete splits, keeps projectors apart, sorts by size", () => {
    const r = parseHFRepoFiles({ id: "x/y", cardData: { license: "apache-2.0" }, siblings: [
      { rfilename: "README.md", size: 10 },
      { rfilename: "m-Q8_0.gguf", size: 9e9 },
      { rfilename: "m-Q4_K_M.gguf", lfs: { size: 5e9 } },
      { rfilename: "mmproj-F16.gguf", size: 9e8 },
      { rfilename: "big/m-Q4_K_M-00002-of-00002.gguf", size: 14e9 },
      { rfilename: "big/m-Q4_K_M-00001-of-00002.gguf", size: 24e9 },
      { rfilename: "half/m-Q2_K-00001-of-00003.gguf", size: 1e9 },
    ] });
    expect(r.licence).toBe("apache-2.0");
    expect(r.projectors.map((p) => p.file)).toEqual(["mmproj-F16.gguf"]);
    expect(r.files).toEqual([
      { file: "m-Q4_K_M.gguf", bytes: 5e9, quant: "Q4_K_M" },
      { file: "m-Q8_0.gguf", bytes: 9e9, quant: "Q8_0" },
      { file: "big/m-Q4_K_M-00001-of-00002.gguf", bytes: 38e9, quant: "Q4_K_M", parts: ["big/m-Q4_K_M-00001-of-00002.gguf", "big/m-Q4_K_M-00002-of-00002.gguf"] },
    ]);
  });
});

describe("where a model can run", () => {
  const phone = { webgpu: true, phone: true };
  const laptopGpu = { webgpu: true, phone: false };
  const laptopCpu = { webgpu: false, phone: false };
  it("applies the phone limits", () => {
    expect(ggufFit(PHONE_OK_BYTES, phone).tier).toBe("runs");
    expect(ggufFit(PHONE_OK_BYTES + 1, phone).tier).toBe("may-run");
    expect(ggufFit(PHONE_MAYBE_BYTES + 1, phone).tier).toBe("native");
  });
  it("applies the desktop limits with and without WebGPU", () => {
    expect(ggufFit(CPU_ONLY_MAX_BYTES, laptopCpu)).toMatchObject({ tier: "runs", reason: expect.stringMatching(/CPU/) });
    expect(ggufFit(5.63 * GB, laptopCpu).tier).toBe("native");
    expect(ggufFit(5.63 * GB, laptopGpu)).toMatchObject({ tier: "webgpu", reason: expect.stringMatching(/about 7 GB of free GPU memory/) });
    expect(ggufFit(BROWSER_MAX_BYTES + 1, laptopGpu).tier).toBe("native");
  });
  it("puts the catalogue where it belongs: small ones on an iPhone, 9B on a WebGPU laptop, big ones native", () => {
    const tier = (id: string, env: typeof phone) => ggufFit(GGUF_CATALOGUE.find((e) => e.id === id)!.files[0]!.bytes, env).tier;
    for (const id of ["lfm3-1.7b", "lfm3-1.7b-uncensored", "lfm3-1.7b-heretic", "lfm3-1.7b-coder", "minicpm5-2b", "minicpm5-2b-heretic"]) expect(tier(id, phone)).toBe("runs");
    expect(tier("nanbeige4.3-3b-uncensored", phone)).toBe("may-run");
    for (const id of ["ornith-1.5-9b", "ornith-1.5-9b-uncensored", "qwen3.5-9b-uncensored-aggressive", "qwopus3.5-9b-coder"]) { expect(tier(id, phone)).toBe("native"); expect(tier(id, laptopGpu)).toBe("webgpu"); }
    for (const id of ["inkling-2-mini", "qwen4-35b-a3b-uncensored"]) expect(tier(id, laptopGpu)).toBe("native");
  });
  it("suggests a smaller quant only when it moves the model into a better tier", () => {
    const e = { ...GGUF_CATALOGUE[0]!, files: [{ file: "a-Q8_0.gguf", bytes: 2.5 * GB, quant: "Q8_0" }, { file: "a-Q3_K_M.gguf", bytes: 1.2 * GB, quant: "Q3_K_M" }, { file: "a-Q4_K_M.gguf", bytes: 1.8 * GB, quant: "Q4_K_M" }] };
    expect(pickGGUFFile(e, phone).quant).toBe("Q4_K_M"); // largest that "runs" on a phone
    expect(pickGGUFFile(e, laptopGpu).quant).toBe("Q8_0"); // the recommended file already runs
  });
});

describe("catalogue integrity", () => {
  it("has unique ids, valid repos, positive sizes and quant tags that match the file names", () => {
    expect(new Set(GGUF_CATALOGUE.map((e) => e.id)).size).toBe(GGUF_CATALOGUE.length);
    for (const e of GGUF_CATALOGUE) {
      expect(e.repo).toMatch(/^[\w.-]+\/[\w.-]+$/);
      expect(e.files.length).toBeGreaterThan(0);
      for (const x of e.files) { expect(x.bytes).toBeGreaterThan(1e8); expect(x.file).toMatch(/\.gguf$/); expect(ggufQuant(x.file)).toBe(x.quant); }
    }
  });
  it("includes every family that was asked for", () => {
    const names = GGUF_CATALOGUE.map((e) => e.name).join(" | ");
    for (const n of ["LFM3", "Nanbeige4.3 3B", "Inkling 2 Mini", "Qwen4 35B-A3B", "MiniCPM5 15B-A2.5B", "Ornith 1.5 9B"]) expect(names).toContain(n);
    expect(GGUF_CATALOGUE.filter((e) => e.tags.includes("uncensored")).length).toBeGreaterThanOrEqual(8);
  });
});

function fakeEngine(o: { installed?: GGUFInstalled[]; chunks?: GGUFChunk[]; ok?: boolean } = {}) {
  const calls: { load: string[]; params: GGUFChatParams[] } = { load: [], params: [] };
  let loaded: string | null = null;
  const engine: GGUFEngineLike = {
    support: async () => ({ ok: o.ok ?? true, reason: o.ok === false ? "WebAssembly SIMD is missing" : undefined, webgpu: false, phone: true, compat: true, isolated: false }),
    installed: async () => o.installed ?? [{ key: "upload-tiny", name: "tiny-llama.gguf", bytes: 241600, source: "upload" }, { key: "hf-lfm3", name: "LFM3 1.7B", bytes: 1.1 * GB, source: "huggingface", repo: "LiquidAI/LFM3-1.7B-GGUF", file: "LFM3-1.7B-Q4_K_M.gguf" }],
    load: async (k) => { calls.load.push(k); loaded = k; },
    loaded: async () => loaded,
    async *stream(p, signal) {
      calls.params.push(p);
      for (const c of o.chunks ?? [{ text: "Hel" }, { text: "lo" }, { finish: "stop", usage: { input: 5, output: 2 } }]) { if (signal?.aborted) return; await Promise.resolve(); yield c; }
    },
  };
  return { engine, calls };
}
const cfg = configFromPreset("gguf", { id: "gguf-test" });

describe("GGUFProvider", () => {
  it("is created by the registry from its preset", () => {
    expect(createProvider(cfg)).toBeInstanceOf(GGUFProvider);
    expect(cfg).toMatchObject({ kind: "gguf", local: true });
  });
  it("lists installed models with size and quant", async () => {
    const m = await new GGUFProvider(cfg, fakeEngine().engine).listModels();
    expect(m.map((x) => x.id)).toEqual(["upload-tiny", "hf-lfm3"]);
    expect(m[1]).toMatchObject({ local: true, memoryGB: 1.1, quantization: "Q4_K_M", loaded: false });
  });
  it("loads once, then streams text, usage and finish", async () => {
    const { engine, calls } = fakeEngine();
    const p = new GGUFProvider(cfg, engine);
    const ev = await collect(p.chat({ model: "upload-tiny", system: "be brief", messages: [{ role: "user", content: "hi" }] }));
    expect(ev).toMatchObject({ text: "Hello", finish: "stop", usage: { input: 5, output: 2 } });
    await collect(p.chat({ model: "upload-tiny", messages: [{ role: "user", content: "again" }] }));
    expect(calls.load).toEqual(["upload-tiny"]);
    expect(calls.params[0]!.messages[0]).toEqual({ role: "system", content: "be brief" });
  });
  it("refuses models that are not on the device and browsers that cannot run it", async () => {
    await expect(collect(new GGUFProvider(cfg, fakeEngine().engine).chat({ model: "nope", messages: [{ role: "user", content: "x" }] }))).rejects.toThrow(/not on this device/);
    await expect(new GGUFProvider(cfg, fakeEngine({ ok: false }).engine).listModels()).rejects.toThrow(/SIMD/);
    await expect(collect(new GGUFProvider(cfg, null).chat({ model: "x", messages: [{ role: "user", content: "x" }] }))).rejects.toBeInstanceOf(ProviderError);
  });
  it("aborts", async () => {
    const c = new AbortController(); c.abort();
    await expect(collect(new GGUFProvider(cfg, fakeEngine().engine).chat({ model: "upload-tiny", messages: [{ role: "user", content: "x" }], signal: c.signal }))).rejects.toMatchObject({ name: "AbortError" });
  });
  it("folds tool results into user turns, asks for JSON in the system prompt, and rejects images", () => {
    const p = toGGUFParams({ model: "m", json: { type: "object" }, messages: [{ role: "user", content: "q" }, { role: "tool", name: "grep", content: "3 hits" }], maxTokens: 64 });
    expect(p.messages[0]!.content).toMatch(/JSON value only.*"type":"object"/);
    expect(p.messages[2]).toEqual({ role: "user", content: "[tool result from grep]\n3 hits" });
    expect(p.max_tokens).toBe(64);
    expect(() => toGGUFParams({ model: "m", messages: [{ role: "user", content: [{ type: "image", data: "x", mimeType: "image/png" } as never] }] })).toThrow(/text only/);
  });
});
