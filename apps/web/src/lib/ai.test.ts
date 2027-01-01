import { beforeEach, expect, it, vi } from "vitest";
import { collect, ProviderError, type ChatEvent, type ModelInfo, type Provider } from "@omniforge/core";

const st: any = { settings: {}, models: [] };
vi.mock("./store", () => ({ useApp: { getState: () => st, setState: () => {} } }));
vi.mock("./gguf", () => ({ ggufClient: {} })); vi.mock("./webllm", () => ({ webllmClient: {} }));
const { meters, sessionCap } = await import("./ai"); const { UsageMeter } = await import("@omniforge/core");

const p = (local = false): Provider => ({ id: "x", kind: "openai-compat", label: "X", local, listModels: async () => [], health: async () => ({ ok: true, latencyMs: 0 }), async *chat(): AsyncGenerator<ChatEvent> { yield { type: "text", text: "hi" }; } });
const ask = (q: Provider, model = "paid") => collect(sessionCap(q).chat({ model, messages: [] })).then((r) => r.text);
beforeEach(() => { meters.clear(); const m = new UsageMeter(); m.add(1_000_000, 0, { input: 2, output: 2 }); meters.set("other", m); st.models = [{ id: "paid", provider: "x", pricePerMTok: { input: 1, output: 1 } }, { id: "free", provider: "x", pricePerMTok: { input: 0, output: 0 } }] as Partial<ModelInfo>[]; });

it("the spending cap of Settings counts every provider and stops the next paid call", async () => {
  st.settings = { maxCostUsd: 3 }; expect(await ask(p())).toBe("hi");
  st.settings = { maxCostUsd: 2 }; await expect(ask(p())).rejects.toThrow(/^Cost limit of \$2\.00 for this session is reached/); await expect(ask(p())).rejects.toBeInstanceOf(ProviderError);
});
it("local and free models go on, and no cap means no cap", async () => {
  st.settings = { maxCostUsd: 0 }; expect(await ask(p(true))).toBe("hi"); expect(await ask(p(), "free")).toBe("hi");
  st.settings = {}; expect(await ask(p())).toBe("hi");
});
