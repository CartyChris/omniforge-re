import { describe, expect, it } from "vitest";
import { backupModels, failureKind, ModelHealth, resilient, shortenMessages, type ResilienceOptions } from "../src/ai/resilience";
import { collect, ProviderError, type ChatEvent, type ChatRequest, type Message, type ModelInfo, type Provider } from "../src/ai/types";
import { finalize } from "../src/ai/models";

const M = (provider: string, id: string, o: Partial<ModelInfo> = {}) => finalize({ id, provider, local: false, paramsB: 70, capabilities: ["chat", "tools", "code"], capabilitySource: "reported", ...o });
type Step = Error | ChatEvent[] | ((req: ChatRequest) => ChatEvent[]);
function fake(id: string, steps: Step[], o: { failAfter?: number } = {}) {
  const seen: ChatRequest[] = [];
  const p: Provider & { seen: ChatRequest[] } = {
    id, kind: "openai-compat", label: id.toUpperCase(), local: false, seen, listModels: async () => [], health: async () => ({ ok: true, latencyMs: 0 }),
    async *chat(req) {
      const s = steps[Math.min(seen.length, steps.length - 1)]!; seen.push(req);
      if (s instanceof Error) throw s;
      const ev = typeof s === "function" ? s(req) : s;
      for (const e of ev) { if ((e as any).type === "boom") throw (e as any).error; if ((e as any).type === "hang") await new Promise((_, no) => req.signal?.addEventListener("abort", () => no(new DOMException("Aborted", "AbortError")))); yield e; }
    },
  };
  void o; return p;
}
const say = (t: string): ChatEvent[] => [{ type: "text", text: t }, { type: "done", finish: "stop" }];
const boom = (error: Error) => ({ type: "boom", error }) as unknown as ChatEvent;
const req = (o: Partial<ChatRequest> = {}): ChatRequest => ({ model: "big", messages: [{ role: "user", content: "hi" }], ...o });
const set = (ps: Provider[], models: ModelInfo[], o: Partial<ResilienceOptions> = {}): ResilienceOptions => ({ models: () => models, providerFor: (m) => ps.find((p) => p.id === m.provider), prefs: () => ({ privacy: "any", optimise: "quality" }), wait: async () => {}, silence: { first: 0, next: 0 }, paid: () => true, ...o });
const e503 = new ProviderError("A returned HTTP 503: overloaded", 503, "a", true);

describe("what went wrong", () => {
  it("reads the adapters' errors", () => {
    const k = (m: string, s?: number) => failureKind(new ProviderError(m, s));
    expect(k("X returned HTTP 429: slow down", 429)).toBe("busy");
    expect(k("X returned HTTP 429: You exceeded your current quota, please check your plan and billing details", 429)).toBe("quota");
    expect(k("X returned HTTP 401: bad key", 401)).toBe("account");
    expect(k("X returned HTTP 404: model not found", 404)).toBe("missing");
    expect(k("X returned HTTP 400: This model's maximum context length is 8192 tokens", 400)).toBe("context");
    expect(k("X returned HTTP 400: messages.3: bad role", 400)).toBe("request");
    expect(k("X closed the connection before the answer was finished")).toBe("cut");
    expect(k("Cannot reach X at http://localhost:1: ECONNREFUSED")).toBe("offline");
    expect(k("Cost limit of $1.00 reached for X")).toBe("limit");
    expect(failureKind(new DOMException("Aborted", "AbortError"))).toBe("stopped");
  });
});

