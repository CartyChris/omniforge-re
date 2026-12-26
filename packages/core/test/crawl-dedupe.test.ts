/** One page, one fetch: tracking parameters, fragments and trailing slashes do not make a new page. Hostile robots.txt and cancelled runs. */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { investigate } from "../src/crawl/investigate";
import { parseRobots } from "../src/crawl/robots";
import { pageKey, parseSitemap } from "../src/crawl/sitemap";
import { findingMarkdown, mermaidSitemap } from "../src/report/report";

const html = (title: string, links: string[] = []) => `<!doctype html><html lang="en"><head><title>${title}</title></head><body><main><h1>${title}</h1>${links.map((l) => `<a href="${l}">x</a>`).join(" ")}</main></body></html>`;
const HOME = ["/about", "/about/", "/about?utm_source=news&amp;utm_medium=mail", "/about#team", "/about/?gclid=abc", "/docs", "/list?page=2", "/list?page=3"];
let server: http.Server; let base = ""; let hits: string[] = []; let onHit: (p: string) => void = () => {};
beforeAll(async () => {
  server = http.createServer((req, res) => {
    const u = new URL(req.url!, "http://x");
    if (u.pathname === "/robots.txt" || u.pathname.startsWith("/sitemap")) { res.writeHead(404).end(); return; }
    hits.push(req.url!); onHit(u.pathname);
    if (u.pathname === "/docs") { res.writeHead(301, { location: "/docs/" }).end(); return; }
    if (u.pathname === "/slow") return; // never answers: the run is cancelled while this is in flight
    res.writeHead(200, { "content-type": "text/html" }).end(u.pathname === "/" ? html("Home", HOME) : u.pathname === "/start" ? html("Start", ["/slow"]) : html(u.pathname));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r)); base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }));
beforeEach(() => { hits = []; onHit = () => {}; });

describe("page identity", () => {
  it("ignores fragments, tracking parameters and a trailing slash, and nothing else", () => {
    for (const same of ["https://a.test/x/", "https://a.test/x#y", "https://a.test/x?utm_campaign=1&fbclid=2"]) expect(pageKey(same)).toBe("https://a.test/x");
    expect(pageKey("https://a.test/")).toBe("https://a.test/");
    expect(pageKey("https://a.test/x?page=2&utm_source=n")).toBe("https://a.test/x?page=2");
    expect(pageKey("https://a.test/x?ref=1")).not.toBe(pageKey("https://a.test/x"));
  });

  it("fetches each page once and still follows a slash-adding redirect", async () => {
    const inv = await investigate({ targets: [base + "/"], allowPrivate: true, config: { delayMs: 0, concurrency: 1, followSitemaps: false } });
    expect(inv.pages.map((p) => p.url.replace(base, "")).sort()).toEqual(["/", "/about", "/docs/", "/list?page=2", "/list?page=3"]);
    expect(hits.filter((h) => h.startsWith("/about"))).toEqual(["/about"]);
    // links that spell a page another way still draw an arrow to it: /docs was linked, /docs/ is the page
    const id = (path: string) => inv.pages.find((p) => p.url === base + path)!.id;
    expect(inv.graph.edges.some((e) => e.type === "links" && e.source === id("/") && e.target === id("/docs/"))).toBe(true);
    expect(mermaidSitemap(inv).match(/-->/g)).toHaveLength(4);
  });
});

it("keeps the pages already fetched when the run is cancelled, and says the result is partial", async () => {
  const abort = new AbortController();
  onHit = (p) => { if (p === "/slow") setTimeout(() => abort.abort(), 0); };
  const inv = await investigate({ targets: [base + "/start"], allowPrivate: true, signal: abort.signal, config: { delayMs: 0, concurrency: 1, followSitemaps: false } });
  expect(inv.status).toBe("cancelled");
  expect(inv.pages.map((p) => p.title)).toEqual(["Start"]);
  expect(inv.limitations[0]).toMatch(/^Cancelled before it finished: 1 page\(s\)/);
});

describe("robots.txt wildcards", () => {
  it("answers a hostile many-wildcard rule at once", () => {
    const r = parseRobots(`User-agent: *\nDisallow: /${"*a".repeat(40)}*b$`, "X/1.0");
    const t = performance.now();
    expect(r.allow("/" + "a".repeat(200))).toBe(true);
    expect(r.allow("/" + "a".repeat(200) + "b")).toBe(false);
    expect(performance.now() - t).toBeLessThan(200);
  });
  it("keeps wildcard and end-anchor meaning", () => {
    const r = parseRobots("User-agent: *\nDisallow: /*.pdf$\nDisallow: /a/*/c\nDisallow: /only$\nDisallow: /*ab*ab$", "X/1.0");
    expect(["/x.pdf", "/a/b/c/d", "/only", "/abab"].map((p) => r.allow(p))).toEqual([false, false, false, false]);
    expect(["/x.pdf?v=1", "/a/c", "/only/this", "/ab"].map((p) => r.allow(p))).toEqual([true, true, true, true]);
  });
});

it("reads CDATA locations and character references in sitemaps", () => {
  expect(parseSitemap("<urlset><url><loc><![CDATA[https://a.test/1?a=1&b=2]]></loc></url><url><loc> https://a.test/caf&#xE9;&#38;x </loc></url></urlset>").urls).toEqual(["https://a.test/1?a=1&b=2", "https://a.test/café&x"]);
});

it("copies a finding with its evidence, escaped, and says so when none is linked", () => {
  const f = { id: "f1", area: "security" as const, severity: "high" as const, title: "Missing <b>CSP</b>", detail: "No header", evidence: ["e1", "gone"] };
  const e1 = { id: "e1", kind: "observed" as const, method: "http-get", source: "https://a.test/", hash: "ab12", timestamp: "", confidence: 0.95, summary: "GET | 200" };
  expect(findingMarkdown(f, (id) => (id === "e1" ? e1 : undefined))).toBe(
    "**HIGH · security — Missing \\<b\\>CSP\\</b\\>**\n\nNo header\n\nEvidence:\n- OBSERVED (95% confidence, http-get): GET \\| 200 — https://a.test/ · SHA-256 `ab12`\n");
  expect(findingMarkdown({ ...f, evidence: ["gone"] }, () => undefined)).toContain("Evidence: none linked.");
});
