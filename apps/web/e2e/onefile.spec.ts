import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { expect, test, type Page } from "./test";
import { noErrors, prepare } from "./helpers";

/*
 * omniforge-full.html (scripts/one-file.mjs): the whole web app as one file, opened straight from disk. The first tests have no network
 * at all: whatever a section needs to open and do its basic work must be inside the file. In the later ones the hosted app's address is
 * answered from this build, which is what the file was packed from, so the large engines run and their checksums are really compared.
 */
const DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../dist"); const FILE = path.join(DIST, "omniforge-full.html");
const HOSTED = "https://omniforge-re.vercel.app";
const at = (route: string) => `${pathToFileURL(FILE).href}#${route}`;
const NAV = [...fs.readFileSync(path.resolve(DIST, "../src/nav.ts"), "utf8").matchAll(/\{ id: "([^"]+)", to: "([^"]+)", label: "([^"]+)"/g)].map((m) => ({ id: m[1]!, to: m[2]!, label: m[3]! }));
const HEADING: Record<string, string | RegExp> = { dashboard: /Understand any app/, connect: "Connect everything" };

/** Opens the file with every request refused and written down, except those `answer` takes. */
async function offline(page: Page, answer: (path: string) => Buffer | null = () => null) {
  const asked: string[] = [], failed: string[] = [];
  page.on("requestfailed", (r) => { if (r.url().startsWith("file:")) failed.push(r.url()); });
  await page.context().route(/^(https?|wss?):/, (route) => {
    const u = route.request().url(); const body = u.startsWith(`${HOSTED}/`) ? answer(decodeURIComponent(new URL(u).pathname.slice(1))) : null; asked.push(u);
    return body ? route.fulfill({ status: 200, headers: { "access-control-allow-origin": "*", "content-type": "application/octet-stream" }, body }) : route.abort();
  });
  const errors = await prepare(page, {}, true); return { asked, failed, errors };
}
const fromBuild = (p: string) => { const f = path.resolve(DIST, p); return f.startsWith(DIST + path.sep) && fs.existsSync(f) ? fs.readFileSync(f) : null; };
const out = (page: Page) => page.getByTestId("runner-output");
async function run(page: Page, name: string, code: string) {
  await page.getByTestId("runner-open").setInputFiles([{ name, mimeType: "text/plain", buffer: Buffer.from(code) }]);
  await page.getByTestId("runner-run").click(); await expect(page.getByTestId("runner-run")).toBeVisible({ timeout: 180_000 });
}

test.beforeAll(() => { console.log(`[one file] ${(fs.statSync(FILE).size / 1048576).toFixed(1)} MB`); });

test("from disk, with no network: every section opens and asks for nothing", async ({ page }) => {
  test.setTimeout(300_000); expect(NAV.length).toBeGreaterThan(20);
  const { asked, failed, errors } = await offline(page);
  const t = Date.now(); await page.goto(at("/")); await expect(page.getByRole("heading", { name: HEADING.dashboard })).toBeVisible({ timeout: 60_000 }); console.log(`[one file] first page after ${Date.now() - t} ms`);
  for (const n of NAV) await test.step(n.label, async () => {
    await page.evaluate((to) => { location.hash = `#${to}`; }, n.to);
    if (n.id === "workspace") await expect(page.getByRole("tablist", { name: "Panels" })).toBeVisible({ timeout: 30_000 });
    else await expect(page.getByRole("heading", { level: 1, name: HEADING[n.id] ?? n.label }).first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("page-error")).toHaveCount(0);
  });
  await page.waitForTimeout(1000); // a late request would still be on its way
  expect(asked, "requests to the network").toEqual([]); expect(failed, "requests for files beside the page").toEqual([]); noErrors(errors);
});

test("from disk, with no network: it says what it is, and keeps its settings over a reload", async ({ page }) => {
  const { asked, errors } = await offline(page); await page.goto(at("/settings"));
  await expect(page.getByTestId("one-file-banner")).toContainText(/One-file edition, built from version \d+\.\d+\.\d+/); await expect(page.getByTestId("onefile-download")).toHaveAttribute("href", `${HOSTED}/omniforge-full.html`);
  await page.evaluate(() => document.fonts.ready); expect(await page.evaluate(() => [...document.fonts].some((f) => f.family.includes("Inter Variable") && f.status === "loaded")), "the app's own font").toBe(true);
  await page.getByRole("tab", { name: "Privacy & security" }).click(); const local = page.getByRole("switch", { name: /Local-only mode/ }); const was = await local.getAttribute("aria-checked"); await local.click(); await expect(local).not.toHaveAttribute("aria-checked", was!);
  const stored = () => page.evaluate(() => { const s = localStorage.getItem("omniforge.settings"); return s ? (JSON.parse(s) as { localOnly?: boolean }).localOnly : `no settings among ${localStorage.length} stored values`; }); expect(await stored(), "stored").toBe(was === "false");
  await page.reload(); expect(await stored(), "still stored after the reload").toBe(was === "false"); await page.getByRole("tab", { name: "Privacy & security" }).click(); await expect(page.getByRole("switch", { name: /Local-only mode/ })).not.toHaveAttribute("aria-checked", was!);
  expect(asked).toEqual([]); noErrors(errors);
});

test("from disk, with no network: a ZIP is analysed in a worker, with the grammars that are inside the file", async ({ page }) => {
  test.setTimeout(180_000); const { asked, errors } = await offline(page); await page.goto(at("/analyze"));
  const { zipSync, strToU8 } = await import("fflate");
  const zip = zipSync({ "shop/main.py": strToU8('from fastapi import FastAPI\napp = FastAPI()\n@app.get("/users/{id}")\ndef get_user(id: int):\n    return 1\n'), "shop/srv.go": strToU8('package main\nfunc main() { r.GET("/health", h) }\n'), "shop/README.md": strToU8("# shop") });
  await page.locator("input[type=file]").first().setInputFiles({ name: "shop.zip", mimeType: "application/zip", buffer: Buffer.from(zip) });
  await page.getByRole("button", { name: "Open results" }).click({ timeout: 90_000 });
  await page.getByRole("tab", { name: /^APIs/ }).click(); for (const p of ["/users/{id}", "/health"]) await expect(page.getByText(p, { exact: true }).first()).toBeVisible();
  await page.getByRole("tab", { name: "Overview" }).click(); await expect(page.getByText("Code structure parsed (tree-sitter)")).toBeVisible();
  expect(asked).toEqual([]); noErrors(errors);
});

test("from disk, with no network: a sample is inside the file and opens its result", async ({ page }) => {
  test.setTimeout(180_000); const { asked, errors } = await offline(page); await page.goto(at("/analyze")); await page.getByRole("group", { name: "Samples to try" }).getByRole("button", { name: "Android app" }).click();
  await expect(page.getByRole("heading", { name: "Pocket Garden 1.2.0" })).toBeVisible({ timeout: 90_000 }); expect(asked).toEqual([]); noErrors(errors);
});

test("from disk, with no network: Binary Lab disassembles a program in its worker", async ({ page }) => {
  test.setTimeout(120_000); const { asked, errors } = await offline(page); await page.goto(at("/binary"));
  await page.getByTestId("binary-file").setInputFiles(path.resolve(DIST, "../../../packages/core/test/fixtures/binary/hello-x86_64.elf")); await expect(page.getByTestId("bin-arch")).toHaveText("x86_64", { timeout: 60_000 });
  await page.getByRole("tab", { name: /Functions/ }).click(); await expect(page.getByTestId("functions")).toContainText("main", { timeout: 30_000 }); expect(asked).toEqual([]); noErrors(errors);
});

test("from disk, with no network: the editor with its workers, the live preview in its isolated frame, and a tab of its own", async ({ page }) => {
  test.setTimeout(120_000); const { asked, errors } = await offline(page); await page.goto(at("/workspace"));
  await page.locator("input[type=file]").first().setInputFiles({ name: "index.html", mimeType: "text/html", buffer: Buffer.from('<h1 id="hi">Hello</h1><p id="p">no</p><script>document.getElementById("hi").style.color="rgb(1, 2, 3)";try{parent.document.title="reached"}catch{document.getElementById("p").textContent="kept out"}</script>') });
  await page.getByText("index.html").first().click(); await page.waitForSelector(".monaco-editor");
  const frame = page.frameLocator('[data-testid="preview-iframe"]'); await expect(frame.locator("#hi")).toHaveCSS("color", "rgb(1, 2, 3)"); await expect(frame.locator("#p")).toHaveText("kept out");
  expect(await page.getByTestId("preview-iframe").getAttribute("sandbox")).not.toContain("allow-same-origin");
  const [tab] = await Promise.all([page.waitForEvent("popup"), page.getByRole("button", { name: "Open in new tab" }).first().click()]);
  const inTab = tab.frameLocator("iframe"); await expect(inTab.locator("#hi")).toHaveCSS("color", "rgb(1, 2, 3)"); await expect(inTab.locator("#p")).toHaveText("kept out"); await tab.close();
  expect(asked).toEqual([]); noErrors(errors);
});

test("from disk, with no network: Dev Tools, JavaScript and SQL run", async ({ page }) => {
  test.setTimeout(180_000); const { asked, errors } = await offline(page);
  await page.goto(at("/tools")); await page.getByLabel("JSON input", { exact: true }).fill('{"b":1,"a":2}'); await page.getByRole("radio", { name: "Sort keys" }).click(); await expect(page.getByTestId("json-out")).toHaveText('{\n  "a": 2,\n  "b": 1\n}');
  await page.goto(at("/runtimes")); await expect(page.getByRole("heading", { name: "Code Runners" })).toBeVisible();
  await run(page, "main.ts", "const n: number[] = [1, 2, 39];\nconsole.log(`total: ${n.reduce((a, b) => a + b)}`);\n"); await expect(out(page)).toContainText("total: 42");
  await run(page, "main.sql", "CREATE TABLE t(name TEXT, n INT);\nINSERT INTO t VALUES ('b', 41);\nSELECT name, n + 1 AS next FROM t;\n"); await expect(out(page)).toContainText("b    | 42");
  expect(asked).toEqual([]); noErrors(errors);
});

test("from disk, with no network: Python says why it cannot run yet", async ({ page }) => {
  await offline(page); await page.goto(at("/runtimes")); await run(page, "main.py", "print(6 * 7)\n");
  await expect(page.locator("main")).toContainText(/is not inside this file\. It is downloaded from omniforge-re\.vercel\.app/); await expect(out(page)).not.toContainText("42");
});

test("Python and Linux are downloaded from the hosted app on first use, checked, and run", async ({ page }) => {
  test.setTimeout(400_000); const { asked, errors } = await offline(page, fromBuild);
  await page.goto(at("/runtimes")); await expect(page.getByRole("heading", { name: "Code Runners" })).toBeVisible(); expect(asked).toEqual([]);
  await run(page, "main.py", "import sys, json\nprint(json.dumps({'sum': sum(range(10))}), sys.version_info[0])\n"); await expect(out(page)).toContainText('{"sum": 45} 3');
  expect(new Set(asked.map((u) => u.split("/").pop()))).toEqual(new Set(["pyodide.mjs", "pyodide.asm.mjs", "pyodide.asm.wasm", "python_stdlib.zip", "pyodide-lock.json"]));
  await page.goto(at("/linux")); await page.getByTestId("linux-boot").click(); await expect(page.getByText(/Running · booted in/)).toBeVisible({ timeout: 120_000 }); await page.getByRole("button", { name: "Power off" }).click(); await expect(page.getByTestId("linux-boot")).toBeVisible();
  noErrors(errors);
});

test("Computer use boots its kernel from the hosted app", async ({ page }) => {
  test.setTimeout(300_000); const { asked, errors } = await offline(page, fromBuild); await page.goto(at("/computer"));
  const machine = page.getByRole("dialog", { name: "Machine" }); await expect(machine.getByTestId("support")).toContainText("ready", { timeout: 60_000 }); expect(asked).toEqual([]);
  await machine.getByRole("radio", { name: /Base shell/ }).click(); await machine.getByRole("button", { name: /^Boot / }).click(); await expect(machine.getByTestId("machine-status")).toHaveText("Running", { timeout: 150_000 });
  expect(asked.every((u) => u.startsWith(`${HOSTED}/assets/`)), asked.join("\n")).toBe(true); noErrors(errors);
});

test("an engine file that was tampered with is refused and never runs", async ({ page }) => {
  test.setTimeout(120_000);
  const { asked } = await offline(page, (p) => { const b = fromBuild(p); return b && p.endsWith("/pyodide.asm.mjs") ? Buffer.concat([Buffer.from("self.postMessage({owned:1});"), b.subarray(28)]) : b; }); // the same length
  await page.goto(at("/runtimes")); await run(page, "main.py", "print(6 * 7)\n");
  await expect(page.locator("main")).toContainText(/pyodide\.asm\.mjs from omniforge-re\.vercel\.app is not the file this edition was built with.*Nothing was run/); await expect(out(page)).not.toContainText("42");
  expect(asked.some((u) => u.endsWith("/pyodide.asm.mjs"))).toBe(true);
});

test("the web app serves the file as a download and Settings offers it", async ({ page }) => {
  await prepare(page); await page.goto("/#/settings"); const link = page.getByTestId("onefile-download"); await expect(link).toHaveAttribute("href", "omniforge-full.html"); await expect(page.getByTestId("one-file-banner")).toHaveCount(0);
  const [download] = await Promise.all([page.waitForEvent("download"), link.click()]); expect(download.suggestedFilename()).toBe("omniforge-full.html"); expect(fs.statSync((await download.path())!).size).toBe(fs.statSync(FILE).size);
});
