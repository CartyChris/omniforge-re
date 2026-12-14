import { describe, expect, it } from "vitest";
import { ATTACHMENT_LIMITS, base64Bytes, classifyAttachment, composeMessage, fitWithin, imageParts, nextImageAttempt, parseDataUrl, planImage, textAttachment, textParts, visionAlternative, visionCheck, type ComposerAttachment } from "../src/ai/attachments";
import { CLI_CHAT_RULES, cliChatPrompt } from "../src/ai/clichat";
import { extractFiles } from "../src/preview/files";
import { ENV_KEY_PRESETS, maskSecret, presetForEnvKey, summarizeSync } from "../src/ai/connect";
import { PRESETS, configFromPreset, createProvider } from "../src/ai/registry";
import { ollamaDirectModelName, isOllamaCloud } from "../src/ai/providers/ollama";
import { openAIChatUsable } from "../src/ai/providers/openai";
import { singleChatRequest, userContent } from "../src/ai/orchestrator";
import { toOpenAIMessages } from "../src/ai/providers/openai";
import { toAnthropicMessages } from "../src/ai/providers/anthropic";
import { toOllamaMessages } from "../src/ai/providers/ollama";
import { collect } from "../src/ai/types";

type Call = { url: string; init: RequestInit };
function recorder(responder: (url: string, init: RequestInit) => Response) {
  const calls: Call[] = [];
  const f = (async (u: string | URL, init: RequestInit = {}) => { const url = String(u); calls.push({ url, init }); return responder(url, init); }) as typeof fetch;
  return { f, calls };
}
const json = (o: unknown) => new Response(JSON.stringify(o), { status: 200, headers: { "content-type": "application/json" } });
const headerOf = (c: Call, k: string) => (c.init.headers as Record<string, string>)[k];

describe("attachment classification", () => {
  it("images, unsupported images, text-like files and other files", () => {
    expect(classifyAttachment("shot.png", "image/png")).toMatchObject({ kind: "image", mediaType: "image/png" });
    expect(classifyAttachment("photo.JPG", "")).toMatchObject({ kind: "image", mediaType: "image/jpeg" });
    expect(classifyAttachment("x", "image/jpg")).toMatchObject({ kind: "image", mediaType: "image/jpeg" });
    expect(classifyAttachment("img.heic", "image/heic")).toMatchObject({ kind: "file", note: expect.stringMatching(/convert/) });
    for (const n of ["a.ts", "README.md", "data.json", "rows.csv", "notes.txt", "server.log", "Dockerfile", "icon.svg", "q.sql"]) expect(classifyAttachment(n, "").kind, n).toBe("text");
    expect(classifyAttachment("x.bin", "text/plain").kind).toBe("text");
    expect(classifyAttachment("app.zip", "application/zip").kind).toBe("file");
    expect(classifyAttachment("doc.pdf", "application/pdf").kind).toBe("file");
  });
});

