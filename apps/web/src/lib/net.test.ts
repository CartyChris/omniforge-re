import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bridge } from "./bridge";
import { smartFetch } from "./net";

/** Which address each request really went to, and with which key. */
const sent: { url: string; auth: string | null; body: string }[] = []; let answer: () => Promise<Response>;
beforeEach(() => { sent.length = 0; answer = async () => new Response("ok"); vi.stubGlobal("window", globalThis); vi.stubGlobal("fetch", async (u: unknown, i?: RequestInit) => { sent.push({ url: String(u), auth: new Headers(i?.headers).get("authorization"), body: String(i?.body ?? "") }); return answer(); }); });
afterEach(() => { vi.unstubAllGlobals(); });
const KEY = { method: "POST", headers: { authorization: "Bearer my-key" }, body: "{}" };
const asOneFile = () => vi.stubGlobal("__OMNIFORGE_ONEFILE__", { version: "9.8.7" });

describe("where a provider call goes", () => {
  it("web app: straight to a provider that allows browsers, through the forwarder to one that does not", async () => {
    const f = smartFetch(() => null); await f("https://openrouter.ai/api/v1/chat", KEY); await f("https://api.x.ai/v1/chat", KEY);
    expect(sent.map((s) => s.url)).toEqual(["https://openrouter.ai/api/v1/chat", "/api/forward"]);
  });
  it("one-file edition: a key never goes through a server, only to the provider itself", async () => {
    asOneFile(); const f = smartFetch(() => null, "https://omniforge-re.vercel.app");
    for (const u of ["https://openrouter.ai/api/v1/chat", "https://api.x.ai/v1/chat", "https://my.own.host/v1/chat"]) await f(u, KEY);
    expect(sent.map((s) => [s.url, s.auth])).toEqual([["https://openrouter.ai/api/v1/chat", "Bearer my-key"], ["https://api.x.ai/v1/chat", "Bearer my-key"], ["https://my.own.host/v1/chat", "Bearer my-key"]]);
  });
  it("one-file edition: says so when a provider does not answer browsers, and names ones that do", async () => {
    asOneFile(); answer = async () => { throw new TypeError("Failed to fetch"); };
    await expect(smartFetch(() => null)("https://api.x.ai/v1/chat", KEY)).rejects.toThrow(/api\.x\.ai.*browser.*OpenRouter/s); expect(sent).toHaveLength(1);
    answer = async () => { throw new DOMException("Stopped", "AbortError"); }; await expect(smartFetch(() => null)("https://api.x.ai/v1/chat", KEY)).rejects.toMatchObject({ name: "AbortError" });
  });
  it("one-file edition: the paired desktop app still carries the calls browsers may not make", async () => {
    asOneFile(); const via: string[] = []; const bridge = { fetchLike: async (u: string) => { via.push(u); return new Response("ok"); } } as unknown as Bridge;
    await smartFetch(() => bridge)("https://api.x.ai/v1/chat", KEY); expect(via).toEqual(["https://api.x.ai/v1/chat"]); expect(sent).toEqual([]);
  });
});
