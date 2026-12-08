/**
 * In-browser models on the user's GPU (WebLLM / MLC, Apache-2.0) as an ordinary Provider.
 *
 * The provider never imports WebLLM itself: core is isomorphic and the runtime is ~7 MB. The web app registers an engine (a thin client
 * to a Web Worker that hosts `@mlc-ai/web-llm`) with `setWebLLMEngineFactory`. Without one (the desktop engine, Node, tests) the
 * provider reports that honestly instead of pretending. Only models already downloaded into the browser cache are listed, so routing
 * never starts a multi-GB download behind the user's back; downloads are an explicit action on the Local Models page.
 */
import { finalize } from "../models.js";
import { ProviderError, type ChatEvent, type ChatRequest, type ModelInfo, type Provider, type ProviderConfig, type ProviderStatus } from "../types.js";

/** One entry of WebLLM's prebuilt catalogue (`prebuiltAppConfig.model_list`), reduced to what the UI and router need. */
export interface WebLLMCatalogEntry {
  id: string;
  /** Hugging Face repository URL of the weights. */
  model: string;
  /** URL of the compiled WebGPU model library (.wasm). */
  modelLib?: string;
  vramMB?: number;
  lowResource?: boolean;
  /** WebGPU features the model needs (e.g. "shader-f16"). */
  requiredFeatures?: string[];
  /** Largest single GPU buffer the model allocates, when the catalogue says. */
  bufferBytes?: number;
  contextWindow?: number;
  type: "LLM" | "embedding" | "VLM";
}

export interface WebLLMSupport {
  webgpu: boolean;
  /** Why WebGPU is unusable, in words a user can act on. */
  reason?: string;
  adapter?: string;
  f16?: boolean;
  maxBufferSize?: number;
  maxStorageBufferBindingSize?: number;
}

export interface WebLLMProgress {
  /** 0‥1 as reported by WebLLM. */
  progress: number;
  text: string;
  timeElapsed?: number;
}

/** OpenAI-style streaming chunk, exactly as WebLLM's `chat.completions.create({ stream: true })` yields it. */
export interface WebLLMChunk {
  choices?: { delta?: { content?: string | null; role?: string }; finish_reason?: string | null }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number } | null;
}

export interface WebLLMChatParams {
  messages: { role: "system" | "user" | "assistant"; content: string }[];
  temperature?: number;
  max_tokens?: number;
  response_format?: { type: "json_object"; schema?: string };
}

/** What the provider needs from a WebLLM engine. The web app implements it over a Worker; tests implement it with a fake. */
export interface WebLLMEngineLike {
  support(): Promise<WebLLMSupport>;
  catalogue(): Promise<WebLLMCatalogEntry[]>;
  /** Which of these model ids are fully present in the browser cache. */
  cached(ids: string[]): Promise<Record<string, boolean>>;
  /** Load a model onto the GPU (downloads into the cache first if missing). */
  load(id: string, onProgress?: (p: WebLLMProgress) => void): Promise<void>;
  /** The model currently on the GPU, if any. */
  loaded(): Promise<string | null>;
  stream(params: WebLLMChatParams): AsyncIterable<WebLLMChunk>;
  /** Stop the current generation (WebLLM `interruptGenerate`). */
  interrupt(): Promise<void>;
}

export type WebLLMEngineFactory = () => WebLLMEngineLike | null;
let factory: WebLLMEngineFactory | null = null;
/** The web app calls this once at startup. Passing null removes it. */
export function setWebLLMEngineFactory(f: WebLLMEngineFactory | null) { factory = f; }
export function webLLMEngine(): WebLLMEngineLike | null { return factory?.() ?? null; }

