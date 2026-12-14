import fs from "node:fs";
import { createRequire } from "node:module";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page, type Route } from "@playwright/test";
import { animationsDone, mockModelSettings, mockProvider, noErrors, prepare, underProductionCsp } from "./helpers";

/**
 * Single-file pages: WebAssembly text and TypeScript blocks run in the Live Preview (assembled with wabt and transpiled with esbuild
 * in the app, under the production CSP), a fetched .wasm is inlined once attached, the page downloads as ONE html file, and the
 * "Custom single file" brief reaches the agents from Build Studio and Remake.
 */
const MOCK = "http://127.0.0.1:4599/v1/chat/completions";
const chunk = (text: string) => `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: text } }] })}\n\n`;
const END = `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5 } })}\n\ndata: [DONE]\n\n`;
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "POST, OPTIONS" };
const say = (route: Route, text: string) => route.fulfill({ status: 200, headers: { "content-type": "text/event-stream", ...CORS }, body: chunk(text) + END });

const WAT = `(module
    (func (export "add") (param $a i32) (param $b i32) (result i32)
      local.get $a
      local.get $b
      i32.add))`;
const PAGE = (wat = WAT) => `<!doctype html>
<html><head><meta charset="utf-8"><title>Sum</title></head>
<body>
<p id="out">computing</p>
<script type="text/wat" data-module="math">
  ${wat}
</script>
<script type="module" lang="ts">
  interface Exports { add(a: number, b: number): number }
  const m = await __wasm.load("math");
  const { add } = m.exports as unknown as Exports;
  document.getElementById("out")!.textContent = \`2 + 3 = \${add(2, 3)}\`;
</script>
</body></html>`;
const answer = (html: string) => `Here it is.\n\n\`\`\`html index.html\n${html}\n\`\`\`\n\nDone.`;

async function start(page: Page, extra: Record<string, unknown> = {}) {
  const errors = await prepare(page, { ...mockModelSettings, ...extra });
  await page.addInitScript((p) => { try { localStorage.setItem("omniforge.providers", JSON.stringify(p)); } catch { /* sandboxed frame */ } }, mockProvider);
  return errors;
}
async function ask(page: Page, text: string) {
  await page.goto("/#/chat");
  await page.getByRole("radio", { name: "Single model" }).click();
  const box = page.getByRole("textbox", { name: "Message", exact: true });
  // the chat may reopen the previous conversation, so wait for one more "Done." than there was
  const done = page.getByText("Done.", { exact: true }); const before = await done.count();
  await box.fill(text); await box.press("Enter");
  await expect(done).toHaveCount(before + 1, { timeout: 30_000 });
  await expect(page.getByTestId("chat-preview").getByTestId("preview-building")).toHaveCount(0);
  await animationsDone(page);
}
const frame = (page: Page) => page.frameLocator('[data-testid="chat-preview"] iframe[title="App preview"]');

test("a WAT module + a TypeScript block compute in the Live Preview under the production CSP, and download as one file", async ({ page }) => {
  const errors = await start(page);
  await underProductionCsp(page);
  await page.route(MOCK, (route) => say(route, answer(PAGE())));
  await ask(page, "Add two numbers with WebAssembly in one html file");
  await expect(frame(page).locator("#out")).toHaveText("2 + 3 = 5", { timeout: 20_000 });
  const pane = page.getByTestId("chat-preview");
  await expect(pane.getByTestId("singlefile-issues")).toHaveCount(0);

  const [download] = await Promise.all([page.waitForEvent("download"), pane.getByRole("button", { name: "Download single file" }).click()]);
  expect(download.suggestedFilename()).toMatch(/\.html$/);
  const html = fs.readFileSync((await download.path())!, "utf8");
  expect(html).toContain("data-omniforge-loader");
  expect(html).not.toContain('lang="ts"');
  expect(html).not.toContain("var P=window.parent;if(!P||P===window)return;"); // no preview console bridge
  // the downloaded file really runs on its own: open it in a fresh page (no app, no preview runner)
  const solo = await page.context().newPage();
  await solo.setContent(html); await expect(solo.locator("#out")).toHaveText("2 + 3 = 5"); await solo.close();
  noErrors(errors);
});