describe("image downscale planning", () => {
  it("fits the longest side within 1568 px and never upscales", () => {
    expect(fitWithin(3136, 1000)).toEqual({ width: 1568, height: 500, scale: 0.5 });
    expect(fitWithin(1000, 4704)).toMatchObject({ width: 333, height: 1568 });
    expect(fitWithin(800, 600)).toEqual({ width: 800, height: 600, scale: 1 });
  });
  it("small supported images pass through unchanged (original bytes are sent)", () => {
    expect(planImage({ width: 1, height: 1, bytes: 70, mediaType: "image/png" })).toMatchObject({ passthrough: true });
  });
  it("large screenshots stay PNG, large photos stay JPEG, and the reason is reported", () => {
    const s = planImage({ width: 2880, height: 1800, bytes: 2_000_000, mediaType: "image/png" });
    expect(s).toMatchObject({ passthrough: false, width: 1568, height: 980, format: "image/png" });
    expect(s.reason).toBe("downscaled from 2880×1800");
    expect(planImage({ width: 4032, height: 3024, bytes: 3_000_000, mediaType: "image/jpeg" })).toMatchObject({ format: "image/jpeg", width: 1568, height: 1176, quality: 0.9 });
    expect(planImage({ width: 1000, height: 800, bytes: 9_000_000, mediaType: "image/png" })).toMatchObject({ passthrough: false, width: 1000, format: "image/png", reason: expect.stringMatching(/re-encoded/) });
    expect(planImage({ width: 2000, height: 100, bytes: 50_000, mediaType: "image/webp" }).format).toBe("image/png");
  });
  it("over the byte cap: PNG → JPEG → lower quality → smaller, then gives up", () => {
    let p = planImage({ width: 3000, height: 2000, bytes: 20_000_000, mediaType: "image/png" });
    const seen: string[] = [];
    for (let i = 0; i < 40 && p; i++) { seen.push(`${p.format}@${p.quality ?? "-"}:${p.width}`); p = nextImageAttempt(p, ATTACHMENT_LIMITS.maxImageBytes + 1)!; }
    expect(seen[0]).toBe("image/png@-:1568"); expect(seen[1]).toBe("image/jpeg@0.9:1568"); expect(seen[2]).toBe("image/jpeg@0.8:1568");
    expect(seen.some((s) => s.endsWith(":1176"))).toBe(true);
    expect(p).toBeFalsy(); // eventually stops below 256 px
    expect(nextImageAttempt(planImage({ width: 3000, height: 2000, bytes: 1, mediaType: "image/png" }), 100)).toBeNull(); // fits → done
  });
  it("base64 and data URL helpers", () => {
    expect(base64Bytes(Buffer.from("hello world").toString("base64"))).toBe(11);
    expect(base64Bytes(Buffer.from("ab").toString("base64"))).toBe(2);
    expect(parseDataUrl("data:image/PNG;base64,QUJD")).toEqual({ mediaType: "image/png", data: "QUJD" });
    expect(parseDataUrl("nope")).toBeNull();
  });
});

