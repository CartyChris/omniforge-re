/**
 * The single-file finalizer with REAL tools: wabt 1.0.39 assembles the WAT and TypeScript's transpileModule stands in for the
 * browser's esbuild (both are pure transforms with the same contract: throw with a 1-based line/column on a syntax error).
 * The produced loader is executed in Node, so the assertions are on what WebAssembly actually computes.
 */
import { createRequire } from "node:module";
import { beforeAll, describe, expect, it, vi } from "vitest";
import ts from "typescript";
import {
  applyFinalized, buildHtmlDocument, CONSOLE_BRIDGE, finalizeSingleFile, formatIssue, needsFinalize, scanSingleFile, wasmBytesFromStored, watToWasm, WatError,
  type SingleFileTools, type WabtModule,
} from "../src/index.js";

const req = createRequire(import.meta.url);
let wabt: WabtModule; let tools: SingleFileTools;
beforeAll(async () => {
  wabt = await req("wabt")();
  tools = {
    assembleWat: (text, name) => watToWasm(wabt, text, name),
    transpileTs: (code, o) => {
      const r = ts.transpileModule(code, { fileName: o.name, compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext }, reportDiagnostics: true });
      const d = r.diagnostics?.find((x) => x.category === ts.DiagnosticCategory.Error);
      if (d) { const pos = d.file!.getLineAndCharacterOfPosition(d.start!); throw Object.assign(new Error(ts.flattenDiagnosticMessageText(d.messageText, "\n")), { line: pos.line + 1, column: pos.character + 1 }); }
      return r.outputText;
    },
  };
});

const ADD_WAT = `
  (module
    (func (export "add") (param $a i32) (param $b i32) (result i32)
      local.get $a
      local.get $b
      i32.add))
`;
const page = (wat: string, ts = 'const m = await __wasm.load("math");\n  const add = m.exports.add as (a: number, b: number) => number;\n  document.getElementById("out")!.textContent = `2 + 3 = ${add(2, 3)}`;') => `<!doctype html>
<html><head><meta charset="utf-8"><title>Add</title></head>
<body>
<output id="out">...</output>
<script type="text/wat" data-module="math">${wat}</script>
<script type="module" lang="ts">
  ${ts}
</script>
</body></html>`;

/** run the injected loader the way a browser would (a window with fetch, atob, WebAssembly) */
function runLoader(html: string, fetch: (u: unknown) => Promise<Response> = async () => { throw new Error("network") }) {
  const loader = /<script data-omniforge-loader>([\s\S]*?)<\/script>/.exec(html)?.[1];
  if (!loader) throw new Error("no loader in the page");
  const win: Record<string, unknown> & { __wasm?: any } = { fetch };
  new Function("window", "location", loader)(win, { href: "https://preview.invalid/pages/index.html" });
  return win;
}
const AsyncFunction = (async () => undefined).constructor as new (...a: string[]) => (...v: unknown[]) => Promise<unknown>;
const moduleScripts = (html: string) => [...html.matchAll(/<script type="module">([\s\S]*?)<\/script>/g)].map((m) => m[1]!);

