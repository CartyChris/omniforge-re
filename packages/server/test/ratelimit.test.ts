import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { createRateLimiter, vercelClient } from "../src/ratelimit";
import { nodeAdapter } from "../src/vercel/adapter";
import { BUDGETS, hosted, type Route } from "../src/vercel/hosted";

const clock = () => { const c = { t: 1_000_000, now: () => c.t }; return c; };
const from = (h: Record<string, string>) => vercelClient(new Request("https://app.example/x", { headers: h }));

describe("token bucket", () => {
  it("allows a burst, then the average, and says how long to wait", () => {
    const c = clock(); const l = createRateLimiter(c); const take = (key = "a") => l.rateLimit({ key, limit: 6, windowMs: 60_000, burst: 3 }); // one per 10 s
    expect([take(), take(), take()].map((r) => r.ok)).toEqual([true, true, true]); expect(take()).toEqual({ ok: false, retryAfter: 10 }); expect(take("b").ok).toBe(true);
    c.t += 9_000; expect(take()).toEqual({ ok: false, retryAfter: 1 }); c.t += 1_000; expect(take().ok).toBe(true); expect(take().ok).toBe(false);
    c.t += 3_600_000; expect([take(), take(), take(), take()].map((r) => r.ok)).toEqual([true, true, true, false]); // never more than the burst
    c.t -= 5_000_000; expect(take().ok).toBe(false); // a clock set back gives nothing
  });
  it("remembers a fixed number of keys and forgets the one used longest ago", () => {
    const l = createRateLimiter({ ...clock(), maxKeys: 3 }); const take = (key: string) => l.rateLimit({ key, limit: 1, windowMs: 60_000 }).ok;
    for (const k of ["a", "b", "c"]) expect(take(k)).toBe(true); expect(take("a")).toBe(false); expect(take("d")).toBe(true); expect(l.size).toBe(3);
    expect(take("a")).toBe(false); expect(take("b")).toBe(true); // b went, a stayed
    for (let i = 0; i < 1000; i++) take(`k${i}`); expect(l.size).toBe(3);
  });
  it("counts running requests per key, gives a slot back once, and takes it back when the lease ends", () => {
    const c = clock(); const l = createRateLimiter({ ...c, now: c.now, maxKeys: 2 }); const a = l.acquire("a", 2, 1000)!; const b = l.acquire("a", 2, 1000)!;
    expect(l.acquire("a", 2, 1000)).toBeNull(); a(); a(); expect(l.acquire("a", 2, 1000)).not.toBeNull(); expect(l.acquire("a", 2, 1000)).toBeNull(); void b;
    c.t += 1000; expect(l.acquire("a", 2, 1000)).not.toBeNull();
    expect(l.acquire("b", 2, 1000)).not.toBeNull(); expect(l.acquire("c", 2, 1000)).toBeNull(); // the table is full
  });
});

describe("client address on Vercel", () => {
  it("prefers the header Vercel sets, groups IPv6 by /64 and unwraps mapped IPv4", () => {
    expect(from({ "x-vercel-forwarded-for": "203.0.113.7", "x-real-ip": "198.51.100.1", "x-forwarded-for": "198.51.100.2" })).toBe("203.0.113.7");
    expect(from({ "x-real-ip": "198.51.100.1", "x-forwarded-for": "198.51.100.2" })).toBe("198.51.100.1");
    for (const ip of ["2001:db8:1:2::1", "2001:0DB8:0001:0002:ffff:eeee:dddd:cccc", "2001:db8:1:2:0:0:0:9"]) expect(from({ "x-vercel-forwarded-for": ip }), ip).toBe("2001:db8:1:2::/64");
    expect(from({ "x-vercel-forwarded-for": "2001:db8:1:3::1" })).toBe("2001:db8:1:3::/64"); expect(from({ "x-vercel-forwarded-for": "2001:db8::1" })).toBe("2001:db8:0:0::/64"); expect(from({ "x-vercel-forwarded-for": "::1" })).toBe("0:0:0:0::/64");
    expect(from({ "x-vercel-forwarded-for": "::ffff:203.0.113.7" })).toBe("203.0.113.7");
    for (const bad of ["", "evil", "1.2.3.4.5", "fe80::1%eth0", "a".repeat(5000)]) expect(from(bad ? { "x-vercel-forwarded-for": bad } : {}), bad).toBe("unknown");
  });
});

