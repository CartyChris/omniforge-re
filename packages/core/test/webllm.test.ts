import { afterEach, describe, expect, it } from "vitest";
import { WebLLMProvider, setWebLLMEngineFactory, toWebLLMCatalogue, toWebLLMParams, webLLMIncompatibility, weightBytesFromNdarrayCache, type WebLLMChatParams, type WebLLMChunk, type WebLLMEngineLike, type WebLLMSupport } from "../src/ai/providers/webllm";
import { configFromPreset, createProvider } from "../src/ai/registry";
import { collect, ProviderError } from "../src/ai/types";

/** A fake engine with WebLLM's real chunk shapes; records what the provider asked for. */
function fakeEngine(o: { support?: WebLLMSupport; cached?: string[]; chunks?: WebLLMChunk[]; failAfter?: number; slow?: boolean } = {}) {
  const calls: { load: string[]; params: WebLLMChatParams[]; interrupts: number } = { load: [], params: [], interrupts: 0 };
  let loaded: string | null = null; let interrupted = false;
  const engine: WebLLMEngineLike = {
    support: async () => o.support ?? { webgpu: true, adapter: "fake-gpu", f16: true },
    catalogue: async () => toWebLLMCatalogue([
      { model: "https://huggingface.co/mlc-ai/Tiny-q4f32_1-MLC", model_id: "Tiny-q4f32_1-MLC", model_lib: "https://x/tiny.wasm", vram_required_MB: 900, low_resource_required: true, overrides: { context_window_size: 4096 } },
      { model: "https://huggingface.co/mlc-ai/Big-7B-q4f16_1-MLC", model_id: "Big-7B-q4f16_1-MLC", model_lib: "https://x/big.wasm", vram_required_MB: 5000, required_features: ["shader-f16"] },
      { model: "https://huggingface.co/mlc-ai/embed", model_id: "embed-MLC", model_lib: "x", model_type: 1 },
    ]),
    cached: async (ids) => Object.fromEntries(ids.map((id) => [id, (o.cached ?? ["Tiny-q4f32_1-MLC"]).includes(id)])),
    load: async (id) => { calls.load.push(id); loaded = id; },
    loaded: async () => loaded,
    async *stream(p) {
      calls.params.push(p); interrupted = false;
      let i = 0;
      for (const c of o.chunks ?? [{ choices: [{ delta: { role: "assistant", content: "Hel" } }] }, { choices: [{ delta: { content: "lo" } }] }, { choices: [{ delta: {}, finish_reason: "stop" }] }, { choices: [], usage: { prompt_tokens: 7, completion_tokens: 2 } }]) {
        if (o.failAfter !== undefined && i === o.failAfter) throw new Error("GPU device was lost");
        if (o.slow) await new Promise((r) => setTimeout(r, 20));
        if (interrupted) return; // WebLLM ends the stream after interruptGenerate()
        yield c; i++;
      }
    },
    interrupt: async () => { calls.interrupts++; interrupted = true; },
  };
  return { engine, calls };
}
const cfg = configFromPreset("webllm", { id: "webllm-test" });

afterEach(() => setWebLLMEngineFactory(null));

