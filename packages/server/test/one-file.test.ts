import crypto from "node:crypto";
import zlib from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import { LAUNCH_CSP, PREVIEW_CSP } from "../../../apps/web/scripts/csp.mjs";
import * as oneFile from "../../../apps/web/scripts/one-file.mjs";
import { EMBED_LIMIT, HOSTED, metaPolicy, packOneFile, VIRTUAL, type OneFileState, type PackInput } from "../../../apps/web/scripts/one-file.mjs";

/* A hand-made build with every shape Vite writes: static, dynamic and re-exported chunks, the preload list, workers, wasm, fonts, lazy CSS. */
const INDEX = `<!doctype html>
<html lang="en" data-theme="dark">
  <head>
    <meta charset="UTF-8" />
    <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
    <link rel="manifest" href="/manifest.webmanifest" />
    <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
    <title>OmniForge RE</title>
    <script src="/theme-init.js"></script>
    <script type="module" crossorigin src="/assets/index-AAAAAAAA.js"></script>
    <link rel="modulepreload" crossorigin href="/assets/react-BBBBBBBB.js">
    <link rel="stylesheet" crossorigin href="/assets/index-CCCCCCCC.css">
  </head>
  <body>
    <div id="root"></div>
  </body>
</html>`;
const BIG = crypto.createHash("sha512").update("seed").digest(); const noise = (n: number) => { const out = Buffer.alloc(n); let b = BIG; for (let i = 0; i < n; i += 64) { b = crypto.createHash("sha512").update(b).digest(); b.copy(out, i); } return out; };
const KERNEL = noise(EMBED_LIMIT + 5000); // does not compress, so it is over the limit
const sha = (b: Uint8Array | string) => crypto.createHash("sha256").update(b).digest("hex");
const dist = (): Map<string, Uint8Array | string> => new Map<string, Uint8Array | string>([
  ["index.html", INDEX],
  ["favicon.svg", "<svg xmlns='http://www.w3.org/2000/svg'/>"], ["apple-touch-icon.png", Buffer.from("89504e470d0a", "hex")], ["manifest.webmanifest", "{}"],
  ["theme-init.js", `try { document.title = "a<\/script><!-- b"; } catch (e) {}`],
  ["assets/index-AAAAAAAA.js", `const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["assets/Chat-DDDDDDDD.js","assets/react-BBBBBBBB.js","assets/Chat-EEEEEEEE.css"])))=>i.map(i=>d[i]);\nimport{r as e,_ as t}from"./react-BBBBBBBB.js";const n=()=>t(()=>import("./Chat-DDDDDDDD.js"),__vite__mapDeps([0,1,2]));function w(o){return new Worker("/assets/regex.worker-FFFFFFFF.js",{type:"module",name:o?.name})}const m=\`/assets/v86-GGGGGGGG.wasm\`;e(n,w,m,new URL("/assets/kernel-HHHHHHHH.wasm",import.meta.url));`],
  ["assets/react-BBBBBBBB.js", `export const r=1;export function _(f){return f()}`],
  ["assets/Chat-DDDDDDDD.js", `import{r}from'./react-BBBBBBBB.js';export*from"./shared-IIIIIIII.js";const help='import App from "./App.js"; // see /assets/ in your own site';export default ()=>{return"/assets/v86-GGGGGGGG.wasm"};`],
  ["assets/shared-IIIIIIII.js", `export const s="ü";`],
  ["assets/orphan-JJJJJJJJ.js", `export default 1`],
  ["assets/regex.worker-FFFFFFFF.js", `self.onmessage=()=>postMessage("/assets/v86-GGGGGGGG.wasm")`],
  ["assets/v86-GGGGGGGG.wasm", Buffer.from("0061736d01000000", "hex")],
  ["assets/kernel-HHHHHHHH.wasm", KERNEL],
  ["assets/index-CCCCCCCC.css", `@font-face{font-family:I;src:url(/assets/inter-KKKKKKKK.woff2) format("woff2")}a:after{content:"</style><!--"}`],
  ["assets/Chat-EEEEEEEE.css", `.chat{background:url("/assets/dot-LLLLLLLL.svg")}.i{src:url(/assets/inter-KKKKKKKK.woff2?5d4d76ab)}.m{mask:url(/assets/dot-LLLLLLLL.svg#m)}`],
  ["assets/inter-KKKKKKKK.woff2", Buffer.from([1, 2, 3])], ["assets/dot-LLLLLLLL.svg", "<svg/>"],
  ["preview-frame.html", `<!doctype html>\n<html><head><meta charset="utf-8"></head><body><script>1</script></body></html>`],
  ["launch-frame.html", `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"></head><body></body></html>`],
  ["runtimes/pyodide/1.2.3/pyodide.asm.mjs", `export default 7`], ["runtimes/pyodide/1.2.3/pyodide.asm.wasm", Buffer.from("0061736d", "hex")],
  ["runtimes/sqljs/1.0.0/sql.wasm", Buffer.from("0061736d01", "hex")],
  ["tree-sitter/tree-sitter-go.wasm", Buffer.from("0061736d02", "hex")],
  ["samples/garden.apk", Buffer.from("PK garden")],
  ["linux/bzImage", Buffer.from("kernel")], ["linux/NOTICE.txt", "notice"],
  ["portable.html", "<p>the small one</p>"], ["omniforge-full.html", "an older run"],
]);
const input = (files = dist(), extra: Partial<PackInput> = {}): PackInput => ({ files, version: "9.8.7", frames: { "preview-frame.html": PREVIEW_CSP, "launch-frame.html": LAUNCH_CSP }, ...extra });
const change = (name: string, f: (s: string) => string) => { const d = dist(); d.set(name, f(String(d.get(name)))); return d; };