const ok = async () => new Response("{}", { headers: { "content-type": "application/json" } });
const req = (h: Record<string, string> = {}, method = "POST") => new Request("https://app.example/api/x", { method, headers: { "x-vercel-forwarded-for": "203.0.113.7", ...h } });

describe("hosted routes", () => {
  it("answers 429 with Retry-After and an error the app can show, per client and per route", async () => {
    const c = clock(); const limiter = createRateLimiter(c); let ran = 0; const h = hosted("binary", async () => { ran++; return ok(); }, { limiter });
    for (let i = 0; i < BUDGETS.binary.burst; i++) expect((await h(req())).status).toBe(200);
    const r = await h(req()); expect(r.status).toBe(429); expect(r.headers.get("retry-after")).toBe("30"); expect(await r.json()).toEqual({ error: "Too many requests from your network to OmniForge's own server. Try again in 30 s.", code: "rate-limited", retryAfter: 30 });
    expect(ran).toBe(BUDGETS.binary.burst); expect((await h(req({ "x-vercel-forwarded-for": "203.0.113.8" }))).status).toBe(200); expect((await hosted("probe", ok, { limiter })(req())).status).toBe(200);
    c.t += 30_000; expect((await h(req())).status).toBe(200);
  });
  it("both images fit, read in 4 MiB ranges without a pause", async () => {
    const h = hosted("image", ok, { limiter: createRateLimiter(clock()) }); const n = Math.ceil(77_791_232 / 4_194_304) + Math.ceil(117_544_325 / 4_194_304);
    for (let i = 0; i < n; i++) expect((await h(req({}, "GET"))).status).toBe(200);
  });
  it("has no limit without a limiter, as on the dev server", async () => { const h = hosted("binary", ok, { limiter: null }); for (let i = 0; i < 100; i++) expect((await h(req())).status).toBe(200); });

  it("lets three analyses run per client; a finished, cancelled or failed one makes room", async () => {
    const limiter = createRateLimiter({ now: () => 0 }); const open: ReadableStreamDefaultController<Uint8Array>[] = []; let cancelled = 0;
    const h = hosted("analyze", async () => new Response(new ReadableStream<Uint8Array>({ start(c) { open.push(c); }, cancel() { cancelled++; } })), { limiter });
    const run = [await h(req()), await h(req()), await h(req())]; const no = await h(req()); expect(no.status).toBe(429); expect((await no.json()).error).toMatch(/3 analyses are already running/); expect(no.headers.get("retry-after")).toBe("15");
    open[0]!.enqueue(new Uint8Array([7])); open[0]!.close(); expect([...new Uint8Array(await run[0]!.arrayBuffer())]).toEqual([7]); expect((await h(req())).status).toBe(200); expect((await h(req())).status).toBe(429);
    for (let i = 0; i < 50; i++) open[1]!.enqueue(new Uint8Array([1])); await new Promise((r) => setImmediate(r)); await run[1]!.body!.cancel(); // with chunks waiting, so no read is pending that would notice expect(cancelled).toBe(1); expect((await h(req())).status).toBe(200);
    const read = run[2]!.arrayBuffer(); open[2]!.error(new Error("x")); await expect(read).rejects.toThrow(); expect((await h(req())).status).toBe(200);
    const bad = hosted("analyze", async () => { throw new Error("boom"); }, { limiter }); for (let i = 0; i < 2; i++) await expect(bad(req({ "x-vercel-forwarded-for": "203.0.113.9" }))).rejects.toThrow("boom");
    expect(limiter.acquire("analyze 203.0.113.9", 1, 1)).not.toBeNull();
  });

  it("answers a page opened from disk, and only that one, with CORS", async () => {
    for (const route of ["analyze", "repo", "probe", "binary"] as Route[]) {
      const h = hosted(route, ok, { limiter: null }); const r = await h(req({ origin: "null" }));
      expect(r.headers.get("access-control-allow-origin"), route).toBe("null"); expect(r.headers.get("access-control-allow-credentials")).toBeNull(); expect(r.headers.get("vary")).toBe("Origin"); expect(r.headers.get("access-control-expose-headers")).toContain("x-final-url");
      for (const origin of ["https://evil.example", "https://app.example", "NULL", "null, https://evil.example", undefined]) { const x = await h(req(origin ? { origin } : {})); expect(x.headers.get("access-control-allow-origin"), `${route} ${origin}`).toBeNull(); expect(x.headers.get("vary")).toBe("Origin"); }
    }
    const limited = hosted("binary", ok, { limiter: { ...createRateLimiter(), rateLimit: () => ({ ok: false, retryAfter: 9 }), size: 0 } }); const r = await limited(req({ origin: "null" })); expect([r.status, r.headers.get("access-control-allow-origin")]).toEqual([429, "null"]);
  });
  it("answers its preflight with POST and content-type and nothing else, without running the handler", async () => {
    let ran = 0; const h = hosted("probe", async () => { ran++; return ok(); }, { limiter: null }); const r = await h(req({ origin: "null", "access-control-request-method": "DELETE", "access-control-request-headers": "authorization" }, "OPTIONS"));
    expect([r.status, r.headers.get("access-control-allow-origin"), r.headers.get("access-control-allow-methods"), r.headers.get("access-control-allow-headers"), r.headers.get("vary")]).toEqual([204, "null", "POST", "content-type", "Origin"]);
    const other = await h(req({ origin: "https://evil.example" }, "OPTIONS")); expect([other.status, other.headers.get("access-control-allow-origin")]).toEqual([403, null]); expect(ran).toBe(0);
  });
  it("gives no CORS on the key forwarder, the images, or where the dev server reaches private addresses", async () => {
    for (const h of [hosted("forward", ok, { limiter: null }), hosted("image", ok, { limiter: null }), hosted("probe", ok, { limiter: null, nullOrigin: false })]) for (const m of ["POST", "OPTIONS"]) expect((await h(req({ origin: "null" }, m))).headers.get("access-control-allow-origin")).toBeNull();
  });
  it("another site's page cannot use up a visitor's budget on the routes that refuse it", async () => {
    const limiter = createRateLimiter(clock()); const h = hosted("forward", ok, { limiter }); for (let i = 0; i < BUDGETS.forward.burst + 5; i++) await h(req({ "sec-fetch-site": "cross-site" }));
    expect(limiter.size).toBe(0); expect((await h(req({ "sec-fetch-site": "same-origin" }))).status).toBe(200);
  });
  it("works through the function adapter: headers arrive, and a client that leaves frees its slot", async () => {
    const limiter = createRateLimiter(); const srv = http.createServer(nodeAdapter(hosted("analyze", async () => new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode("data: 1\n\n")); } })), { limiter, client: () => "x" })));
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r)); const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/`;
    try {
      const ctrl = new AbortController(); const r = await fetch(url, { method: "POST", headers: { origin: "null" }, signal: ctrl.signal }); expect(r.headers.get("access-control-allow-origin")).toBe("null");
      const one = r.body!.getReader(); await one.read(); expect(limiter.acquire("analyze x", 1, 1000)).toBeNull(); ctrl.abort(); await one.read().catch(() => {});
      let free: (() => void) | null = null; for (let i = 0; i < 200 && !(free = limiter.acquire("analyze x", 1, 1000)); i++) await new Promise((r) => setTimeout(r, 10)); expect(free).not.toBeNull();
    } finally { srv.closeAllConnections(); srv.close(); }
  });
});