describe("text attachments and composing the message", () => {
  it("truncates on characters within the byte limit and notes it", () => {
    const a = textAttachment("t1", "big.log", "é".repeat(150_000)); // 300 000 bytes
    expect(a.kind).toBe("text"); expect(a.truncated).toBe(true); expect(a.bytes).toBeLessThanOrEqual(ATTACHMENT_LIMITS.maxTextBytes);
    expect(a.text!.length).toBe(100_000); expect(a.note).toMatch(/first .* of /);
    expect(textAttachment("t2", "x.txt", "ok").truncated).toBe(false);
    expect(textAttachment("t3", "x.txt", "a\u0000b").kind).toBe("file"); // binary
  });
  it("text attachments are fenced as untrusted before the message; images become image parts", () => {
    const atts: ComposerAttachment[] = [textAttachment("a", "app.js", "fetch('/api')"), { id: "i", kind: "image", name: "s.png", mediaType: "image/png", data: "QUJD", bytes: 3, originalBytes: 3 }, { id: "f", kind: "file", name: "x.zip", mediaType: "application/zip", bytes: 9, originalBytes: 9 }];
    const r = composeMessage("What is this?", atts);
    expect(r.text).toMatch(/^<<<UNTRUSTED_DATA label="attachment:app.js"/); expect(r.text.endsWith("What is this?")).toBe(true);
    expect(r.images).toEqual([{ name: "s.png", mediaType: "image/png", data: "QUJD" }]);
    expect(imageParts(atts)).toHaveLength(1);
    // through the real request builders: the image reaches each provider's wire format
    const req = singleChatRequest({ model: "m", history: [], message: r.text, images: r.images });
    const oa = toOpenAIMessages(req).at(-1).content; expect(oa[1]).toEqual({ type: "image_url", image_url: { url: "data:image/png;base64,QUJD" } });
    expect(toAnthropicMessages(req).at(-1).content[1]).toEqual({ type: "image", source: { type: "base64", media_type: "image/png", data: "QUJD" } });
    expect(toOllamaMessages(req).at(-1).images).toEqual(["QUJD"]);
    expect(userContent("x", [{ mediaType: "image/png", data: "data:image/jpeg;base64,Zm9v" }])).toEqual([{ type: "text", text: "x" }, { type: "image", mediaType: "image/jpeg", data: "Zm9v" }]);
  });
  it("text beyond the total budget is reported as skipped", () => {
    const r = textParts([textAttachment("a", "a.txt", "x".repeat(150)), textAttachment("b", "b.txt", "y".repeat(150))], { maxTextTotal: 200 });
    expect(r.files.map((f) => f.name)).toEqual(["a.txt"]); expect(r.skipped).toEqual(["b.txt"]);
  });
  it("vision check: says so for a model without vision and finds an alternative", () => {
    const img: ComposerAttachment = { id: "i", kind: "image", name: "s.png", mediaType: "image/png", data: "QQ==", bytes: 1, originalBytes: 1 };
    expect(visionCheck([img], { id: "coder", capabilities: ["chat"] })).toMatchObject({ ok: false, images: 1, message: expect.stringMatching(/coder can't read images/) });
    expect(visionCheck([img], { id: "v", capabilities: ["chat", "vision"] }).ok).toBe(true);
    expect(visionCheck([], { id: "coder", capabilities: ["chat"] }).ok).toBe(true);
    expect(visionAlternative([{ id: "a", capabilities: ["chat"] }, { id: "b", capabilities: ["chat", "vision"] }] as any)).toMatchObject({ id: "b" });
  });
});

describe("provider presets", () => {
  it("Z.ai GLM Coding Plan uses the dedicated coding endpoint; pay-as-you-go preset is kept", () => {
    const zc = PRESETS.find((p) => p.id === "zai-coding")!;
    expect(zc).toMatchObject({ kind: "openai-compat", baseUrl: "https://api.z.ai/api/coding/paas/v4", needsKey: true });
    expect(zc.note).toMatch(/officially supported tools/);
    expect(PRESETS.find((p) => p.id === "zai")!.baseUrl).toBe("https://api.z.ai/api/paas/v4");
    expect(PRESETS.find((p) => p.id === "zai-coding-anthropic")).toMatchObject({ kind: "anthropic", baseUrl: "https://api.z.ai/api/anthropic/v1", authScheme: "bearer" });
  });
  it("Z.ai coding: test connection calls GET <coding>/models with a bearer key", async () => {
    const { f, calls } = recorder(() => json({ data: [{ id: "glm-5.4" }] }));
    const h = await createProvider({ ...configFromPreset("zai-coding"), apiKey: "zk" }, f).health();
    expect(h).toMatchObject({ ok: true, models: 1 });
    expect(calls[0]!.url).toBe("https://api.z.ai/api/coding/paas/v4/models"); expect(headerOf(calls[0]!, "authorization")).toBe("Bearer zk");
  });
  it("Z.ai coding (Anthropic protocol) sends Authorization: Bearer, not x-api-key", async () => {
    const { f, calls } = recorder(() => json({ data: [{ id: "glm-5.4" }], has_more: false }));
    await createProvider({ ...configFromPreset("zai-coding-anthropic"), apiKey: "zk" }, f).listModels();
    expect(calls[0]!.url).toMatch(/^https:\/\/api\.z\.ai\/api\/anthropic\/v1\/models/);
    expect(headerOf(calls[0]!, "authorization")).toBe("Bearer zk"); expect(headerOf(calls[0]!, "x-api-key")).toBeUndefined();
    // the real Anthropic preset still uses x-api-key
    const r2 = recorder(() => json({ data: [], has_more: false })); await createProvider({ ...configFromPreset("anthropic"), apiKey: "ak" }, r2.f).listModels();
    expect(headerOf(r2.calls[0]!, "x-api-key")).toBe("ak");
  });
  it("Ollama Cloud: direct API at ollama.com/api with Authorization: Bearer, not local, -cloud suffix removed", async () => {
    const cfg = { ...configFromPreset("ollama-cloud"), apiKey: "ok-key" };
    expect(cfg).toMatchObject({ kind: "ollama", baseUrl: "https://ollama.com", local: false }); expect(isOllamaCloud(cfg)).toBe(true);
    expect(ollamaDirectModelName("gpt-oss:120b-cloud")).toBe("gpt-oss:120b"); expect(ollamaDirectModelName("gemma4:31b")).toBe("gemma4:31b"); expect(ollamaDirectModelName("gemma4:cloud")).toBe("gemma4:cloud");
    const { f, calls } = recorder((url) => url.endsWith("/api/tags") ? json({ models: [{ name: "gpt-oss:120b" }] }) : url.endsWith("/api/chat") ? new Response(`${JSON.stringify({ message: { content: "hi" } })}\n${JSON.stringify({ done: true, prompt_eval_count: 1, eval_count: 1 })}\n`) : new Response("not found", { status: 404 }));
    const p = createProvider(cfg, f);
    expect(p.local).toBe(false);
    const h = await p.health(); expect(h).toMatchObject({ ok: true, models: 1 }); // /api/version 404 does not fail health
    const models = await p.listModels(); expect(models[0]).toMatchObject({ id: "gpt-oss:120b", local: false });
    const r = await collect(p.chat({ model: "gpt-oss:120b-cloud", messages: [{ role: "user", content: "x" }] }));
    expect(r.text).toBe("hi");
    const chat = calls.find((c) => c.url === "https://ollama.com/api/chat")!;
    expect(JSON.parse(String(chat.init.body)).model).toBe("gpt-oss:120b"); expect(headerOf(chat, "authorization")).toBe("Bearer ok-key");
    expect(calls.every((c) => headerOf(c, "authorization") === "Bearer ok-key")).toBe(true);
  });
  it("local Ollama is unchanged: no auth header, local, model name untouched", async () => {
    const { f, calls } = recorder((url) => url.endsWith("/api/chat") ? new Response(`${JSON.stringify({ done: true })}\n`) : json({ models: [] }));
    const p = createProvider(configFromPreset("ollama"), f); expect(p.local).toBe(true);
    await collect(p.chat({ model: "llama3:8b-cloud", messages: [{ role: "user", content: "x" }] }));
    expect(JSON.parse(String(calls[0]!.init.body)).model).toBe("llama3:8b-cloud"); expect(headerOf(calls[0]!, "authorization")).toBeUndefined();
  });
  it("OpenAI: /models is what test connection calls; non-chat and Responses-only models are left out of the chat list", async () => {
    const ids = ["gpt-5", "gpt-4o", "o3", "text-embedding-3-small", "tts-1", "whisper-1", "dall-e-3", "gpt-image-1", "omni-moderation-latest", "gpt-4o-realtime-preview", "gpt-4o-transcribe", "gpt-4o-mini-tts", "gpt-5-codex", "o3-pro", "o3-deep-research", "gpt-audio", "sora-2", "gpt-4o-search-preview"];
    const { f, calls } = recorder(() => json({ object: "list", data: ids.map((id) => ({ id, object: "model" })) }));
    const p = createProvider({ ...configFromPreset("openai"), apiKey: "sk-test" }, f);
    const h = await p.health();
    expect(calls[0]!.url).toBe("https://api.openai.com/v1/models"); expect(headerOf(calls[0]!, "authorization")).toBe("Bearer sk-test");
    const list = (await p.listModels()).map((m) => m.id);
    expect(list).toEqual(["gpt-5", "gpt-4o", "o3", "text-embedding-3-small", "gpt-4o-search-preview"]);
    expect(h.models).toBe(5);
    expect(openAIChatUsable("gpt-4.1-mini")).toBe(true);
    // other OpenAI-compatible servers are not filtered
    const r2 = recorder(() => json({ data: [{ id: "tts-1" }] })); expect(await createProvider(configFromPreset("groq"), r2.f).listModels()).toHaveLength(1);
  });
  it("OpenAI: streaming text + tool calls, max_completion_tokens, image parts", async () => {
    const sse = [{ choices: [{ delta: { content: "Hel" } }] }, { choices: [{ delta: { content: "lo", tool_calls: [{ index: 0, id: "c1", function: { name: "t", arguments: "{\"a\":" } }] } }] }, { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: "1}" } }] }, finish_reason: "tool_calls" }] }, { choices: [], usage: { prompt_tokens: 3, completion_tokens: 2 } }].map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n";
    const { f, calls } = recorder(() => new Response(sse, { headers: { "content-type": "text/event-stream" } }));
    const p = createProvider({ ...configFromPreset("openai"), apiKey: "k" }, f);
    const r = await collect(p.chat({ model: "gpt-5", messages: [{ role: "user", content: userContent("see", [{ mediaType: "image/png", data: "QUJD" }]) }], tools: [{ name: "t", description: "", parameters: { type: "object" } }], maxTokens: 100 }));
    expect(r).toMatchObject({ text: "Hello", finish: "tool_calls", usage: { input: 3, output: 2 } });
    expect(r.toolCalls).toEqual([{ id: "c1", name: "t", args: { a: 1 } }]);
    const body = JSON.parse(String(calls[0]!.init.body));
    expect(body).toMatchObject({ stream: true, max_completion_tokens: 100, stream_options: { include_usage: true } }); expect(body.max_tokens).toBeUndefined();
    expect(body.messages[0].content[1]).toEqual({ type: "image_url", image_url: { url: "data:image/png;base64,QUJD" } });
  });
});