/** Map WebLLM's `prebuiltAppConfig.model_list` records to catalogue entries. Pure so it can be tested without the runtime. */
export function toWebLLMCatalogue(modelList: unknown): WebLLMCatalogEntry[] {
  if (!Array.isArray(modelList)) return [];
  const out: WebLLMCatalogEntry[] = [];
  for (const r of modelList as Record<string, any>[]) {
    if (!r || typeof r.model_id !== "string" || typeof r.model !== "string") continue;
    const t = r.model_type === 1 || r.model_type === "embedding" ? "embedding" : r.model_type === 2 || r.model_type === "VLM" ? "VLM" : "LLM";
    out.push({
      id: r.model_id, model: r.model, modelLib: typeof r.model_lib === "string" ? r.model_lib : undefined,
      vramMB: typeof r.vram_required_MB === "number" ? r.vram_required_MB : undefined, lowResource: r.low_resource_required === true,
      requiredFeatures: Array.isArray(r.required_features) ? r.required_features.filter((x: unknown) => typeof x === "string") : undefined,
      bufferBytes: typeof r.buffer_size_required_bytes === "number" ? r.buffer_size_required_bytes : undefined,
      contextWindow: typeof r.overrides?.context_window_size === "number" && r.overrides.context_window_size > 0 ? r.overrides.context_window_size : undefined,
      type: t,
    });
  }
  return out;
}

/** Total weight bytes from a model's `ndarray-cache.json` (what a download will fetch, excluding the small model library). */
export function weightBytesFromNdarrayCache(j: unknown): number | undefined {
  const o = j as { metadata?: { ParamBytes?: number }; records?: { nbytes?: number }[] } | null;
  if (!o || typeof o !== "object") return undefined;
  const sum = Array.isArray(o.records) ? o.records.reduce((a, r) => a + (typeof r?.nbytes === "number" ? r.nbytes : 0), 0) : 0;
  if (sum > 0) return sum;
  return typeof o.metadata?.ParamBytes === "number" && o.metadata.ParamBytes > 0 ? o.metadata.ParamBytes : undefined;
}

/** Why a catalogue model cannot run on this adapter (missing feature or buffer limit), or undefined when nothing rules it out. */
export function webLLMIncompatibility(e: Pick<WebLLMCatalogEntry, "requiredFeatures" | "bufferBytes">, s: WebLLMSupport): string | undefined {
  if (!s.webgpu) return s.reason ?? "WebGPU is not available";
  if (e.requiredFeatures?.includes("shader-f16") && s.f16 === false) return "needs the WebGPU shader-f16 feature, which this GPU/browser does not offer (pick a q4f32 / q0f32 build)";
  const limit = Math.min(s.maxBufferSize ?? Infinity, s.maxStorageBufferBindingSize ?? Infinity);
  if (e.bufferBytes && Number.isFinite(limit) && e.bufferBytes > limit) return `needs a ${Math.round(e.bufferBytes / 1048576)} MB GPU buffer; this adapter allows ${Math.round(limit / 1048576)} MB`;
  return undefined;
}

const textOf = (c: ChatRequest["messages"][number]["content"]) => (typeof c === "string" ? c : c.filter((p) => p.type === "text").map((p) => (p as { text: string }).text).join("\n"));

/** ChatRequest → WebLLM params. Tool results are folded into user turns because prebuilt chat models have no tool role. */
export function toWebLLMParams(req: ChatRequest): WebLLMChatParams {
  if (req.messages.some((m) => typeof m.content !== "string" && m.content.some((p) => p.type === "image"))) throw new ProviderError("In-browser (WebLLM) models in OmniForge take text only; remove the image or pick another model.", 400, "webllm");
  const messages: WebLLMChatParams["messages"] = [];
  if (req.system) messages.push({ role: "system", content: req.system });
  for (const m of req.messages) {
    if (m.role === "tool") messages.push({ role: "user", content: `[tool result${m.name ? ` from ${m.name}` : ""}]\n${textOf(m.content)}` });
    else messages.push({ role: m.role, content: textOf(m.content) });
  }
  const p: WebLLMChatParams = { messages };
  if (req.temperature !== undefined) p.temperature = req.temperature;
  if (req.maxTokens) p.max_tokens = req.maxTokens;
  if (req.json) p.response_format = typeof req.json === "object" ? { type: "json_object", schema: JSON.stringify(req.json) } : { type: "json_object" };
  return p;
}

