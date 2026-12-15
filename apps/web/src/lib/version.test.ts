import { describe, expect, it } from "vitest";
import { CHECK_EVERY_MS, checkForUpdate, compareVersions } from "./version";

const mem = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m }; };
const answer = (body: unknown, ok = true, status = 200) => (async () => ({ ok, status, json: async () => body })) as unknown as typeof fetch;

describe("compareVersions", () => {
  it("orders numerically, not as text", () => {
    expect(compareVersions("1.10.0", "1.9.9")).toBe(1);
    expect(compareVersions("1.9.0", "1.9")).toBe(0);
    expect(compareVersions("v1.8.0", "1.9.0")).toBe(-1);
    expect(compareVersions("2.0.0-beta.1", "2.0.0")).toBe(0);
  });
});

describe("checkForUpdate", () => {
  it("reports a newer release and caches it", async () => {
    const store = mem(); let calls = 0;
    const fetcher = (async (...a: Parameters<typeof fetch>) => { calls++; return answer({ tag_name: "v1.9.0", html_url: "https://github.com/CartyChris/omniforge-re/releases/tag/v1.9.0" })(...a); }) as typeof fetch;
    const s = await checkForUpdate({ current: "1.8.0", fetcher, store, now: 1000 });
    expect(s).toMatchObject({ newer: true, latest: { version: "1.9.0", url: "https://github.com/CartyChris/omniforge-re/releases/tag/v1.9.0" } });
    const again = await checkForUpdate({ current: "1.8.0", fetcher, store, now: 1000 + CHECK_EVERY_MS - 1 });
    expect(again.newer).toBe(true); expect(calls).toBe(1);
    await checkForUpdate({ current: "1.8.0", fetcher, store, now: 1000 + CHECK_EVERY_MS + 1 }); expect(calls).toBe(2);
  });
  it("is not newer when the same or older", async () => {
    expect((await checkForUpdate({ current: "1.9.0", fetcher: answer({ tag_name: "v1.9.0" }), store: mem() })).newer).toBe(false);
    expect((await checkForUpdate({ current: "1.10.0", fetcher: answer({ tag_name: "v1.9.0" }), store: mem() })).newer).toBe(false);
  });
  it("never links outside this repository's releases", async () => {
    const s = await checkForUpdate({ current: "1.0.0", fetcher: answer({ tag_name: "v9.0.0", html_url: "https://evil.example/download" }), store: mem() });
    expect(s.latest?.url).toBe("https://github.com/CartyChris/omniforge-re/releases/latest");
  });
  it("reports errors without claiming an update", async () => {
    const s = await checkForUpdate({ current: "1.0.0", fetcher: answer({}, false, 403), store: mem() });
    expect(s.newer).toBe(false); expect(s.error).toMatch(/403/);
    const t = await checkForUpdate({ current: "1.0.0", fetcher: (async () => { throw new TypeError("offline"); }) as unknown as typeof fetch, store: mem() });
    expect(t).toMatchObject({ newer: false, error: "offline" });
    const u = await checkForUpdate({ current: "1.0.0", fetcher: answer({ tag_name: "latest" }), store: mem() });
    expect(u.newer).toBe(false);
  });
});
