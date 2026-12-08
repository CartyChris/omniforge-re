/// <reference lib="webworker" />
/**
 * Hosts WebLLM (@mlc-ai/web-llm, Apache-2.0) off the main thread. Weights come from huggingface.co and the compiled model library
 * from raw.githubusercontent.com (both https, allowed by connect-src); WebAssembly compiles under 'wasm-unsafe-eval' — no eval needed.
 * Everything is stored in the browser's Cache API by WebLLM itself.
 */
import { MLCEngine, prebuiltAppConfig, hasModelInCache, deleteModelAllInfoInCache } from "@mlc-ai/web-llm";

type Req = { id: number; op: "catalogue" | "cached" | "load" | "loaded" | "chat" | "interrupt" | "unload" | "delete"; args?: any };
const post = (m: unknown) => (self as unknown as Worker).postMessage(m);
let engine: MLCEngine | null = null;
let current: string | null = null;

async function getEngine() { engine ??= new MLCEngine({ appConfig: prebuiltAppConfig }); return engine; }

self.onmessage = async (ev: MessageEvent<Req>) => {
  const { id, op, args } = ev.data;
  try {
    switch (op) {
      case "catalogue": return post({ id, ok: true, value: prebuiltAppConfig.model_list });
      case "cached": {
        const out: Record<string, boolean> = {};
        for (const m of args.ids as string[]) { try { out[m] = await hasModelInCache(m, prebuiltAppConfig); } catch { out[m] = false; } }
        return post({ id, ok: true, value: out });
      }
      case "loaded": return post({ id, ok: true, value: current });
      case "load": {
        const e = await getEngine();
        e.setInitProgressCallback((r) => post({ id, progress: { progress: r.progress, text: r.text, timeElapsed: r.timeElapsed } }));
        await e.reload(args.model);
        current = args.model;
        return post({ id, ok: true, value: null });
      }
      case "chat": {
        const e = await getEngine();
        const stream = (await e.chat.completions.create({ ...args.params, stream: true as const, stream_options: { include_usage: true } })) as unknown as AsyncIterable<unknown>;
        for await (const chunk of stream) post({ id, chunk });
        return post({ id, ok: true, value: null });
      }
      case "interrupt": engine?.interruptGenerate(); return post({ id, ok: true, value: null });
      case "unload": if (engine) await engine.unload(); current = null; return post({ id, ok: true, value: null });
      case "delete": {
        if (current === args.model && engine) { await engine.unload(); current = null; }
        await deleteModelAllInfoInCache(args.model, prebuiltAppConfig);
        return post({ id, ok: true, value: null });
      }
    }
  } catch (e) {
    post({ id, ok: false, error: (e as Error)?.message ?? String(e) });
  }
};