const abortError = () => { const e = new Error("The operation was aborted."); e.name = "AbortError"; return e; };

export class WebLLMProvider implements Provider {
  readonly kind = "webllm" as const;
  constructor(readonly cfg: ProviderConfig, private engine: WebLLMEngineLike | null = webLLMEngine()) {}
  get id() { return this.cfg.id; }
  get label() { return this.cfg.label; }
  get local() { return true; }

  private async ready(): Promise<WebLLMEngineLike> {
    if (!this.engine) throw new ProviderError("In-browser models run only in the OmniForge web app (they need the browser's WebGPU).", undefined, this.id);
    const s = await this.engine.support();
    if (!s.webgpu) throw new ProviderError(`WebGPU is not available, so in-browser models cannot run here: ${s.reason ?? "no GPU adapter"}.`, undefined, this.id);
    return this.engine;
  }

  async listModels(): Promise<ModelInfo[]> {
    const e = await this.ready();
    const cat = (await e.catalogue()).filter((m) => m.type === "LLM");
    const have = await e.cached(cat.map((m) => m.id));
    const loaded = await e.loaded();
    return cat.filter((m) => have[m.id]).map((m) => finalize({
      id: m.id, name: m.id.replace(/-MLC(-\w+)?$/, ""), provider: this.id, local: true, contextWindow: m.contextWindow,
      quantization: m.id.match(/q\d+f\d+(?:_\d)?/)?.[0], memoryGB: m.vramMB ? Math.round((m.vramMB / 1024) * 10) / 10 : undefined,
      family: "webllm", loaded: loaded === m.id,
    }));
  }

  async *chat(req: ChatRequest): AsyncGenerator<ChatEvent> {
    const e = await this.ready();
    const params = toWebLLMParams(req);
    const cat = await e.catalogue();
    if (!cat.some((m) => m.id === req.model)) throw new ProviderError(`“${req.model}” is not in WebLLM's prebuilt catalogue.`, 404, this.id);
    if (!(await e.cached([req.model]))[req.model]) throw new ProviderError(`“${req.model}” is not downloaded yet. Download it on the Local Models page first (in-browser models are never downloaded automatically).`, 409, this.id);
    if (req.signal?.aborted) throw abortError();
    if ((await e.loaded()) !== req.model) await e.load(req.model);
    if (req.signal?.aborted) throw abortError();
    let aborted = false;
    const onAbort = () => { aborted = true; void e.interrupt(); };
    req.signal?.addEventListener("abort", onAbort, { once: true });
    let finish: "stop" | "length" | "other" = "other";
    let usage: { input: number; output: number } | null = null;
    try {
      for await (const c of e.stream(params)) {
        if (aborted) break;
        const ch = c.choices?.[0];
        if (ch?.delta?.content) yield { type: "text", text: ch.delta.content };
        if (ch?.finish_reason) finish = ch.finish_reason === "length" ? "length" : ch.finish_reason === "stop" ? "stop" : "other";
        if (c.usage) usage = { input: c.usage.prompt_tokens ?? 0, output: c.usage.completion_tokens ?? 0 };
      }
    } catch (err) {
      if (aborted) throw abortError();
      throw err instanceof ProviderError ? err : new ProviderError(`WebLLM: ${(err as Error).message}`, undefined, this.id);
    } finally {
      req.signal?.removeEventListener("abort", onAbort);
    }
    if (aborted) throw abortError();
    if (usage) yield { type: "usage", ...usage };
    yield { type: "done", finish };
  }

  async health(): Promise<ProviderStatus> {
    const t = Date.now();
    try {
      const e = await this.ready();
      const s = await e.support();
      const cat = (await e.catalogue()).filter((m) => m.type === "LLM");
      const have = await e.cached(cat.map((m) => m.id));
      const n = Object.values(have).filter(Boolean).length;
      return { ok: true, latencyMs: Date.now() - t, models: n, version: s.adapter, detail: n ? undefined : "No in-browser model downloaded yet" };
    } catch (err) {
      return { ok: false, latencyMs: Date.now() - t, error: (err as Error).message };
    }
  }
}
