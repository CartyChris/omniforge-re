/**
 * The app's single-file pipeline with the SAME engines the browser loads: wabt 1.0.39 and esbuild-wasm 0.28 (its Node build here,
 * the worker build in the app; both run the same esbuild `transform`). The produced page is executed to check the result.
 */
import { createRequire } from "node:module";
import { beforeAll, describe, expect, it } from "vitest";
import { CONSOLE_BRIDGE, watToWasm, type GeneratedFile, type SingleFileTools, type WabtModule } from "@omniforge/core";
import { esbuildTranspiler, finalizePage, htmlEntry, singleFileDocument } from "./singlefile";

const req = createRequire(import.meta.url);
let tools: SingleFileTools;
beforeAll(async () => {
  const wabt = (await req("wabt")()) as WabtModule;
  const esbuild = req("esbuild-wasm") as { transform: Parameters<typeof esbuildTranspiler>[0] };
  tools = { assembleWat: (t, n) => watToWasm(wabt, t, n), transpileTs: esbuildTranspiler(esbuild.transform) };
});

const PAGE = `<!doctype html>
<html><head><meta charset="utf-8"><title>Sum</title></head>
<body>
<p id="out">computing</p>
<script type="text/wat" data-module="math">
  (module
    (func (export "add") (param $a i32) (param $b i32) (result i32)
      (i32.add (local.get $a) (local.get $b))))
</script>
<script type="module" lang="ts">
  interface Exports { add(a: number, b: number): number }
  const m = await __wasm.load("math");
  const { add } = m.exports as unknown as Exports;
  document.getElementById("out")!.textContent = \`2 + 3 = \${add(2, 3)}\`;
</script>
</body></html>`;
const files = (html: string, extra: Record<string, string> = {}): GeneratedFile[] => Object.entries({ "index.html": html, ...extra }).map(([path, content]) => ({ path, content, lang: path.split(".").pop()! }));

/** execute a finished document's loader and module scripts against a minimal DOM */
async function run(doc: string) {
  const win: Record<string, unknown> & { __wasm?: { load(n: string): Promise<WebAssembly.Instance> } } = { fetch: async () => { throw new Error("offline"); } };
  const loader = /<script data-omniforge-loader>([\s\S]*?)<\/script>/.exec(doc)![1]!;
  new Function("window", "location", loader)(win, { href: "https://preview.invalid/" });
  const out = { textContent: "" };
  const AsyncFunction = (async () => undefined).constructor as new (...a: string[]) => (...v: unknown[]) => Promise<unknown>;
  for (const m of doc.matchAll(/<script type="module">([\s\S]*?)<\/script>/g)) await new AsyncFunction("__wasm", "document", m[1]!)(win.__wasm, { getElementById: () => out });
  return out.textContent;
}

describe("finalizePage + singleFileDocument (browser engines)", () => {
  it("turns WAT + TypeScript into a page that computes 2 + 3 with WebAssembly, for preview and download", async () => {
    const list = files(PAGE);
    const page = await finalizePage(list, {}, tools);
    expect(page?.result?.errors).toEqual([]);
    expect(page?.result?.report.wat).toEqual([{ name: "math", bytes: expect.any(Number) }]);
    const preview = singleFileDocument(list, page);
    expect(preview).toContain(CONSOLE_BRIDGE);
    expect(preview).not.toContain('lang="ts"');
    const download = singleFileDocument(list, page, { consoleBridge: false });
    expect(download).not.toContain(CONSOLE_BRIDGE);
    expect(await run(download)).toBe("2 + 3 = 5");
  });

  it("maps an esbuild syntax error to its line in the page", async () => {
    const html = PAGE.replace("const { add }", "const { add } = ;\n  const _x");
    const page = await finalizePage(files(html), {}, tools);
    const line = html.split("\n").findIndex((l) => l.includes("const { add } = ;")) + 1;
    expect(page?.result?.errors).toEqual([expect.objectContaining({ kind: "ts", file: "index.html", line, column: expect.any(Number), message: expect.stringMatching(/^Unexpected/) })]);
  });

  it("leaves ordinary pages to the synchronous path and inlines an attached .wasm", async () => {
    const plain = await finalizePage(files("<html><body><script>1</script></body></html>"), {}, tools);
    expect(plain).toMatchObject({ entry: "index.html", result: null });
    const html = `<html><head></head><body><script type="module">const { instance } = await WebAssembly.instantiateStreaming(fetch("main.wasm")); document.getElementById("o").textContent = String(instance.exports.add(40, 2));</script></body></html>`;
    const missing = await finalizePage(files(html), {}, tools);
    expect(missing?.result?.errors[0]).toMatchObject({ kind: "wasm", missing: "main.wasm" });
    const wasm = watToWasm((await req("wabt")()) as WabtModule, `(module (func (export "add") (param i32 i32) (result i32) (i32.add (local.get 0) (local.get 1))))`);
    const page = await finalizePage(files(html), { "main.wasm": wasm }, tools);
    expect(page?.result?.errors).toEqual([]);
    const win: Record<string, unknown> = { fetch: async () => { throw new Error("network") } };
    const doc = singleFileDocument(files(html), page, { consoleBridge: false });
    new Function("window", "location", /<script data-omniforge-loader>([\s\S]*?)<\/script>/.exec(doc)![1]!)(win, { href: "file:///tmp/app.html" });
    const { instance } = await WebAssembly.instantiateStreaming((win.fetch as (u: string) => Promise<Response>)("main.wasm"));
    expect((instance.exports.add as (a: number, b: number) => number)(40, 2)).toBe(42);
    expect(htmlEntry(files(html, { "about.html": "<p>" }))?.path).toBe("index.html");
  });
});
