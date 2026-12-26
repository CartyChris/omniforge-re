import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { investigate, redactSecrets } from "../src/index";

const site = async (robots: number) => {
  const hits: string[] = [];
  const s = http.createServer((q, r) => { hits.push(q.url!); if (q.url === "/robots.txt") { r.writeHead(robots); r.end(); } else if (q.url === "/") { r.writeHead(200, { "content-type": "text/html" }); r.end("<title>Home</title>"); } else { r.writeHead(404); r.end(); } });
  await new Promise<void>((ok) => s.listen(0, "127.0.0.1", ok));
  try { const inv = await investigate({ targets: [`http://127.0.0.1:${(s.address() as AddressInfo).port}/`], allowPrivate: true, config: { delayMs: 0 } }); return { hits, inv }; } finally { s.closeAllConnections(); s.close(); }
};

describe("robots.txt that cannot be read", () => {
  it("a server error means the rules are unknown: no page is fetched", async () => { expect((await site(503)).hits.filter((h) => h !== "/robots.txt")).toEqual([]); });
  it("a missing file means there are no rules: the page is fetched", async () => { expect((await site(404)).hits).toContain("/"); });
});

it("credentials in a URL are redacted, and a long run of letters and dots does not stall it", () => {
  expect(redactSecrets("see postgres://bob:hunter22@db/x").text).toBe("see postgres://[REDACTED]@db/x");
  const t = performance.now(); redactSecrets("a.".repeat(100_000)); expect(performance.now() - t).toBeLessThan(1000);
});