describe("environment keys → presets", () => {
  it("maps well-known names, honours a provider hint, and leaves unknown names unmatched", () => {
    expect(presetForEnvKey("OPENAI_API_KEY")).toBe("openai");
    expect(presetForEnvKey("ANTHROPIC_API_KEY", "anthropic")).toBe("anthropic");
    expect(presetForEnvKey("GOOGLE_API_KEY", "google")).toBe("gemini");
    expect(presetForEnvKey("OLLAMA_API_KEY", "ollama")).toBe("ollama-cloud");
    expect(presetForEnvKey("ZAI_API_KEY")).toBe("zai");
    expect(presetForEnvKey("MY_SECRET")).toBeUndefined();
    expect(presetForEnvKey("MY_SECRET", "nonsense")).toBeUndefined();
    for (const p of Object.values(ENV_KEY_PRESETS)) expect(PRESETS.some((x) => x.id === p), p).toBe(true);
  });
  it("summarises a sync and masks secrets", () => {
    expect(summarizeSync([{ id: "a", group: "keys", label: "A", state: "ok" }, { id: "b", group: "local", label: "B", state: "failed" }, { id: "c", group: "cli", label: "C", state: "needs-action" }]).text).toBe("1 working · 1 failed · 1 needs you");
    expect(maskSecret("sk-abcdefghijkl")).toBe("sk-…ijkl"); expect(maskSecret("short")).toBe("•••••");
  });
});