describe("recovery", () => {
  it("tries a busy model again before it turns to another one", async () => {
    const a = fake("a", [e503, e503, say("fine")]); const b = fake("b", [say("backup")]);
    const r = await collect(resilient(a, set([a, b], [M("a", "big"), M("b", "other")])).chat(req()));
    expect(r.text).toBe("fine"); expect(r.switched).toBeUndefined(); expect(a.seen).toHaveLength(3); expect(b.seen).toHaveLength(0);
  });
  it("uses a model the backup provider really has, and says who answered and why", async () => {
    const a = fake("a", [new ProviderError("A returned HTTP 401: no", 401, "a")]); const b = fake("b", [say("backup")]);
    const r = await collect(resilient(a, set([a, b], [M("a", "big"), M("b", "other")])).chat(req()));
    expect(r.text).toBe("backup"); expect(b.seen[0]!.model).toBe("other");
    expect(r.switched).toMatchObject({ from: "big", label: "other", reason: "its key was refused" });
  });
  it("continues an answer that was cut off, without repeating it", async () => {
    const a = fake("a", [[{ type: "text", text: "The first half of the sentence and " }, boom(new ProviderError("A closed the connection before the answer was finished", undefined, "a", true))], say("half of the sentence and the second half.")]);
    const r = await collect(resilient(a, set([a], [M("a", "big")])).chat(req()));
    expect(r.text).toBe("The first half of the sentence and the second half.");
    expect(a.seen[1]!.messages.at(-2)).toMatchObject({ role: "assistant", content: "The first half of the sentence and " });
  });
  it("never repeats a turn whose tool call already went out", async () => {
    const a = fake("a", [[{ type: "tool_call", call: { id: "1", name: "run_command", args: {} } }, boom(e503)], say("again")]); const b = fake("b", [say("backup")]);
    await expect(collect(resilient(a, set([a, b], [M("a", "big"), M("b", "x")])).chat(req()))).rejects.toThrow(/503/);
    expect(a.seen).toHaveLength(1); expect(b.seen).toHaveLength(0);
  });
  it("stops at once when the user stops, and never gets round a cost limit", async () => {
    for (const e of [new DOMException("Aborted", "AbortError") as unknown as Error, new ProviderError("Cost limit of $1.00 reached for A")]) {
      const a = fake("a", [e]); const b = fake("b", [say("backup")]);
      await expect(collect(resilient(a, set([a, b], [M("a", "big"), M("b", "x")])).chat(req()))).rejects.toBe(e); expect(b.seen).toHaveLength(0);
    }
  });
  it("gives up on a silent stream and still passes the user's stop on", async () => {
    const hang = [{ type: "hang" } as unknown as ChatEvent]; const a = fake("a", [hang]); const b = fake("b", [say("backup")]);
    const o = set([a, b], [M("a", "big"), M("b", "x")], { silence: { first: 20, next: 20 } });
    expect((await collect(resilient(a, o).chat(req()))).switched?.reason).toBe("it stopped answering");
    const ctrl = new AbortController(); const c = fake("a", [hang]); setTimeout(() => ctrl.abort(), 10);
    await expect(collect(resilient(c, set([c], [M("a", "big")], { silence: { first: 5_000, next: 5_000 } })).chat(req({ signal: ctrl.signal })))).rejects.toMatchObject({ name: "AbortError" });
  });
  it("shortens a prompt that is too long and sends it again", async () => {
    const a = fake("a", [new ProviderError("A returned HTTP 400: prompt is too long", 400, "a"), say("ok")]);
    const messages: Message[] = [{ role: "user", content: "task" }, { role: "assistant", content: "", toolCalls: [{ id: "1", name: "read_file", args: {} }] }, { role: "tool", toolCallId: "1", content: "x".repeat(50_000) }, ...Array.from({ length: 5 }, (_, i): Message => ({ role: i % 2 ? "assistant" : "user", content: `m${i}` }))];
    expect((await collect(resilient(a, set([a], [M("a", "big", { contextWindow: 16_000 })])).chat(req({ messages })))).text).toBe("ok");
    const sent = a.seen[1]!.messages; expect(JSON.stringify(sent).length).toBeLessThan(30_000); expect(sent).toHaveLength(messages.length); expect(sent[2]!.toolCallId).toBe("1");
  });
  it("skips a model that failed a moment ago, and comes back to it later", async () => {
    let t = 0; const health = new ModelHealth(() => t); const a = fake("a", [new ProviderError("A returned HTTP 402: insufficient credits", 402, "a"), say("back")]); const b = fake("b", [say("backup")]);
    const p = resilient(a, set([a, b], [M("a", "big"), M("b", "x")], { health }));
    await collect(p.chat(req())); await collect(p.chat(req())); expect(a.seen).toHaveLength(1); expect(b.seen).toHaveLength(2);
    t = 11 * 60_000; expect((await collect(p.chat(req()))).text).toBe("back");
  });
  it("reports the first error when nothing else works", async () => {
    const a = fake("a", [new ProviderError("A returned HTTP 401: no", 401, "a")]); const b = fake("b", [new ProviderError("B returned HTTP 401: no", 401, "b")]);
    await expect(collect(resilient(a, set([a, b], [M("a", "big"), M("b", "x")])).chat(req()))).rejects.toThrow(/^A returned/);
  });
});