const blocks = (html: string) => [...html.matchAll(/<script type="application\/octet-stream" data-(chunk|file)="([^"]+)" data-type="([^"]+)">([^<]*)<\/script>/g)].map((m) => ({ kind: m[1]!, name: m[2]!, type: m[3]!, bytes: zlib.inflateRawSync(Buffer.from(m[4]!, "base64")) }));
const info = (html: string) => JSON.parse(/<script type="application\/json" id="omniforge-onefile">([^<]*)<\/script>/.exec(html)![1]!) as { entry: string; version: string; remote: Record<string, [string, number, string]>; frames: Record<string, string> };
const chunk = (html: string, name: string) => blocks(html).find((b) => b.kind === "chunk" && b.name === name)!.bytes.toString();

describe("packing a build into one file", () => {
  const html = packOneFile(input());

  it("is one standards-mode document that asks for nothing beside itself", () => {
    expect(html.startsWith("<!doctype html>")).toBe(true); expect(html.slice(0, 1024)).toMatch(/<meta charset="UTF-8"/);
    const page = html.replace(/<script type="application\/[^>]*>[^<]*<\/script>/g, "");
    expect(page).not.toMatch(/(?:src|href)="\/(?!\/)/); expect(page).not.toContain("modulepreload"); expect(page).not.toContain("manifest.webmanifest");
    expect(page).toContain(`href="data:image/svg+xml;base64,`); expect(page).toContain(`href="data:image/png;base64,`);
    expect(html).not.toContain("the small one"); expect(html).not.toContain("an older run");
  });

  it("keeps lazy loading: every chunk that can be reached is inside, compressed, and imports the others by a mapped name", () => {
    expect(blocks(html).filter((b) => b.kind === "chunk").map((b) => b.name).sort()).toEqual(["Chat-DDDDDDDD.js", "index-AAAAAAAA.js", "react-BBBBBBBB.js", "shared-IIIIIIII.js"]);
    expect(info(html).entry).toBe("index-AAAAAAAA.js");
    const index = chunk(html, "index-AAAAAAAA.js");
    expect(index).toContain(`from"omniforge/react-BBBBBBBB.js"`); expect(index).toContain(`import("omniforge/Chat-DDDDDDDD.js"),[])`);
    expect(index).not.toMatch(/"assets\//); // the preload list named files that do not exist here
    const chat = chunk(html, "Chat-DDDDDDDD.js");
    expect(chat).toContain(`from'omniforge/react-BBBBBBBB.js'`); expect(chat).toContain(`export*from"omniforge/shared-IIIIIIII.js"`);
    expect(chat).toContain(`import App from "./App.js"; // see /assets/ in your own site`); // text the app shows is not a file of the build
    expect(chunk(html, "shared-IIIIIIII.js")).toContain("ü");
  });

  it("turns the address of an emitted file into a call, in every quote style, and keeps the code valid", () => {
    const index = chunk(html, "index-AAAAAAAA.js");
    expect(index).toContain(`new Worker((globalThis.__OMNIFORGE_ONEFILE__.asset("regex.worker-FFFFFFFF.js")),{type:"module"`);
    expect(index).toContain(`m=(globalThis.__OMNIFORGE_ONEFILE__.asset("v86-GGGGGGGG.wasm"))`);
    expect(chunk(html, "Chat-DDDDDDDD.js")).toContain(`return(globalThis.__OMNIFORGE_ONEFILE__.asset("v86-GGGGGGGG.wasm"))`);
    expect(blocks(html).find((b) => b.name === "assets/regex.worker-FFFFFFFF.js")!.bytes.toString()).toContain(`.asset("v86-GGGGGGGG.wasm")`);
  });

  it("keeps text that only looks like a file name, and the part of a picture an address names", () => {
    const js = chunk(packOneFile(input(change("assets/react-BBBBBBBB.js", (s) => `${s};const a='import "./use-carousel.js"',b="/assets/dot-LLLLLLLL.svg?v=1#m"`))), "react-BBBBBBBB.js");
    expect(js).toContain(`'import "./use-carousel.js"'`); expect(js).toContain(`b=(globalThis.__OMNIFORGE_ONEFILE__.asset("dot-LLLLLLLL.svg")+"#m")`);
  });

  it("inlines all styles, with fonts and pictures in them, and nothing can close the style element early", () => {
    const css = /<style>([\s\S]*?)<\/style>/.exec(html)![1]!;
    expect(css).toContain("url(data:font/woff2;base64,AQID)"); expect(css).toContain(`url(data:image/svg+xml;base64,${Buffer.from("<svg/>").toString("base64")})`);
    expect(css).toContain(".i{src:url(data:font/woff2;base64,AQID)}"); expect(css).toMatch(/\.m\{mask:url\(data:image\/svg\+xml;base64,[\w+/=]+#m\)\}/); // a cache-busting query goes, a part of a picture stays
    expect(css).toContain(`content:"<\\/style>`); expect(css.indexOf("@font-face")).toBeLessThan(css.indexOf(".chat"));
  });

  it("escapes what would end or comment out an inline script", () => {
    expect(html).toContain(`document.title = "a<\\/script><\\!-- b"`);
    const opens = html.match(/<script\b/g)!.length, closes = html.match(/<\/script>/g)!.length; expect(closes).toBe(opens);
    expect(html.replace(/<!doctype html>/, "")).not.toContain("<!--");
  });

  it("embeds the small engines and lists the large ones with the SHA-256 and size they must have", () => {
    expect(blocks(html).filter((b) => b.kind === "file").map((b) => b.name).sort()).toEqual(["assets/regex.worker-FFFFFFFF.js", "assets/v86-GGGGGGGG.wasm", "runtimes/sqljs/1.0.0/sql.wasm", "samples/garden.apk", "tree-sitter/tree-sitter-go.wasm"]);
    expect(info(html).remote).toEqual({
      "assets/kernel-HHHHHHHH.wasm": [sha(KERNEL), KERNEL.length, "application/wasm"], "linux/bzImage": [sha("kernel"), 6, "application/octet-stream"],
      "runtimes/pyodide/1.2.3/pyodide.asm.mjs": [sha("export default 7"), 16, "text/javascript"], "runtimes/pyodide/1.2.3/pyodide.asm.wasm": [sha(Buffer.from("0061736d", "hex")), 4, "application/wasm"],
    });
  });

  it("gives the two isolated pages their policy inside the page", () => {
    const f = info(html).frames; expect(Object.keys(f).sort()).toEqual(["launch-frame.html", "preview-frame.html"]);
    for (const [n, csp] of [["launch-frame.html", LAUNCH_CSP], ["preview-frame.html", PREVIEW_CSP]] as const) expect(f[n]).toContain(`<head><meta http-equiv="Content-Security-Policy" content="${metaPolicy(csp)}">`);
  });

  it("is the same file for the same build", () => { expect(packOneFile(input())).toBe(html); });

  it.each<[string, Map<string, Uint8Array | string>, RegExp]>([
    ["a chunk imports a file that was not built", change("assets/react-BBBBBBBB.js", (s) => `${s};import("./gone-ZZZZZZZZ.js")`), /react-BBBBBBBB\.js.*gone-ZZZZZZZZ\.js/],
    ["a chunk looks beside itself", change("assets/react-BBBBBBBB.js", (s) => `${s};new URL("v86-GGGGGGGG.wasm",import.meta.url)`), /react-BBBBBBBB\.js.*v86-GGGGGGGG\.wasm/],
    ["an address was not built", change("assets/react-BBBBBBBB.js", (s) => `${s};fetch("/assets/gone-ZZZZZZZZ.wasm")`), /react-BBBBBBBB\.js.*gone-ZZZZZZZZ\.wasm/],
    ["an address is glued into a longer text", change("assets/react-BBBBBBBB.js", (s) => `${s};fetch("https://x"+"?u=/assets/v86-GGGGGGGG.wasm")`), /react-BBBBBBBB\.js.*v86-GGGGGGGG\.wasm/],
    ["a file without a hash is glued into a longer text", (() => { const d = change("assets/react-BBBBBBBB.js", (s) => `${s};fetch("//x?u=/assets/plain.wasm")`); d.set("assets/plain.wasm", "x"); return d; })(), /react-BBBBBBBB\.js.*plain\.wasm/],
    ["a worker is split into chunks", change("assets/regex.worker-FFFFFFFF.js", (s) => `import"./shared-IIIIIIII.js";${s}`), /regex\.worker-FFFFFFFF\.js.*one file/],
    ["the page has no entry", change("index.html", (s) => s.replace(/<script type="module"[^>]*><\/script>/, "")), /entry/],
    ["the page still points at a file", change("index.html", (s) => s.replace("<title>", `<img src="/left.png"><title>`)), /left\.png/],
    ["a style names a missing file", change("assets/Chat-EEEEEEEE.css", (s) => s.replace("dot-L", "dut-L")), /dut-LLLLLLLL\.svg/],
    ["an isolated page has no head", change("launch-frame.html", () => "<p>"), /launch-frame\.html/],
    ["an isolated page is missing", (() => { const d = dist(); d.delete("preview-frame.html"); return d; })(), /preview-frame\.html/],
  ])("stops the build when %s", (_n, files, why) => { expect(() => packOneFile(input(files))).toThrow(why); });

  it("refuses a policy that could not hold inside a page", () => {
    expect(metaPolicy(LAUNCH_CSP)).not.toMatch(/sandbox|frame-ancestors/); expect(metaPolicy(LAUNCH_CSP)).toMatch(/^default-src 'none'/);
    expect(() => metaPolicy("script-src *")).toThrow(/default-src 'none'/); expect(() => metaPolicy(`default-src 'none'; img-src "`)).toThrow(/quote/);
  });
});

/* ------------------------------------------------------------- the code that runs inside the page */

// rebuilt from their own text, as in the page: a name borrowed from the module would only fail there
const alone = <T,>(f: T): T => new Function(`return ${String(f)}`)() as T; const oneFileRuntime = alone(oneFile.oneFileRuntime), oneFileWorker = alone(oneFile.oneFileWorker);

type Fetch = (u: unknown, i?: RequestInit) => Promise<Response>;
/** A browser window, as far as the runtime can tell. `made` maps each blob address to its bytes. */
function scope(net: Fetch) {
  const made = new Map<string, Blob>(); let n = 0; const workers: { url: string; options: unknown; sent: any[] }[] = [];
  class Worker { sent: any[] = []; constructor(public url: string, public options: unknown) { workers.push(this); } postMessage(m: unknown) { this.sent.push(m); } }
  class U extends URL { static override createObjectURL = (b: Blob) => { const u = `blob:null/${++n}`; made.set(u, b); return u; }; static override revokeObjectURL = (u: string) => { made.delete(u); }; }
  return { made, workers, s: { URL: U, Worker, fetch: vi.fn(net) } as any };
}
const enc = new TextEncoder();
const state = (o: Partial<OneFileState> = {}): OneFileState => ({
  version: "9.8.7", host: HOSTED, virtual: VIRTUAL, workerSource: "WORKER", alias: {}, frames: { "preview-frame.html": "<p>frame</p>" },
  files: new Map([["assets/a.wasm", new Blob(["AAAA"], { type: "application/wasm" })], ["assets/w.js", new Blob(["code"], { type: "text/javascript" })], ["tree-sitter/go.wasm", new Blob(["GO"], { type: "application/wasm" })]]),
  remote: { "linux/bzImage": [sha("kernel"), 6, "application/octet-stream"], "py/1/asm.mjs": [sha("mjs"), 3, "text/javascript"], "py/1/asm.wasm": [sha("wasm"), 4, "application/wasm"] }, ...o,
});
const serve = (m: Record<string, string>): Fetch => async (u) => { const b = m[String(u).replace(`${HOSTED}/`, "")]; return b === undefined ? new Response("no", { status: 404 }) : new Response(enc.encode(b)); };
const good = { "linux/bzImage": "kernel", "py/1/asm.mjs": "mjs", "py/1/asm.wasm": "wasm" };
const text = async (b: Blob | Response) => new TextDecoder().decode(await b.arrayBuffer());

describe("the one file's own file system", () => {
  it("gives an embedded file one address, and answers requests for it without the network", async () => {
    const { s, made } = scope(async () => { throw new Error("network"); }); const f = oneFileRuntime(s, state());
    expect(s.__OMNIFORGE_ONEFILE__).toBe(f); expect(f.version).toBe("9.8.7");
    const u = f.url("/assets/a.wasm"); expect(f.asset("a.wasm")).toBe(u); expect(await text(made.get(u)!)).toBe("AAAA");
    expect(f.url("/tree-sitter/")).toBe(`${VIRTUAL}tree-sitter/`);
    const r = await s.fetch(`${f.url("/tree-sitter/")}go.wasm`, { credentials: "same-origin" }); expect(r.headers.get("content-type")).toBe("application/wasm"); expect(r.headers.get("content-length")).toBe("2"); expect(await text(r)).toBe("GO");
    expect(f.frame("/preview-frame.html")).toBe("<p>frame</p>"); expect(() => f.frame("/x.html")).toThrow(/x\.html/);
  });

  it("downloads a large file once, checks it, and leaves every other request alone", async () => {
    const { s, made } = scope(serve(good)); const net = s.fetch; const f = oneFileRuntime(s, state());
    const [a, b] = await Promise.all([f.file("/linux/bzImage"), f.file("linux/bzImage")]); expect(a).toBe(b); expect(await text(made.get(a)!)).toBe("kernel");
    expect(await text(await s.fetch(new URL(f.url("/linux/bzImage"))))).toBe("kernel"); expect(net).toHaveBeenCalledTimes(1);
    expect(net.mock.calls[0]).toEqual([`${HOSTED}/linux/bzImage`, { credentials: "omit", referrerPolicy: "no-referrer" }]);
    await s.fetch("https://api.example/x", { method: "POST" }); expect(net.mock.calls[1]).toEqual(["https://api.example/x", { method: "POST" }]);
  });

  it.each<[string, Fetch, RegExp]>([
    ["changed", serve({ ...good, "linux/bzImage": "kernal" }), /not the file this edition was built with.*Nothing was run/],
    ["shorter", serve({ ...good, "linux/bzImage": "kern" }), /not the file this edition was built with/],
    ["longer", serve({ ...good, "linux/bzImage": "kernel and more" }), /not the file this edition was built with/],
    ["gone", serve({}), /HTTP 404.*newer/],
    ["out of reach", async () => { throw new TypeError("Failed to fetch"); }, /needs a connection/],
  ])("refuses a file that is %s, and tries again when asked again", async (_n, bad, why) => {
    let net = bad; const { s, made } = scope((u, i) => net(u, i)); const f = oneFileRuntime(s, state());
    await expect(f.file("/linux/bzImage")).rejects.toThrow(why); await expect(s.fetch(f.url("/linux/bzImage"))).rejects.toThrow(why); expect(made.size).toBe(0);
    net = serve(good); expect(await text(made.get(await f.file("/linux/bzImage"))!)).toBe("kernel");
  });
  it("never asks the network for a file it has no checksum for", async () => {
    const { s } = scope(serve({ "linux/other": "x" })); const net = s.fetch; const f = oneFileRuntime(s, state());
    await expect(f.file("/linux/other")).rejects.toThrow(/linux\/other/); await expect(f.file("/constructor")).rejects.toThrow(/constructor/); expect(net).not.toHaveBeenCalled();
  });
  it("checks files where the browser offers no crypto.subtle (a page from plain http)", async () => {
    const real = Object.getOwnPropertyDescriptor(globalThis, "crypto")!; vi.stubGlobal("crypto", {});
    try {
      for (const n of [0, 1, 55, 56, 63, 64, 65, 1000]) { const b = noise(n + 1).toString("latin1").slice(0, n).replace(/[^\x00-\x7f]/g, "x"); const { s } = scope(serve({ f: b })); const f = oneFileRuntime(s, state({ remote: { f: [sha(b), n, "x/y"] } })); await expect(f.file("f")).resolves.toMatch(/^blob:/); const bad = oneFileRuntime(scope(serve({ f: b })).s, state({ remote: { f: [sha(`${b}!`), n, "x/y"] } })); await expect(bad.file("f")).rejects.toThrow(/built with/); }
    } finally { Object.defineProperty(globalThis, "crypto", real); }
  });
  it("lets a module that builds addresses from its folder find the files beside it (Pyodide)", async () => {
    const { s, made } = scope(serve(good)); const f = oneFileRuntime(s, state());
    const dir = await f.folder("/py/1/", "asm.mjs"); expect(dir.endsWith("/")).toBe(true);
    expect(await text(made.get(`${dir}asm.mjs`.split("#")[0]!)!)).toBe("mjs"); // import() drops the fragment
    expect(await text(await s.fetch(new URL(`${dir}asm.wasm`)))).toBe("wasm");
  });
  it("stops waiting when the caller gives up", async () => {
    const { s } = scope(serve(good)); const f = oneFileRuntime(s, state());
    await expect(s.fetch(f.url("/linux/bzImage"), { signal: AbortSignal.abort() })).rejects.toThrow(/abort/i);
  });
});

describe("workers in the one file", () => {
  it("starts a module worker through a plain one that is handed the code and the files", async () => {
    const { s, made, workers } = scope(serve(good)); const f = oneFileRuntime(s, state()); const kernel = await f.file("linux/bzImage");
    const w = new s.Worker(new URL(f.asset("w.js"), "blob:null/0"), { type: "module", name: "regex" }); expect(w).toBeInstanceOf(s.Worker);
    expect(await text(made.get(workers[0]!.url)!)).toBe("WORKER"); expect(workers[0]!.options).toEqual({ name: "regex" });
    const m = workers[0]!.sent[0]; expect(await text(m.code)).toBe("code"); expect(m.state.files.has("linux/bzImage")).toBe(true); expect(m.state.alias[kernel]).toBe("linux/bzImage"); expect(() => structuredClone({ ...m.state, files: null })).not.toThrow();
  });
  it("does the same for a module worker a library builds itself, and leaves classic ones alone", () => {
    const { s, workers } = scope(serve(good)); oneFileRuntime(s, state());
    const u = s.URL.createObjectURL(new Blob(["x"], { type: "text/javascript" })); new s.Worker(u, { type: "module" }); s.URL.revokeObjectURL(u); expect(workers[0]!.url).not.toBe(u);
    const c = s.URL.createObjectURL(new Blob(["y"], { type: "text/javascript" })); new s.Worker(c); expect(workers[1]!.url).toBe(c); expect(workers[1]!.sent).toEqual([]);
  });
  it("inside the worker: the files are there, and messages that came early arrive once, in order, after the code is ready", async () => {
    const t = new EventTarget() as any; const { s, made } = scope(async () => { throw new Error("network"); }); Object.assign(t, s, { Worker: undefined, importScripts: () => {} }); const got: unknown[] = [];
    let ready!: () => void; const loaded: string[] = [];
    oneFileWorker(t, oneFileRuntime, (u: string) => { loaded.push(u); expect(() => t.importScripts("data:text/javascript,")).toThrow(TypeError); /* as in a module worker: Pyodide refuses to run in any other */ t.addEventListener("message", (e: MessageEvent) => got.push(e.data)); return new Promise<void>((r) => (ready = r)); });
    const send = (data: unknown) => t.dispatchEvent(new MessageEvent("message", { data }));
    send({ code: new Blob(["worker code"], { type: "text/javascript" }), state: state({ alias: { "blob:null/parent": "assets/a.wasm" } }) }); send("one"); send("two"); expect(got).toEqual([]);
    ready(); await new Promise((r) => setTimeout(r, 0)); expect(got).toEqual(["one", "two"]); send("three"); expect(got).toEqual(["one", "two", "three"]);
    expect(await text(made.get(loaded[0]!)!)).toBe("worker code"); expect(await text(await t.fetch("blob:null/parent"))).toBe("AAAA"); // an address the page made
  });
});

describe("opening the file", () => {
  /** Runs the packed page's own script on a page made of its own blocks. */
  async function open(html: string, over: Record<string, unknown> = {}) {
    const { s, made } = scope(async () => { throw new Error("network"); }); const added: any[] = []; const said = { textContent: "" };
    const els = blocks(html).map((b) => ({ dataset: { [b.kind]: b.name, type: b.type }, textContent: new RegExp(`data-${b.kind}="${b.name}"[^>]*>([^<]*)<`).exec(html)![1]!, removed: false, remove() { this.removed = true; } }));
    const doc = { getElementById: (id: string) => (id === "omniforge-onefile" ? { textContent: JSON.stringify(info(html)) } : id === "omniforge-opening" ? said : null), querySelectorAll: () => els, createElement: () => ({}), head: { append: (e: any) => added.push(e) } };
    Object.assign(s, { document: doc, HTMLScriptElement: { supports: () => true }, DecompressionStream: (globalThis as any).DecompressionStream, ...over });
    const boot = /<script>(\(async function oneFileBoot[\s\S]*?)<\/script>\s*<\/body>/.exec(html)![1]!; await new Function("window", `return ${boot}`)(s); return { s, made, added, els, said };
  }
  it("puts every chunk in the import map before the app starts, and starts it", async () => {
    const { s, made, added, els } = await open(packOneFile(input()));
    expect(added.map((e) => e.type)).toEqual(["importmap", "module"]); const { imports } = JSON.parse(added[0].textContent) as { imports: Record<string, string> };
    expect(added[1].textContent).toBe(`import "omniforge/index-AAAAAAAA.js";`); expect(els.every((e) => e.removed)).toBe(true);
    const seen = new Set<string>(); const walk = async (n: string) => { if (seen.has(n)) return; seen.add(n); const b = made.get(imports[n]!)!; expect(b, n).toBeDefined(); expect(b.type).toContain("javascript"); for (const m of (await text(b)).matchAll(/["'](omniforge\/[^"']+)["']/g)) await walk(m[1]!); };
    await walk("omniforge/index-AAAAAAAA.js"); expect(seen.size).toBe(4); // the whole graph resolves
    expect(await text(await s.fetch(`${VIRTUAL}tree-sitter/tree-sitter-go.wasm`))).toBe(Buffer.from("0061736d02", "hex").toString());
  });
  it("says what is missing on a browser that is too old, instead of an empty page", async () => {
    const { said, added } = await open(packOneFile(input()), { HTMLScriptElement: {} }); expect(said.textContent).toMatch(/newer browser/); expect(added).toEqual([]);
  });
});