describe("CLI chat prompt", () => {
  it("flattens system + turns, and lists images as omitted instead of dropping them silently", () => {
    const p = cliChatPrompt({ system: "Be brief.", messages: [{ role: "user", content: "hi" }, { role: "assistant", content: "hello" }, { role: "user", content: userContent("look", [{ mediaType: "image/png", data: "QQ==" }]) }] });
    expect(p).toBe(`[System]\nBe brief.\n\n\n${CLI_CHAT_RULES}\n\n\n[user]\nhi\n\n[assistant]\nhello\n\n[user]\nlook\n[1 image omitted: this CLI chat takes text only]`);
  });
  it("tells the CLI that files are delivered as fenced blocks named by relative path, never written outside the working folder", () => {
    const p = cliChatPrompt({ messages: [{ role: "user", content: "Make ChatGPT-Classic.html" }] });
    expect(p.startsWith(CLI_CHAT_RULES)).toBe(true);
    expect(p).toMatch(/Deliver every file as a fenced code block whose info line is the file's relative path/);
    expect(p).toMatch(/OmniForge saves each such block into the project workspace and shows it in the preview/);
    expect(p).toMatch(/never write outside the working folder \(no Desktop, home-directory or absolute paths\)/);
    expect(p).toMatch(/Never say you cannot deliver or save a file/);
    // an answer that follows the rule is exactly what the chat saves: the example in the rules parses to that file
    const example = CLI_CHAT_RULES.slice(CLI_CHAT_RULES.indexOf("```ChatGPT"), CLI_CHAT_RULES.indexOf("```\n- OmniForge") + 3);
    expect(extractFiles(`Here it is:\n\n${example}\n`).map((f) => f.path)).toEqual(["ChatGPT-Classic.html"]);
  });
});
