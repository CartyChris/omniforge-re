import { describe, expect, it } from "vitest";
import { DEBIAN_UPSTREAM, MAX_RANGE, parseRange, unkernelDebianHandler } from "../src/unkernel-distro";

const SIZE = 1000;
/** github.com redirects to its asset storage, which serves ranges of a SIZE-byte file whose byte i is i % 251. */
function fakeUpstream(o: { redirectTo?: string; status?: number; total?: number } = {}) {
  const calls: { url: string; range: string | null }[] = [];
  const f = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input); const range = new Headers(init?.headers).get("range"); calls.push({ url, range });
    if (url === DEBIAN_UPSTREAM) return new Response(null, { status: 302, headers: { location: o.redirectTo ?? "https://release-assets.githubusercontent.com/x/debian.erofs?sig=1" } });
    if (o.status) return new Response("nope", { status: o.status });
    const [a, b] = /bytes=(\d+)-(\d+)/.exec(range ?? "")!.slice(1).map(Number) as [number, number];
    const body = Uint8Array.from({ length: b - a + 1 }, (_, i) => (a + i) % 251);
    return new Response(body, { status: 206, headers: { "content-range": `bytes ${a}-${b}/${o.total ?? SIZE}`, etag: '"0xABC"', "content-length": String(body.length) } });
  }) as typeof fetch;
  return { f, calls };
}
const get = (range?: string, method = "GET") => new Request("http://app/api/unkernel/debian", { method, headers: range ? { range } : {} });

describe("Debian image range proxy", () => {
  it("parses one byte range and clamps it to the image", () => {
    expect(parseRange("bytes=0-262143", SIZE)).toEqual([0, 999]);
    expect(parseRange("bytes=10-", SIZE)).toEqual([10, 999]);
    expect(parseRange("bytes=5-9", SIZE)).toEqual([5, 9]);
    for (const bad of [null, "", "bytes=-500", "bytes=0-1,5-6", "items=0-1", "bytes=1000-1001", "bytes=9-5"]) expect(parseRange(bad, SIZE)).toBeNull();
  });

  it("follows the release redirect on the server and passes the range through with the upstream ETag", async () => {
    const up = fakeUpstream();
    const res = await unkernelDebianHandler(get("bytes=100-199"), { fetch: up.f, size: SIZE });
    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe("bytes 100-199/1000");
    expect(res.headers.get("etag")).toBe('"0xABC"');
    expect(res.headers.get("access-control-expose-headers")).toMatch(/content-range/);
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(bytes.length).toBe(100); expect(bytes[0]).toBe(100); expect(bytes[99]).toBe(199);
    expect(up.calls.map((c) => [new URL(c.url).hostname, c.range])).toEqual([["github.com", "bytes=100-199"], ["release-assets.githubusercontent.com", "bytes=100-199"]]);
  });

  it("only ever fetches the pinned release file", async () => {
    const up = fakeUpstream();
    await unkernelDebianHandler(new Request("http://app/api/unkernel/debian?url=https://evil.example/x", { headers: { range: "bytes=0-9" } }), { fetch: up.f, size: SIZE });
    expect(up.calls[0]!.url).toBe(DEBIAN_UPSTREAM);
    expect(DEBIAN_UPSTREAM).toBe("https://github.com/pithings/unkernel/releases/download/v0.3.0-261211-8c60aa6/debian.erofs");
  });

  it("refuses requests that would not fit a function response, and other methods", async () => {
    const up = fakeUpstream();
    expect((await unkernelDebianHandler(get(), { fetch: up.f, size: SIZE })).status).toBe(416);
    expect((await unkernelDebianHandler(get(`bytes=0-${MAX_RANGE}`), { fetch: up.f })).status).toBe(416);
    expect((await unkernelDebianHandler(new Request("http://app/x", { method: "POST", body: "x" }), { fetch: up.f })).status).toBe(405);
    expect(up.calls).toHaveLength(0);
    const head = await unkernelDebianHandler(get(undefined, "HEAD"), { fetch: up.f, size: SIZE });
    expect([head.status, head.headers.get("content-length"), head.headers.get("accept-ranges")]).toEqual([200, "1000", "bytes"]);
  });

  it("refuses a redirect to an unexpected host, a non-range answer and a file of the wrong size", async () => {
    expect((await unkernelDebianHandler(get("bytes=0-9"), { fetch: fakeUpstream({ redirectTo: "https://evil.example/x" }).f, size: SIZE })).status).toBe(502);
    expect((await unkernelDebianHandler(get("bytes=0-9"), { fetch: fakeUpstream({ status: 200 }).f, size: SIZE })).status).toBe(502);
    const wrong = await unkernelDebianHandler(get("bytes=0-9"), { fetch: fakeUpstream({ total: 999 }).f, size: SIZE });
    expect(wrong.status).toBe(502); expect(await wrong.text()).toMatch(/not the pinned image/);
  });
});