describe("finalizeSingleFile", () => {
  it("assembles a text/wat block into an inlined module and turns the TypeScript block into JavaScript that computes with it", async () => {
    const html = page(ADD_WAT);
    expect(needsFinalize(scanSingleFile(html))).toBe(true);
    const r = await finalizeSingleFile(html, { tools });
    expect(r.errors).toEqual([]);
    expect(r.report.wat).toEqual([{ name: "math", bytes: expect.any(Number) }]);
    expect(r.report.ts).toBe(1);
    // the loader sits right after <meta charset>, the WAT source stays (inert) and the TS block is gone
    expect(r.html).toMatch(/<meta charset="utf-8"><script data-omniforge-loader>/);
    expect(r.html).toContain('<script type="text/wat" data-module="math">');
    expect(r.html).not.toContain('lang="ts"');
    const [glue] = moduleScripts(r.html);
    expect(glue).toContain("TypeScript transpiled to JavaScript");
    expect(glue).not.toMatch(/as \(a: number/);

    const win = runLoader(r.html);
    // small import-free modules are instantiated synchronously, so __wasm.math is there before any page script runs
    expect(win.__wasm.math.exports.add(2, 3)).toBe(5);
    await expect(win.__wasm.ready).resolves.toBe(win.__wasm);
    const out = { textContent: "" };
    await new AsyncFunction("__wasm", "document", glue!)(win.__wasm, { getElementById: (id: string) => (id === "out" ? out : null) });
    expect(out.textContent).toBe("2 + 3 = 5");
  });

  it("reports a WAT error at its line in the page, and the loader rejects with the assembler's message", async () => {
    const html = page(ADD_WAT.replace("i32.add", "i32.addd"));
    const r = await finalizeSingleFile(html, { tools });
    expect(r.errors).toHaveLength(1);
    const [e] = r.errors;
    const lineInPage = html.split("\n").findIndex((l) => l.includes("i32.addd")) + 1;
    expect(e).toMatchObject({ kind: "wat", module: "math", file: "index.html", line: lineInPage });
    expect(e!.message).toMatch(/unexpected token "?i32\.addd/);
    expect(formatIssue(e!)).toMatch(new RegExp(`^index\\.html:${lineInPage}:\\d+ — WAT module “math”: unexpected token`));
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const win = runLoader(r.html);
    // reported on the page's console, which the Live Preview shows
    expect(logged).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`^WAT module "math" did not assemble \\(index\\.html line ${lineInPage}:`)));
    logged.mockRestore();
    await expect(win.__wasm.load("math")).rejects.toThrow(/did not assemble \(index\.html line \d+:\d+\): unexpected token/);
    await expect(win.__wasm.ready).rejects.toThrow(/did not assemble/);
    expect(win.__wasm.math).toBeUndefined();
  });

  it("reports a validation error (wrong result type) from wabt with its position", async () => {
    const r = await finalizeSingleFile(page(ADD_WAT.replace("(result i32)", "(result i64)")), { tools });
    expect(r.errors[0]).toMatchObject({ kind: "wat", module: "math" });
    expect(r.errors[0]!.message).toMatch(/type mismatch/);
    expect(r.errors[0]!.line).toBeGreaterThan(4);
  });

  it("reports a TypeScript syntax error at its line and keeps the page running (the block logs the error instead)", async () => {
    const html = page(ADD_WAT, "const n: number = ;");
    const r = await finalizeSingleFile(html, { tools });
    const lineInPage = html.split("\n").findIndex((l) => l.includes("const n: number = ;")) + 1;
    expect(r.errors).toEqual([expect.objectContaining({ kind: "ts", file: "index.html", line: lineInPage, message: "Expression expected." })]);
    expect(r.html).toContain('console.error("TypeScript in index.html did not transpile: Expression expected.")');
    expect(runLoader(r.html).__wasm.math.exports.add(40, 2)).toBe(42); // the WAT half still works
  });

  it("explains missing imports and instantiates with them", async () => {
    const wat = `(module (import "env" "log" (func $log (param i32))) (func (export "run") (call $log (i32.const 7))))`;
    const r = await finalizeSingleFile(page(wat, "export {};"), { tools });
    expect(r.errors).toEqual([]);
    const win = runLoader(r.html);
    expect(win.__wasm.math).toBeUndefined(); // needs imports: not auto-instantiated
    await expect(win.__wasm.load("math")).rejects.toThrow(/imports env\.log: pass them/);
    const seen: number[] = [];
    const inst = await win.__wasm.load("math", { env: { log: (x: number) => seen.push(x) } });
    inst.exports.run();
    expect(seen).toEqual([7]);
    await expect(win.__wasm.ready).resolves.toBeTruthy();
  });

  it("rejects reserved and duplicate module names", async () => {
    const html = `<html><head></head><body><script type="text/wat" data-module="load">(module)</script><script type="text/wat" id="a">(module)</script><script type="text/wat" data-module="a">(module)</script></body></html>`;
    const r = await finalizeSingleFile(html, { tools });
    expect(r.errors.map((e) => e.message)).toEqual([expect.stringMatching(/"load" is reserved/), expect.stringMatching(/two WAT modules are named "a"/)]);
    expect(r.report.wat.map((w) => w.name)).toEqual(["a"]);
  });

  it("inlines a .wasm the page fetches when it is among the files (data: URL, base64 or binary string) and serves it to fetch()", async () => {
    const bytes = watToWasm(wabt, ADD_WAT);
    const b64 = Buffer.from(bytes).toString("base64");
    const html = `<!doctype html><html><head><meta charset="utf-8"></head><body><script type="module">
const { instance } = await WebAssembly.instantiateStreaming(fetch("./app.wasm"));
document.title = String(instance.exports.add(20, 22));
</script></body></html>`;
    for (const stored of [`data:application/wasm;base64,${b64}`, b64, Buffer.from(bytes).toString("latin1")]) {
      expect(scanSingleFile(html, { files: { "app.wasm": stored } }).wasm).toEqual([{ path: "app.wasm", ref: "./app.wasm", available: true }]);
      const r = await finalizeSingleFile(html, { files: { "index.html": html, "app.wasm": stored }, tools });
      expect(r.errors).toEqual([]);
      expect(r.report.wasm).toEqual([{ path: "app.wasm", bytes: bytes.length }]);
      const passthrough: unknown[] = [];
      const win = runLoader(r.html, async (u) => { passthrough.push(u); return new Response("x"); }) as { fetch: (u: string) => Promise<Response> };
      const { instance } = await WebAssembly.instantiateStreaming(win.fetch("./app.wasm?v=1"));
      expect((instance.exports.add as (a: number, b: number) => number)(20, 22)).toBe(42);
      await win.fetch("https://example.com/data.json"); // anything else goes to the real fetch
      expect(passthrough).toEqual(["https://example.com/data.json"]);
    }
  });

  it("inlines an attached .wasm (user upload) and says plainly when one is missing or damaged", async () => {
    const html = `<html><head></head><body><script>WebAssembly.instantiateStreaming(fetch("target/wasm32-unknown-unknown/release/app.wasm"))</script></body></html>`;
    const missing = await finalizeSingleFile(html, { tools });
    expect(missing.errors).toEqual([expect.objectContaining({ kind: "wasm", missing: "target/wasm32-unknown-unknown/release/app.wasm", message: expect.stringMatching(/not among the files: build it, then attach the \.wasm/) })]);
    expect(missing.html).not.toContain("data-omniforge-loader");
    // binary text that went through a UTF-8 decode is damaged: the finalizer must not inline garbage
    const damaged = await finalizeSingleFile(html, { files: { "target/wasm32-unknown-unknown/release/app.wasm": "\u0000asm\u0001\u0000\u0000\u0000��" }, tools });
    expect(damaged.errors[0]!.message).toMatch(/not a WebAssembly module/);
    const attached = await finalizeSingleFile(html, { attachments: { "app.wasm": watToWasm(wabt, ADD_WAT) }, tools });
    expect(attached.errors).toEqual([]);
    expect(attached.html).toContain('"target/wasm32-unknown-unknown/release/app.wasm":"AGFzbQ');
    // finalizing the finalized (downloaded) file again keeps the inlined module even without the attachment
    const again = await finalizeSingleFile(attached.html, { tools });
    expect(again.errors).toEqual([]);
    expect(again.html.match(/data-omniforge-loader/g)).toHaveLength(1);
    expect(again.report.wasm).toEqual([{ path: "target/wasm32-unknown-unknown/release/app.wasm", bytes: expect.any(Number) }]);
  });

  it("transpiles a TypeScript entry file and the TypeScript modules it imports, and the preview document resolves them", async () => {
    const html = `<!doctype html><html><head><meta charset="utf-8"></head><body><p id="o"></p><script type="module" src="main.ts"></script></body></html>`;
    const files = {
      "index.html": html,
      "main.ts": `import { twice } from "./util.js";\nconst o = document.getElementById("o") as HTMLParagraphElement;\no.textContent = String(twice(21));\n`,
      "util.ts": `export const twice = (n: number): number => n * 2;\n`,
    };
    const r = await finalizeSingleFile(html, { files, tools });
    expect(r.errors).toEqual([]);
    expect(Object.keys(r.files)).toEqual(["util.ts"]);
    expect(r.files["util.ts"]).toContain("export const twice = (n) => n * 2;");
    expect(r.html).not.toContain('src="main.ts"');
    const doc = buildHtmlDocument(applyFinalized(Object.entries(files).map(([path, content]) => ({ path, content })), "index.html", r));
    const map = JSON.parse(/<script type="importmap">(.*?)<\/script>/.exec(doc)![1]!) as { imports: Record<string, string> };
    const util = map.imports["@omniforge-preview/util.ts"]!;
    expect(Buffer.from(util.split(",")[1]!, "base64").toString()).toContain("export const twice = (n) => n * 2;");
    expect(doc).toContain('from "@omniforge-preview/util.ts"');
  });

  it("leaves a page without WAT, TypeScript or .wasm untouched", async () => {
    const html = `<html><body><script>console.log(1)</script></body></html>`;
    expect(needsFinalize(scanSingleFile(html))).toBe(false);
    const r = await finalizeSingleFile(html, { tools });
    expect(r).toMatchObject({ html, changed: false, errors: [] });
  });

  it("a downloadable document has no preview console bridge", () => {
    const html = `<!doctype html><html><head></head><body>hi</body></html>`;
    expect(buildHtmlDocument({ "index.html": html })).toContain(CONSOLE_BRIDGE);
    expect(buildHtmlDocument({ "index.html": html }, undefined, { consoleBridge: false })).not.toContain(CONSOLE_BRIDGE);
  });
});

describe("wasmBytesFromStored / watToWasm", () => {
  it("decodes the ways a workspace can hold a .wasm and rejects text that is not one", () => {
    const bytes = watToWasm(wabt, ADD_WAT);
    const b64 = Buffer.from(bytes).toString("base64");
    expect(wasmBytesFromStored(`data:application/wasm;base64,${b64}`)).toEqual(bytes);
    expect(wasmBytesFromStored(`data:application/octet-stream;base64,${b64.replace(/(.{20})/g, "$1\n")}`)).toEqual(bytes);
    expect(wasmBytesFromStored(b64)).toEqual(bytes);
    expect(wasmBytesFromStored(Buffer.from(bytes).toString("latin1"))).toEqual(bytes);
    expect(wasmBytesFromStored("hello")).toBeNull();
    expect(wasmBytesFromStored(Buffer.from("not wasm").toString("base64"))).toBeNull();
  });
  it("throws WatError with the line and column inside the text", () => {
    try { watToWasm(wabt, "(module\n  (func (result i32)\n    i32.const x))"); throw new Error("assembled"); }
    catch (e) { expect(e).toBeInstanceOf(WatError); expect(e).toMatchObject({ line: 3, column: expect.any(Number) }); }
  });
});