describe("who may stand in", () => {
  const local = M("l", "small", { local: true }); const cloud = M("c", "cloud", { pricePerMTok: { input: 3, output: 15 } }); const free = M("f", "free", { pricePerMTok: { input: 0, output: 0 } }); const other = M("f", "free2", { pricePerMTok: { input: 0, output: 0 } });
  const all = [local, cloud, free, other]; const ids = (from: ModelInfo, o: Partial<ResilienceOptions> = {}, r: Partial<ChatRequest> = {}) => backupModels(from, req(r), from.provider, { ...set([], all), providerFor: () => ({}) as Provider, ...o }).map((m) => m.id);
  it("keeps what is on this device on it, and what is free free", () => {
    expect(ids(local)).toEqual([]); expect(ids(free)).toEqual(expect.arrayContaining(["free2", "small"])); expect(ids(free)).not.toContain("cloud");
  });
  it("never brings in a model that costs money, or whose price is unknown, until the user allows it", async () => {
    const paid = M("p", "paid", { pricePerMTok: { input: 1, output: 2 } }); const unknown = M("u", "unknown"); const o = { models: () => [cloud, paid, unknown, M("c", "cheaper", { pricePerMTok: { input: 1, output: 1 } })], paid: undefined };
    expect(ids(cloud, o)).toEqual([]); expect(ids(cloud, { ...o, paid: () => true })).toEqual(expect.arrayContaining(["paid", "unknown", "cheaper"]));
    expect(ids(cloud, { paid: undefined })).toEqual(expect.arrayContaining(["small", "free"])); // on this device, or free: may step in by itself
    expect(ids(cloud, { ...o, fallbackProviderId: "p" })).toEqual(["paid"]); // named by the user
  });
  it("offers the paid model instead of asking it, and offers nothing with backups off", async () => {
    const no = () => new ProviderError("A returned HTTP 401: no", 401, "a"); const b = fake("b", [say("backup")]); const models = [M("a", "big"), M("b", "x")];
    const run = (o: Partial<ResilienceOptions>) => { const a = fake("a", [no()]); return collect(resilient(a, set([a, b], models, { paid: () => false, ...o })).chat(req())).then(() => undefined, (e: ProviderError) => e); };
    expect((await run({}))?.offer?.id).toBe("x"); expect((await run({ backups: () => "off" }))?.offer).toBeUndefined(); expect(b.seen).toHaveLength(0);
  });
  it("follows the fallback the user named, local-only mode and the setting", () => {
    expect(ids(local, { fallbackProviderId: "c" })).toEqual(["cloud"]);
    expect(ids(local, { fallbackProviderId: "c", prefs: () => ({ privacy: "local-only", optimise: "quality" }) })).toEqual([]);
    expect(ids(cloud, { backups: () => "off" })).toEqual([]); expect(ids(free, { backups: () => "provider" })).toEqual(["free2"]);
  });
  it("only offers models that can do the job", () => {
    const blind = M("b", "blind", { capabilities: ["chat"] }); const o = { models: () => [cloud, blind], providerFor: () => ({}) as Provider };
    expect(ids(cloud, o)).toEqual(["blind"]); expect(ids(cloud, o, { tools: [{ name: "t", description: "", parameters: {} }] })).toEqual([]);
    expect(ids(cloud, o, { messages: [{ role: "user", content: [{ type: "image", mediaType: "image/png", data: "" }] }] })).toEqual([]);
  });
});

describe("shortenMessages", () => {
  it("returns the same array when it fits, and never touches the first message or the newest four", () => {
    const ms: Message[] = [{ role: "user", content: "a".repeat(3_000) }, { role: "tool", toolCallId: "1", content: "b".repeat(20_000) }, { role: "assistant", content: "c" }, { role: "user", content: "d" }, { role: "assistant", content: "e" }, { role: "user", content: "f" }];
    expect(shortenMessages(ms, 100_000)).toBe(ms);
    const s = shortenMessages(ms, 6_000); expect(s[0]).toBe(ms[0]); expect(s.slice(2)).toEqual(ms.slice(2)); expect(String(s[1]!.content).length).toBeLessThan(2_200); expect(s[1]!.content).toMatch(/characters left out/); expect((ms[1]!.content as string).length).toBe(20_000);
  });
});
