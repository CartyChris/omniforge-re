import { describe, expect, it } from "vitest";
import { chatWithContinuation, collect, continuationTail, CONTINUE_PROMPT, insideFence, stitchContinuation, type ChatEvent, type ChatRequest, type Provider } from "../src/index.js";

/** A provider that answers each request with the next scripted reply. */
function scripted(replies: { text: string; finish: "stop" | "length" }[], seen: ChatRequest[] = []): Provider {
  let i = 0;
  return {
    id: "fake", kind: "openai-compat", label: "fake", local: true,
    async listModels() { return []; },
    async health() { return { ok: true, latencyMs: 0 }; },
    async *chat(req: ChatRequest): AsyncGenerator<ChatEvent> {
      seen.push(req);
      const r = replies[i++] ?? { text: "", finish: "stop" as const };
      // stream in small pieces, like a real provider
      for (let k = 0; k < r.text.length; k += 7) yield { type: "text", text: r.text.slice(k, k + 7) };
      yield { type: "usage", input: 10, output: r.text.length };
      yield { type: "done", finish: r.finish };
    },
  };
}

describe("continuation joins", () => {
  it("detects an open code fence", () => {
    expect(insideFence("text\n```js\nconst a = 1;")).toBe(true);
    expect(insideFence("text\n```js\nconst a = 1;\n```\nmore")).toBe(false);
    expect(insideFence("no fences")).toBe(false);
    expect(insideFence("````md\n```js\ninner\n```\n")).toBe(true);
  });

  it("drops text the continuation repeats from the end of the previous part", () => {
    expect(stitchContinuation("The quick brown fox jumps over", "fox jumps over the lazy dog.")).toBe("The quick brown fox jumps over the lazy dog.");
    // short accidental overlaps (under 10 characters) are kept
    expect(continuationTail("ends with the", "the start")).toBe("the start");
  });

  it("does not open a second fence when the cut happened inside a code block", () => {
    const prev = "Here it is:\n```html\n<!doctype html>\n<html><body>\n<h1>Title</h1>";
    const next = "```html\n<p>Body text</p>\n</body></html>\n```\nDone.";
    expect(stitchContinuation(prev, next)).toBe(`${prev}<p>Body text</p>\n</body></html>\n\`\`\`\nDone.`);
    // outside a fence, a fence at the start is real and kept
    expect(continuationTail("Intro paragraph.\n", "```js\nx\n```")).toBe("```js\nx\n```");
  });
});

describe("chatWithContinuation", () => {
  it("asks for more while the reply stops at the output limit, and streams one joined answer", async () => {
    const seen: ChatRequest[] = [];
    const p = scripted([
      { text: "Part one of a long answer that keeps going and going", finish: "length" },
      { text: "keeps going and going until the second part ends", finish: "length" },
      { text: " and the third part finishes it.", finish: "stop" },
    ], seen);
    const continued: number[] = [];
    const r = await collect(chatWithContinuation(p, { model: "m", messages: [{ role: "user", content: "write a lot" }] }, { onContinue: (n) => continued.push(n) }));
    expect(r.text).toBe("Part one of a long answer that keeps going and going until the second part ends and the third part finishes it.");
    expect(r.finish).toBe("stop");
    expect(continued).toEqual([1, 2]);
    expect(seen).toHaveLength(3);
    // each continuation carries the answer so far and the continue instruction
    const last = seen[2]!.messages;
    expect(last.at(-1)).toEqual({ role: "user", content: CONTINUE_PROMPT });
    expect(last.at(-2)).toEqual({ role: "assistant", content: "Part one of a long answer that keeps going and going until the second part ends" });
    expect(r.usage.input).toBe(30);
  });

  it("stops after maxContinuations and reports the last finish reason", async () => {
    const p = scripted(Array.from({ length: 10 }, (_, i) => ({ text: `chunk ${i} `, finish: "length" as const })));
    const r = await collect(chatWithContinuation(p, { model: "m", messages: [{ role: "user", content: "go" }] }, { maxContinuations: 2 }));
    expect(r.text).toBe("chunk 0 chunk 1 chunk 2 ");
    expect(r.finish).toBe("length");
  });

  it("makes a single request when the reply finishes normally", async () => {
    const seen: ChatRequest[] = [];
    const r = await collect(chatWithContinuation(scripted([{ text: "short", finish: "stop" }], seen), { model: "m", messages: [{ role: "user", content: "hi" }] }));
    expect(r.text).toBe("short");
    expect(seen).toHaveLength(1);
  });

  it("does not continue after the caller aborts", async () => {
    const ctrl = new AbortController();
    const seen: ChatRequest[] = [];
    const p = scripted([{ text: "cut", finish: "length" }, { text: "more", finish: "stop" }], seen);
    const out: string[] = [];
    for await (const e of chatWithContinuation(p, { model: "m", messages: [{ role: "user", content: "x" }], signal: ctrl.signal })) { if (e.type === "text") { out.push(e.text); ctrl.abort(); } }
    expect(out.join("")).toBe("cut");
    expect(seen).toHaveLength(1);
  });
});
