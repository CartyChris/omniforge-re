import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { strToU8, zipSync } from "fflate";
import { NAV } from "../src/nav";
import { layoutProblems } from "./layout";
import { animationsDone, CSP_ORIGIN, mockModelSettings, mockProvider, prepare } from "./helpers";

/**
 * What people do most, on Safari's engine: an iPhone and a desktop window (projects "iphone" and "safari", OMNIFORGE_WEBKIT=1). It runs
 * against :5174, which sends the production policy as real headers, as a Safari user gets it. An uncaught error on the page fails a test.
 * Console errors are listed as annotations instead: WebKit words them its own way, and logs every closed local port.
 * Where Playwright's WebKit on Linux lacks something Safari has, the test finds that out from the browser itself and says so.
 */
let errors: string[] = [];
test.beforeEach(async ({ page }) => {
  errors = await prepare(page, mockModelSettings);
  await page.addInitScript((p) => { try { localStorage.setItem("omniforge.providers", JSON.stringify(p)); } catch { /* sandboxed frame */ } }, mockProvider);
  page.on("dialog", (d) => void d.accept()); // "leave this page?" on a reload
});
test.afterEach(async ({}, info) => {
  for (const e of new Set(errors.filter((x) => !x.startsWith("pageerror:")))) info.annotations.push({ type: "console", description: e });
  expect(errors.filter((x) => x.startsWith("pageerror:")), "uncaught errors on the page").toEqual([]);
});

const open = async (page: Page, to: string) => { await page.goto(`${CSP_ORIGIN}/#${to}`); await expect(page.locator("main")).toHaveText(/\S/); };
const fits = async (page: Page) => { await animationsDone(page); expect(await layoutProblems(page), "the page as it stands").toEqual([]); };
const upload = (name: string, text: string) => ({ name, mimeType: "text/plain", buffer: Buffer.from(text) });
/** Below 1024 px the Workspace shows its files, editor and panels one at a time. */
const view = async (page: Page, info: TestInfo, name: "Files" | "Panels") => { if (info.project.name === "iphone") await page.getByRole("radio", { name, exact: true }).click(); };

for (const n of NAV) test(`WebKit: ${n.label} opens without an error and fits the width`, async ({ page }) => {
  await open(page, n.to); await page.waitForLoadState("networkidle");
  await expect(page.getByTestId("page-error")).toHaveCount(0); await fits(page);
});

test("WebKit: a ZIP is analysed, its routes are found, and the investigation survives a reload", async ({ page }) => {
  await open(page, "/analyze");
  const zip = zipSync({ "shop/main.py": strToU8('from fastapi import FastAPI\napp = FastAPI()\n@app.get("/users/{id}")\ndef get_user(id: int):\n    return 1\n'), "shop/README.md": strToU8("# shop") });
  await page.locator("input[type=file]").first().setInputFiles({ name: "shop.zip", mimeType: "application/zip", buffer: Buffer.from(zip) });
  await page.getByText("Open results").waitFor({ timeout: 90_000 }); await page.getByRole("button", { name: "Open results" }).click();
  await page.getByRole("tab", { name: /^APIs/ }).click(); const route = page.getByText("/users/{id}", { exact: true }).first();
  await expect(route).toBeVisible(); await fits(page);
  await page.waitForTimeout(1_000); await page.reload(); // saving is debounced
  await page.getByRole("tab", { name: /^APIs/ }).click(); await expect(route).toBeVisible();
});

test("WebKit: a chat with the scripted model answers, and the conversation survives a reload", async ({ page }) => {
  await open(page, "/chat");
  await page.getByRole("radio", { name: "Single model" }).click();
  await page.getByLabel("Message", { exact: true }).fill("Hello from Safari"); await page.getByRole("button", { name: "Send", exact: true }).click();
  const answer = page.locator('[data-testid="chat-message"][data-role="assistant"]'); await expect(answer).toContainText("mock answer", { timeout: 30_000 }); await fits(page);
  await page.waitForTimeout(1_000); await page.reload();
  await expect(answer).toHaveCount(1); await expect(answer).toContainText("mock answer");
  await expect(page.locator('[data-testid="chat-message"][data-role="user"]')).toContainText("Hello from Safari");
});

for (const [lang, file, code, says] of [
  ["JavaScript", "main.js", 'const n = [3, 1, 2].sort().join("-");\nconsole.log(n, 6 * 7);\n', ["1-2-3 42"]],
  ["SQL", "main.sql", "CREATE TABLE t(name TEXT, n INT);\nINSERT INTO t VALUES ('a', 1), ('b', 41);\nSELECT name, n + 1 AS next FROM t ORDER BY n;\n", ["name | next", "b    | 42", "(2 rows)"]],
] as [string, string, string, string[]][]) test(`WebKit: Code Runners runs ${lang} and gives the right output`, async ({ page }) => {
  await open(page, "/runtimes"); await page.getByTestId("runner-open").setInputFiles(upload(file, code));
  await page.getByTestId("runner-run").click(); await expect(page.getByTestId("runner-duration")).toBeVisible({ timeout: 90_000 });
  for (const s of says) await expect(page.getByTestId("runner-output")).toContainText(s);
  await expect(page.getByText("exit 0", { exact: true })).toBeVisible(); await fits(page);
});

