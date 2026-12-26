import { afterEach, describe, expect, it, vi } from "vitest";
import { AnthropicProvider, ndjson, OllamaProvider, OpenAICompatProvider, sseLines, type ChatEvent, type ProviderConfig } from "../src/index.js";
import { retryAfterSeconds } from "../src/ai/providers/shared.js";

const enc = new TextEncoder();
/** A response whose body arrives in exactly these chunks. */
const body = (...chunks: (string | Uint8Array)[]) => new Response(new ReadableStream({ start(c) { for (const x of chunks) c.enqueue(typeof x === "string" ? enc.encode(x) : x); c.close(); } }));
const all = async <T,>(g: AsyncGenerator<T>) => { const out: T[] = []; for await (const x of g) out.push(x); return out; };

describe("sseLines", () => {
  it("treats a CRLF split between two chunks as one line end", async () => {
    expect(await all(sseLines(body("event: note\r", "\ndata: a\r", "\ndata: b\r", "\n\r", "\n", "data: c\r\n\r\n")))).toEqual([{ event: "note", data: "a\nb" }, { event: undefined, data: "c" }]);
  });
  it("keeps the last event when the stream ends without a newline", async () => {
    expect(await all(sseLines(body("data: one\n\nda", "ta: two")))).toEqual([{ event: undefined, data: "one" }, { event: undefined, data: "two" }]);
  });
  it("joins a character split between chunks, and ends lines at a lone CR", async () => {
    const b = enc.encode("data: 日本\r\rdata: x\n\n");
    expect(await all(sseLines(body(b.slice(0, 7), b.slice(7, 11), b.slice(11))))).toEqual([{ event: undefined, data: "日本" }, { event: undefined, data: "x" }]);
  });
});

it("ndjson reads split CRLF lines and a last line without a newline", async () => {
  expect(await all(ndjson(body('{"a":1}\r', '\n{"a"', ':2}')))).toEqual([{ a: 1 }, { a: 2 }]);
});

describe("rate limits", () => {
  afterEach(() => { vi.useRealTimers(); });
  const cfg: ProviderConfig = { id: "p", label: "Test", kind: "openai-compat", baseUrl: "https://x.test/v1", local: false, enabled: true };
  const req = (signal?: AbortSignal) => ({ model: "m", messages: [{ role: "user" as const, content: "hi" }], signal });
  const limited = (after: string) => new Response('{"error":{"message":"slow down"}}', { status: 429, headers: { "retry-after": after } });
  const text = (e: ChatEvent[]) => e.map((x) => (x.type === "text" ? x.text : "")).join("");

  it("reads seconds and HTTP dates", () => {
    expect(retryAfterSeconds("7")).toBe(7);
    expect(retryAfterSeconds("Wed, 21 Oct 2026 07:28:30 GMT", Date.UTC(2026, 9, 21, 7, 28, 0))).toBe(30);
    expect(retryAfterSeconds("soon")).toBeUndefined();
    expect(retryAfterSeconds(null)).toBeUndefined();
  });
  it("waits out a short limit, then answers", async () => {
    vi.useFakeTimers();
    const f = vi.fn().mockResolvedValueOnce(limited("3")).mockResolvedValueOnce(body('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}'));
    const p = all(new OpenAICompatProvider(cfg, f as unknown as typeof fetch).chat(req()));
    await vi.advanceTimersByTimeAsync(2_900); expect(f).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(200); expect(text(await p)).toBe("ok"); expect(f).toHaveBeenCalledTimes(2);
  });
  it("reports a long limit with the time to wait instead of hanging", async () => {
    const f = vi.fn().mockImplementation(async () => limited("300"));
    await expect(all(new OpenAICompatProvider(cfg, f as unknown as typeof fetch).chat(req()))).rejects.toThrow("Test returned HTTP 429: slow down (try again in 5 minutes)");
    expect(f).toHaveBeenCalledTimes(1);
  });
  it("Stop ends the wait at once", async () => {
    const c = new AbortController(); const f = vi.fn().mockImplementation(async () => limited("15"));
    const p = all(new OpenAICompatProvider(cfg, f as unknown as typeof fetch).chat(req(c.signal)));
    setTimeout(() => c.abort(), 10);
    await expect(p).rejects.toMatchObject({ name: "AbortError" }); expect(f).toHaveBeenCalledTimes(1);
  });
});

describe("a connection that drops mid-answer", () => {
  const cfg = (kind: ProviderConfig["kind"]): ProviderConfig => ({ id: "p", label: "Test", kind, baseUrl: "https://x.test/v1", local: false, enabled: true });
  const req = { model: "m", messages: [{ role: "user" as const, content: "hi" }] };
  const run = async (p: { chat(r: typeof req): AsyncGenerator<ChatEvent> }) => { let text = ""; let error = ""; try { for await (const e of p.chat(req)) if (e.type === "text") text += e.text; } catch (e) { error = (e as Error).message; } return { text, error }; };
  const f = (s: string) => (async () => body(s)) as unknown as typeof fetch;
  const cut = { text: "half", error: "Test closed the connection before the answer was finished" };

  it("is an error after the partial text, for every wire format", async () => {
    expect(await run(new OpenAICompatProvider(cfg("openai-compat"), f('data: {"choices":[{"delta":{"content":"half"}}]}\n\n')))).toEqual(cut);
    expect(await run(new AnthropicProvider(cfg("anthropic"), f('data: {"type":"content_block_start","index":0,"content_block":{"type":"text"}}\n\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"half"}}\n\n')))).toEqual(cut);
    expect(await run(new OllamaProvider(cfg("ollama"), f('{"message":{"content":"half"}}\n')))).toEqual(cut);
  });
  it("is not reported when the stream says it ended, with or without a finish reason", async () => {
    expect(await run(new OpenAICompatProvider(cfg("openai-compat"), f('data: {"choices":[{"delta":{"content":"all"}}]}\n\ndata: [DONE]\n\n')))).toEqual({ text: "all", error: "" });
    expect(await run(new OpenAICompatProvider(cfg("openai-compat"), f('data: {"choices":[{"delta":{"content":"all"},"finish_reason":"stop"}]}')))).toEqual({ text: "all", error: "" });
  });
});
