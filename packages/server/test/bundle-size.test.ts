import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
// @ts-expect-error plain ESM script shared with CI
import { overBudget, startup } from "../../../scripts/check-bundle.mjs";

const made: string[] = [];
afterEach(() => { for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });
/** A dist folder shaped like Vite's; `html` is the head of its index.html. */
function dist(html: string, files: Record<string, string>): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "dist-")); made.push(d); fs.mkdirSync(path.join(d, "assets"));
  fs.writeFileSync(path.join(d, "index.html"), `<!doctype html><html><head>${html}</head><body></body></html>`);
  for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(d, "assets", f), text);
  return d;
}
const ENTRY = '<script src="/theme-init.js"></script><script type="module" crossorigin src="/assets/index-a1.js"></script>';
const names = (d: string): string[] => startup(d).files.map((f: { file: string }) => path.basename(f.file)).sort();
const check = (d: string) => spawnSync(process.execPath, [fileURLToPath(new URL("../../../scripts/check-bundle.mjs", import.meta.url)), d], { encoding: "utf8", env: { ...process.env, GITHUB_ACTIONS: "" } });

describe("startup size", () => {
  it("follows static imports, also of imported files, and leaves out what is loaded on demand", () => {
    const d = dist(ENTRY, {
      "index-a1.js": 'const m=["assets/page-d4.js"];import{r as e,j as $}from"./react-b2.js";import"./side-c3.js";const p=()=>import("./page-d4.js");',
      "react-b2.js": 'import*as x from"./deep-e5.js";export{x as r};', "side-c3.js": "1;", "deep-e5.js": "export const a=1;", "page-d4.js": "x".repeat(500),
    });
    expect(names(d)).toEqual(["deep-e5.js", "index-a1.js", "react-b2.js", "side-c3.js"]);
  });
  it("counts bytes of the entry and of everything loaded with it", () => {
    const d = dist(`${ENTRY}<link rel="stylesheet" href="/assets/a.css"><link rel="modulepreload" crossorigin href="/assets/pre-f6.js">`, { "index-a1.js": "é".repeat(10), "pre-f6.js": "x".repeat(7) });
    const s = startup(d);
    expect([s.entry.bytes, s.total.bytes]).toEqual([20, 27]);
  });
  it("does not take code in the app's own strings for its imports", () => {
    const d = dist(ENTRY, { "index-a1.js": 'const t=`import App from"./App.js";`;' });
    expect(names(d)).toEqual(["index-a1.js"]);
  });
  it("refuses a folder it cannot measure", () => {
    expect(() => startup(dist("", {}))).toThrow(/names no module script/);
    expect(() => startup(dist(ENTRY, {}))).toThrow(/index-a1\.js, which does not exist/);
  });
  it("reports each budget that is exceeded, and nothing at the limit", () => {
    const budget = { entry: 900_000, startup: 1_250_000 }; const size = (e: number, t: number) => ({ entry: { bytes: e }, total: { bytes: t } });
    expect(overBudget(size(900_000, 1_250_000), budget)).toEqual([]);
    expect(overBudget(size(901_000, 1_000_000), budget)).toEqual(["the entry script is 901 kB, over the budget of 900 kB"]);
    expect(overBudget(size(700_000, 5_000_000), budget)).toEqual(["the entry script with its static imports is 5,000 kB, over the budget of 1,250 kB"]);
  });
  it("the command prints the sizes, and fails on a large entry or one it cannot measure", () => {
    const ok = check(dist(ENTRY, { "index-a1.js": "x".repeat(50_000) }));
    expect(ok.status).toBe(0); expect(ok.stdout).toContain("entry 50 kB");
    const big = check(dist(ENTRY, { "index-a1.js": "x".repeat(1_341_000) }));
    expect(big.status).toBe(1); expect(big.stderr).toContain("the entry script is 1,341 kB, over the budget of 900 kB");
    expect(check(dist("", {})).status).toBe(1);
  });
});
