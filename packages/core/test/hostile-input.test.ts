/** Pages, scripts and styles come from the site being analysed: none of them may crash or stall the analyser, or be read in the wrong encoding. */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { extractCssUrls, extractDesignTokens, extractPage } from "../src/analyze/html";
import { analyzeJs, prettyJs } from "../src/analyze/js";
import { fingerprint } from "../src/analyze/fingerprint";
import { loadOxc, parseProgram, safeForOxc } from "../src/analyze/parse-program";
import { extractImports } from "../src/analyze/source";
import { decodePage } from "../src/crawl/charset";
import { investigate } from "../src/crawl/investigate";

const took = (fn: () => unknown) => { const t = performance.now(); fn(); return performance.now() - t; };

describe("deeply nested scripts", () => {
  const NESTED: [string, string][] = [
    ["blocks", "{".repeat(20_000)], ["closed arrays", "[".repeat(20_000) + "]".repeat(20_000)], ["assignments", "a=".repeat(20_000) + "1"], ["arrows", "a=>".repeat(20_000) + "1"],
    ["conditionals", "a?b:".repeat(20_000) + "1"], ["ifs", "if(a)".repeat(20_000) + ";"], ["else chain", "if(a);else ".repeat(20_000) + ";"], ["brackets hidden by strings", '{"}";'.repeat(20_000)],
    ["brackets hidden by regexes", "{/}/;".repeat(20_000)], ["one long sum", "a" + "+a".repeat(200_000)],
  ];
  it.each(NESTED)("keeps %s away from the native parser, whose stack overflow would end the process", async (_name, code) => {
    await loadOxc();
    expect(safeForOxc(code)).toBe(false); // checked first: without it the next line kills the test process
    expect(() => analyzeJs(code)).not.toThrow();
  });
  it("still uses the native parser for ordinary code", async () => {
    expect(await loadOxc()).toBe(true);
    const code = "const a = { b: [1, (2)] };\nfunction f(x) { if (x) { return x ? 1 : 2; } else if (a) return `${x}`; }\n".repeat(3000);
    expect(parseProgram(code.replace(/const a/g, "var a"), { sourceType: "script" }).parser).toBe("oxc");
  });
});

it("reads hostile text in linear time", () => {
  const n = 100_000;
  const js = (content: string) => fingerprint({ url: "https://a.test/", headers: {}, html: "", scriptUrls: [], cssUrls: [], css: [], meta: {}, cookies: [], scripts: [{ url: "https://a.test/a.js", content }] });
  for (const [name, fn] of Object.entries({
    "css url": () => extractCssUrls("url( ".repeat(n / 5), "https://a.test/"), "css tokens": () => extractDesignTokens("--a".repeat(n / 3)), "unbroken word": () => js("a".repeat(n)),
    "blank lines": () => extractImports("Python", "\n".repeat(n)), "nested tags": () => extractPage("<b><i>".repeat(n / 6), "https://a.test/"), "pretty print": () => prettyJs("{".repeat(n)),
  })) expect(took(fn), name).toBeLessThan(1500);
});

it("still reads normal CSS urls, quoted or not", () => {
  expect(extractCssUrls(`a{background:url( "/a (1).png" )}b{background:url('b.png')}c{background:url(c.png)}d{background:url(data:image/png;base64,AA)}`, "https://a.test/x/"))
    .toEqual(["https://a.test/a%20(1).png", "https://a.test/x/b.png", "https://a.test/x/c.png"]);
});

describe("page encoding", () => {
  const latin1 = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
  it("follows the header, then <meta charset>, then UTF-8", () => {
    expect(decodePage(latin1("caf\xe9"), "text/html; charset=ISO-8859-1")).toBe("café");
    expect(decodePage(latin1('<meta charset="windows-1252"><p>\x80 5'))).toContain("€ 5");
    expect(decodePage(Uint8Array.from([...latin1('<meta http-equiv="Content-Type" content="text/html; charset=shift_jis">'), 0x93, 0xfa, 0x96, 0x7b]))).toContain("日本");
    expect(decodePage(new TextEncoder().encode("café"), "text/html")).toBe("café");
    expect(decodePage(new TextEncoder().encode("café"), "text/html; charset=nonsense")).toBe("café");
    expect(decodePage(Uint8Array.from([0xff, 0xfe, 0x41, 0x00]), "text/html; charset=utf-8")).toBe("A");
  });
});

it("one hostile script or a windows-1252 page does not cost the rest of the investigation", async () => {
  const server = http.createServer((req, res) => {
    if (req.url === "/") return void res.writeHead(200, { "content-type": "text/html; charset=windows-1252" }).end(Buffer.from('<html><title>Caf\xe9</title><script src="/bad.js"></script><script src="/good.js"></script></html>', "latin1"));
    if (req.url === "/bad.js") return void res.writeHead(200, { "content-type": "text/javascript" }).end("[".repeat(50_000) + "]".repeat(50_000));
    if (req.url === "/good.js") return void res.writeHead(200, { "content-type": "text/javascript" }).end('fetch("/api/items")');
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const inv = await investigate({ targets: [base + "/"], allowPrivate: true, config: { delayMs: 0, followSitemaps: false } });
    expect(inv.status).toBe("done");
    expect(inv.pages[0]!.title).toBe("Café");
    expect(inv.endpoints.map((e) => e.url)).toContain(base + "/api/items");
  } finally { server.closeAllConnections(); server.close(); }
});