test("WebKit: Launch opens a small HTML game and it can be played (replay from the library is skipped where this WebKit cannot store files)", async ({ page }, info) => {
  await open(page, "/launch");
  const game = '<!doctype html><title>Taps</title><button id="b">Taps: 0</button><script>let n=0;b.onclick=()=>{b.textContent="Taps: "+ ++n}</script>';
  await page.getByLabel("Choose a file to launch").setInputFiles({ name: "taps.html", mimeType: "text/html", buffer: Buffer.from(game) });
  await page.getByTestId("launch-picked").getByRole("button", { name: "Launch", exact: true }).click();
  const button = page.frameLocator("[data-testid=launch-frame]").locator("#b");
  const play = async () => { await expect(page.getByTestId("launch-state")).toHaveCount(0, { timeout: 60_000 }); await expect(button).toHaveText("Taps: 0"); await button.click(); await button.click(); await expect(button).toHaveText("Taps: 2"); };
  await play(); await fits(page);
  await page.getByRole("button", { name: "Close", exact: true }).click(); await expect(page.getByTestId("launch-frame")).toHaveCount(0);
  // The library keeps the game as a Blob in IndexedDB. WebKit refuses that in a private session, which every Playwright context is; Safari's normal windows allow it.
  const refused = await page.evaluate(() => new Promise<string>((done) => {
    const r = indexedDB.open("webkit-smoke-probe"); r.onupgradeneeded = () => r.result.createObjectStore("s"); r.onerror = () => done(String(r.error));
    r.onsuccess = () => { try { const t = r.result.transaction("s", "readwrite"); t.objectStore("s").put(new Blob(["x"]), "k"); t.oncomplete = () => done(""); t.onabort = t.onerror = () => done(String(t.error)); } catch (e) { done(String(e)); } };
  }));
  if (refused) { info.annotations.push({ type: "skipped part", description: `Replay from the library: this WebKit session cannot store a Blob in IndexedDB (${refused})` }); console.log(`[webkit] skipped: replay from the Launch library (${refused})`); return; }
  await page.getByTestId("launch-item").getByRole("button", { name: "Play", exact: true }).click(); await play();
});

test("WebKit: Workspace edits a file in Monaco, Live Preview shows it, and both survive a reload", async ({ page }, info) => {
  await open(page, "/workspace"); await view(page, info, "Files");
  await page.locator("input[type=file]").first().setInputFiles(upload("index.html", '<h1 id="hi">Hello</h1>'));
  await page.getByRole("treeitem", { name: "index.html" }).getByText("index.html").click();
  const editor = page.locator(".monaco-editor").first(); await expect(editor).toContainText("Hello");
  await editor.click(); await page.keyboard.press("End"); await page.keyboard.type(" second"); await expect(editor).toContainText("second"); await fits(page);
  const shown = page.frameLocator('[data-testid="preview-iframe"]').locator("body");
  await view(page, info, "Panels"); await expect(shown.locator("#hi")).toBeVisible(); await expect(shown).toHaveText("Hello second"); await fits(page);
  await page.waitForTimeout(1_000); await page.reload(); // project writes are debounced
  await expect(editor).toContainText("second"); await view(page, info, "Panels"); await expect(shown).toHaveText("Hello second");
});

test("WebKit: storage works: no warning is shown, and saved work and settings are there after a reload", async ({ page }) => {
  await open(page, "/runtimes"); await page.getByTestId("runner-open").setInputFiles(upload("kept.sql", "SELECT 'kept';\n")); // localStorage
  await expect(page.getByRole("tab", { name: "kept.sql" })).toBeVisible();
  await open(page, "/settings"); await page.getByRole("tab", { name: "Privacy & security" }).click(); await page.getByRole("switch", { name: /Local-only mode/ }).click(); // the audit trail, in IndexedDB
  const trail = page.getByTestId("audit-trail"); const said = /local-only mode (enabled|disabled)/;
  await page.getByRole("tab", { name: "Diagnostics" }).click(); await expect(trail).toContainText(said);
  await page.waitForTimeout(500); await page.reload();
  await page.getByRole("tab", { name: "Diagnostics" }).click(); await expect(trail).toContainText(said);
  await expect(page.getByTestId("storage-banner")).toHaveCount(0);
  await open(page, "/runtimes"); await expect(page.getByRole("tab", { name: "kept.sql" })).toBeVisible();
});