describe("WebLLM provider adapter", () => {
  it("is registered as its own kind and preset; without a browser engine it refuses honestly", async () => {
    expect(cfg.kind).toBe("webllm"); expect(cfg.local).toBe(true);
    const p = createProvider(cfg);
    expect(p.kind).toBe("webllm");
    const h = await p.health(); expect(h.ok).toBe(false); expect(h.error).toMatch(/only in the OmniForge web app/);
    await expect(p.listModels()).rejects.toThrow(/WebGPU/);
  });

  it("uses the engine the web app registers", async () => {
    const { engine } = fakeEngine(); setWebLLMEngineFactory(() => engine);
    expect((await createProvider(cfg).health())).toMatchObject({ ok: true, models: 1, version: "fake-gpu" });
  });

  it("refuses clearly when WebGPU is unavailable", async () => {
    const { engine, calls } = fakeEngine({ support: { webgpu: false, reason: "navigator.gpu is missing (this browser has no WebGPU)" } });
    const p = new WebLLMProvider(cfg, engine);
    await expect(p.listModels()).rejects.toThrow(/WebGPU is not available.*navigator\.gpu is missing/);
    await expect(collect(p.chat({ model: "Tiny-q4f32_1-MLC", messages: [{ role: "user", content: "hi" }] }))).rejects.toBeInstanceOf(ProviderError);
    expect(calls.load).toEqual([]);
    expect((await p.health()).ok).toBe(false);
  });

  it("lists only downloaded chat models (never embeddings), with VRAM as memory", async () => {
    const p = new WebLLMProvider(cfg, fakeEngine().engine);
    const models = await p.listModels();
    expect(models.map((m) => m.id)).toEqual(["Tiny-q4f32_1-MLC"]);
    expect(models[0]).toMatchObject({ local: true, provider: "webllm-test", memoryGB: 0.9, contextWindow: 4096, quantization: "q4f32_1", loaded: false });
  });

  it("streams tokens through the Provider interface, loading the model first, with usage and finish", async () => {
    const { engine, calls } = fakeEngine();
    const p = new WebLLMProvider(cfg, engine);
    const events: string[] = [];
    for await (const e of p.chat({ model: "Tiny-q4f32_1-MLC", system: "Be brief.", messages: [{ role: "user", content: "Say hello" }], temperature: 0.2, maxTokens: 16 })) events.push(e.type === "text" ? `text:${e.text}` : e.type === "usage" ? `usage:${e.input}/${e.output}` : e.type === "done" ? `done:${e.finish}` : e.type);
    expect(events).toEqual(["text:Hel", "text:lo", "usage:7/2", "done:stop"]);
    expect(calls.load).toEqual(["Tiny-q4f32_1-MLC"]);
    expect(calls.params[0]).toEqual({ messages: [{ role: "system", content: "Be brief." }, { role: "user", content: "Say hello" }], temperature: 0.2, max_tokens: 16 });
    // a second call reuses the loaded model
    await collect(p.chat({ model: "Tiny-q4f32_1-MLC", messages: [{ role: "user", content: "again" }] }));
    expect(calls.load).toHaveLength(1);
  });

  it("refuses a model that is not downloaded (never downloads behind the user's back) and one not in the catalogue", async () => {
    const { engine, calls } = fakeEngine();
    const p = new WebLLMProvider(cfg, engine);
    await expect(collect(p.chat({ model: "Big-7B-q4f16_1-MLC", messages: [{ role: "user", content: "x" }] }))).rejects.toThrow(/not downloaded yet/);
    await expect(collect(p.chat({ model: "nope", messages: [{ role: "user", content: "x" }] }))).rejects.toThrow(/not in WebLLM's prebuilt catalogue/);
    expect(calls.load).toEqual([]);
  });

  it("abort interrupts generation and surfaces an AbortError", async () => {
    const { engine, calls } = fakeEngine({ slow: true, chunks: Array.from({ length: 50 }, (_, i) => ({ choices: [{ delta: { content: `t${i} ` } }] })) });
    const p = new WebLLMProvider(cfg, engine);
    const ctrl = new AbortController();
    let got = "";
    const run = (async () => { for await (const e of p.chat({ model: "Tiny-q4f32_1-MLC", messages: [{ role: "user", content: "long" }], signal: ctrl.signal })) { if (e.type === "text") { got += e.text; if (got.length > 6) ctrl.abort(); } } })();
    await expect(run).rejects.toMatchObject({ name: "AbortError" });
    expect(calls.interrupts).toBe(1);
    expect(got.split(" ").filter(Boolean).length).toBeLessThan(50);
    // already-aborted signals never touch the GPU
    const c2 = new AbortController(); c2.abort();
    const fresh = fakeEngine();
    await expect(collect(new WebLLMProvider(cfg, fresh.engine).chat({ model: "Tiny-q4f32_1-MLC", messages: [{ role: "user", content: "x" }], signal: c2.signal }))).rejects.toMatchObject({ name: "AbortError" });
    expect(fresh.calls.load).toEqual([]);
  });

  it("engine errors mid-stream become ProviderErrors after the partial text", async () => {
    const p = new WebLLMProvider(cfg, fakeEngine({ failAfter: 1 }).engine);
    const seen: string[] = [];
    await expect((async () => { for await (const e of p.chat({ model: "Tiny-q4f32_1-MLC", messages: [{ role: "user", content: "x" }] })) if (e.type === "text") seen.push(e.text); })()).rejects.toThrow(/WebLLM: GPU device was lost/);
    expect(seen).toEqual(["Hel"]);
  });

  it("maps requests: tool results fold into user turns, JSON mode and schemas pass through, images are refused", () => {
    const p = toWebLLMParams({ model: "m", messages: [{ role: "user", content: [{ type: "text", text: "a" }, { type: "text", text: "b" }] }, { role: "tool", name: "grep", content: "found" }], json: { type: "object" } });
    expect(p.messages).toEqual([{ role: "user", content: "a\nb" }, { role: "user", content: "[tool result from grep]\nfound" }]);
    expect(p.response_format).toEqual({ type: "json_object", schema: '{"type":"object"}' });
    expect(toWebLLMParams({ model: "m", messages: [], json: true }).response_format).toEqual({ type: "json_object" });
    expect(() => toWebLLMParams({ model: "m", messages: [{ role: "user", content: [{ type: "image", mediaType: "image/png", data: "x" }] }] })).toThrow(/text only/);
  });

  it("catalogue, download size and adapter compatibility helpers", () => {
    const cat = toWebLLMCatalogue([{ model_id: "x", model: "https://h/x", vram_required_MB: 10, required_features: ["shader-f16"], buffer_size_required_bytes: 300 * 1048576 }, { bogus: true }, null]);
    expect(cat).toHaveLength(1); expect(cat[0]).toMatchObject({ id: "x", type: "LLM", vramMB: 10 });
    expect(toWebLLMCatalogue("nope")).toEqual([]);
    expect(weightBytesFromNdarrayCache({ metadata: { ParamBytes: 538060032 }, records: [{ nbytes: 100 }, { nbytes: 50 }] })).toBe(150);
    expect(weightBytesFromNdarrayCache({ metadata: { ParamBytes: 538060032 }, records: [] })).toBe(538060032);
    expect(weightBytesFromNdarrayCache(null)).toBeUndefined();
    expect(webLLMIncompatibility(cat[0]!, { webgpu: true, f16: false })).toMatch(/shader-f16/);
    expect(webLLMIncompatibility(cat[0]!, { webgpu: true, f16: true, maxBufferSize: 256 * 1048576 })).toMatch(/300 MB GPU buffer/);
    expect(webLLMIncompatibility(cat[0]!, { webgpu: true, f16: true, maxBufferSize: 1 << 30 })).toBeUndefined();
    expect(webLLMIncompatibility(cat[0]!, { webgpu: false, reason: "no adapter" })).toBe("no adapter");
  });
});