test("a WAT error is shown with its line in the page; an attached .wasm is inlined so a fetch()ing page runs", async ({ page }) => {
  const errors = await start(page);
  await underProductionCsp(page);
  const bad = PAGE(WAT.replace("i32.add", "i32.addd"));
  await page.route(MOCK, (route) => say(route, answer(bad)));
  await ask(page, "Add two numbers with WebAssembly");
  const pane = page.getByTestId("chat-preview");
  const line = bad.split("\n").findIndex((l) => l.includes("i32.addd")) + 1;
  await expect(pane.getByTestId("singlefile-issues")).toContainText(`index.html:${line}:`);
  await expect(pane.getByTestId("singlefile-issues")).toContainText("WAT module “math”: unexpected token");
  const axe = await new AxeBuilder({ page }).include("[data-testid=singlefile-issues]").withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(axe.violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);

  // a page that loads a .wasm built elsewhere: it asks for the file, then runs with it inlined
  const fetching = `<!doctype html><html><head><meta charset="utf-8"></head><body><p id="out">waiting</p><script type="module">
const { instance } = await WebAssembly.instantiateStreaming(fetch("main.wasm"));
document.getElementById("out").textContent = "40 + 2 = " + instance.exports.add(40, 2);
</script></body></html>`;
  await page.unroute(MOCK); await page.route(MOCK, (route) => say(route, answer(fetching)));
  await ask(page, "Load my C module");
  const issues = page.getByTestId("chat-preview").getByTestId("singlefile-issues");
  await expect(issues).toContainText("The page loads main.wasm, which is not among the files");
  await expect(page.getByTestId("chat-preview").getByTestId("singlefile-waiting")).toContainText("Not run yet: the page loads main.wasm");
  const wabt = await createRequire(import.meta.url)("wabt")();
  const mod = wabt.parseWat("m.wat", `(module (func (export "add") (param i32 i32) (result i32) (i32.add (local.get 0) (local.get 1))))`); mod.resolveNames(); mod.validate();
  await issues.getByLabel("Attach .wasm").setInputFiles({ name: "main.wasm", mimeType: "application/wasm", buffer: Buffer.from(mod.toBinary({}).buffer) });
  await expect(frame(page).locator("#out")).toHaveText("40 + 2 = 42", { timeout: 20_000 });
  await expect(page.getByTestId("chat-preview").getByTestId("singlefile-issues")).toHaveCount(0);
  // the only console errors are the assembler's report for the broken page (the page that needs main.wasm is not run before it is attached)
  noErrors(errors.filter((e) => !/did not assemble|unexpected token i32\.addd/.test(e)));
});

test("Build Studio: Custom single file — the AI-choice hint, picked languages, examples and references reach the agents", async ({ page }) => {
  const errors = await start(page, { defaultStack: "single-custom" });
  const prompts: string[] = [];
  await page.route(MOCK, async (route) => { try { prompts.push(JSON.stringify(JSON.parse(route.request().postData() ?? "{}").messages ?? [])); } catch { /* ignore */ } await route.continue(); });
  await page.goto("/#/studio?tab=build");
  await page.getByRole("radio", { name: /Build from scratch/ }).click();
  await page.getByLabel(/Describe the app/).fill("A 3D solar system you can orbit");
  const custom = page.getByTestId("custom-single-file");
  await expect(custom).toBeVisible();
  await expect(custom.getByLabel("Let the AI choose")).toBeChecked();
  await expect(custom.getByTestId("custom-stack-summary")).toContainText("Likely pick for this goal: three.js");
  const axe = await new AxeBuilder({ page }).include("[data-testid=custom-single-file]").withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(axe.violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);

  await custom.getByRole("button", { name: "WebAssembly text (WAT)" }).click();
  await expect(custom.getByLabel("Let the AI choose")).not.toBeChecked();
  await expect(custom.getByTestId("custom-stack-summary")).toContainText("Plans with WebAssembly text (WAT) in one HTML file");
  await custom.getByLabel("Paste an example").fill("<canvas id=c></canvas><!-- orbit with arrow keys -->");
  await custom.getByRole("button", { name: "Add example" }).click();
  await custom.getByLabel("Add a reference").fill("Keep it under 300 lines");
  await custom.getByRole("button", { name: "Add", exact: true }).click();
  await custom.getByLabel("Add a reference").fill("http://127.0.0.1:9/paper");
  await custom.getByRole("button", { name: "Add", exact: true }).click();
  await expect(custom.getByRole("list", { name: "References" })).toContainText("Not read — passed on as a link: only https links can be read from the app");

  await page.getByRole("button", { name: "Generate plan" }).click();
  await page.getByRole("button", { name: "Run plan" }).click();
  await expect.poll(() => prompts.find((p) => p.includes("CUSTOM SINGLE-FILE APP BRIEF")) ?? "", { timeout: 60_000 }).toContain("languages: WebAssembly text (WAT)");
  const p = prompts.find((x) => x.includes("CUSTOM SINGLE-FILE APP BRIEF"))!;
  expect(p).toContain("Keep it under 300 lines");
  expect(p).toContain("orbit with arrow keys");
  expect(p).toContain("http://127.0.0.1:9/paper: could not be read from the browser");
  expect(p).toContain("STACK GUIDE — WebAssembly text (WAT) in one HTML file");
  await page.getByRole("button", { name: "Stop" }).click({ timeout: 2_000 }).catch(() => {}); // the run may already have finished
  noErrors(errors);
});

test("Remake: the Custom single file target shows the brief editor and lets the AI choose", async ({ page }) => {
  const errors = await start(page);
  await page.goto("/#/remake?stack=single-custom");
  await expect(page.getByRole("radio", { name: /Custom single file/ })).toHaveAttribute("aria-checked", "true");
  const custom = page.getByTestId("custom-single-file");
  await expect(custom.getByLabel("Let the AI choose")).toBeChecked();
  await expect(custom.getByTestId("custom-stack-summary")).toContainText("the AI chooses the stack that fits one HTML file");
  await custom.getByRole("button", { name: "three.js" }).click();
  await custom.getByText("Show the brief sent to the AI").click();
  await expect(custom.getByTestId("custom-brief")).toContainText("Stack, chosen by the user (use exactly this; do not swap in other frameworks): frameworks/APIs: three.js.");
  await expect(custom.getByTestId("custom-stack-summary")).toContainText("Plans with Three.js scene in one HTML file");
  const axe = await new AxeBuilder({ page }).include("[data-testid=custom-single-file]").withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(axe.violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
  noErrors(errors);
});
