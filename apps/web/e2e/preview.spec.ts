import http from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test, type Page, type Route } from "@playwright/test";
import { animationsDone, mockModelSettings, mockProvider, noErrors, prepare, underProductionCsp } from "./helpers";

/** AI Chat → live preview: generated files open in a sandboxed, interactive pane, are saved to the workspace, and can be steered mid-stream. */
type Req = { messages: { role: string; content: string }[] };
const MOCK = "http://127.0.0.1:4599/v1/chat/completions";
const HTML = '<!doctype html><html><head><meta charset="utf-8"><title>Counter</title><link rel="stylesheet" href="style.css"></head><body><h1>Counter game</h1><button id="btn">Click me</button><p>Score: <span id="score">0</span></p><script src="script.js"></script></body></html>';
const CSS = "body { font-family: sans-serif; padding: env(safe-area-inset-top) 16px 0; } button { font-size: 20px; }";
const JS = "let score = 0;\nconsole.log('game ready');\ndocument.getElementById('btn').addEventListener('click', () => { score++; document.getElementById('score').textContent = String(score); console.log('score', score); });";
const PIECES = ["Here is a tiny counter game.\n\n```html index.html\n", HTML, "\n```\n\n", "```css style.css\n", CSS, "\n```\n\n", "```js script.js\n", JS, "\n```\n\nOpen it and click!"];
const chunk = (text: string) => `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: text } }] })}\n\n`;
const END = `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5 } })}\n\ndata: [DONE]\n\n`;
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "POST, OPTIONS" };
const say = (route: Route, text: string) => route.fulfill({ status: 200, headers: { "content-type": "text/event-stream", ...CORS }, body: chunk(text) + END });

/** A real streaming endpoint (route.fulfill can only send a whole body): /slow streams the game piece by piece; /hang streams the page then stalls. */
let server: http.Server; let base = "";
test.beforeAll(async () => {
  server = http.createServer(async (req, res) => {
    if (req.method === "OPTIONS") { res.writeHead(204, CORS); res.end(); return; }
    req.resume();
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", ...CORS });
    let closed = false; res.on("close", () => { closed = true; });
    const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const pieces = req.url === "/hang" ? PIECES.slice(0, 3) : PIECES;
    for (const p of pieces) { if (closed) return; res.write(chunk(p)); await pause(450); }
    if (req.url === "/hang") { for (let i = 0; i < 300 && !closed; i++) await pause(100); }
    if (!closed) res.end(END);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
test.afterAll(() => new Promise<void>((r) => server.close(() => r())));

async function start(page: Page) {
  const errors = await prepare(page, mockModelSettings);
  await page.addInitScript((p) => { try { localStorage.setItem("omniforge.providers", JSON.stringify(p)); } catch { /* sandboxed frame */ } }, mockProvider);
  return errors;
}
async function ask(page: Page, text: string) {
  await page.goto("/#/chat");
  await page.getByRole("radio", { name: "Single model" }).click();
  const box = page.getByRole("textbox", { name: "Message", exact: true });
  await box.fill(text); await box.press("Enter");
}

test("AI Chat: the generated game previews live while streaming, is interactive, logs to the console, emulates devices and lands in the workspace", async ({ page }) => {
  const errors = await start(page);
  await page.route(MOCK, (route) => route.continue({ url: `${base}/slow` }));
  await ask(page, "Make a tiny counter game");

  // the pane opens while the answer is still streaming
  const pane = page.getByTestId("chat-preview");
  await expect(pane).toBeVisible({ timeout: 20_000 });
  await expect(pane.getByTestId("preview-building")).toBeVisible();
  await expect(page.getByTestId("chat-steer")).toBeVisible();
  await expect(page.getByText("Open it and click!")).toBeVisible({ timeout: 30_000 });
  await expect(pane.getByTestId("preview-building")).toHaveCount(0);
  await expect(pane.getByRole("tab", { name: /script\.js/ })).toBeVisible();

  // the game runs: clicking increments the counter
  const game = page.frameLocator('[data-testid="chat-preview"] iframe[title="App preview"]');
  await animationsDone(page); // panes slide in: a click mid-transform misses inside the frame

  await game.getByRole("button", { name: "Click me" }).click();
  await expect(game.locator("#score")).toHaveText("1");

  await game.getByRole("button", { name: "Click me" }).click();
  await expect(game.locator("#score")).toHaveText("2");

  // console.log from the game reaches the console panel
  await pane.getByRole("button", { name: /Console/ }).click();
  const log = pane.getByTestId("preview-console-log");
  await expect(log).toContainText("game ready"); await expect(log).toContainText("score 2");

  // device emulation: iPhone 17 Pro is 402×874 points; rotate swaps them
  await pane.getByLabel("Device", { exact: true }).selectOption({ label: "iPhone 17 Pro" });
  const screen = pane.getByTestId("device-screen");
  await expect(screen).toHaveAttribute("data-size", "402x874");
  const box1 = (await screen.boundingBox())!; expect(box1.height / box1.width).toBeCloseTo(874 / 402, 1);
  await pane.getByRole("button", { name: "Rotate" }).click();
  await expect(screen).toHaveAttribute("data-size", "874x402");
  const box2 = (await screen.boundingBox())!; expect(box2.width / box2.height).toBeCloseTo(874 / 402, 1);
  await expect(game.getByRole("button", { name: "Click me" })).toBeVisible(); // still running inside the frame

  // the files were saved to the workspace, not left in the message
  await expect(page.getByTestId("chat-files")).toContainText("3 files saved to");
  await page.waitForTimeout(800); // project writes are debounced
  await page.goto("/#/workspace");
  await page.goto("/#/chat");
  await page.getByTestId("chat-files").getByRole("button", { name: "Open in Workspace" }).click();
  await expect(page).toHaveURL(/#\/workspace/);
  await expect(page.getByRole("tab", { name: /index\.html Close/ })).toBeVisible();
  // the workspace preview is the same live pane, previewing the chat's folder
  await expect(page.getByLabel("Device", { exact: true })).toHaveValue(/iphone/i); // the chosen device is remembered across panes
  await page.getByLabel("Device", { exact: true }).selectOption("responsive"); // Playwright can't click through a CSS-scaled frame
  const ws = page.frameLocator('iframe[title="App preview"]');
  await animationsDone(page); // panes slide in: a click mid-transform misses inside the frame

  await ws.getByRole("button", { name: "Click me" }).click(); await expect(ws.locator("#score")).toHaveText("1");
  noErrors(errors);
});

test("AI Chat: steering mid-stream aborts and continues with the partial answer plus the steer note", async ({ page }) => {
  const errors = await start(page);
  const bodies: Req[] = [];
  await page.route(MOCK, async (route) => {
    bodies.push(JSON.parse(route.request().postData() ?? "{}"));
    if (bodies.length === 1) return route.continue({ url: `${base}/hang` });
    return say(route, PIECES.join("").replace("Click me", "Tap me") + "\n\nNow in blue.");
  });
  await ask(page, "Make a tiny counter game");
  await expect(page.getByTestId("chat-preview")).toBeVisible({ timeout: 20_000 });
  const steer = page.getByRole("textbox", { name: "Steer" });
  await steer.fill("Use a blue theme"); await page.getByRole("button", { name: "Steer", exact: true }).click();
  await expect(page.getByText("Now in blue.")).toBeVisible({ timeout: 30_000 });
  expect(bodies).toHaveLength(2);
  const msgs = bodies[1]!.messages;
  expect(String(msgs.at(-1)!.content)).toBe("Use a blue theme");
  expect(msgs.some((m) => m.role === "assistant" && String(m.content).includes("```html index.html"))).toBe(true); // the partial answer is kept
  const game = page.frameLocator('[data-testid="chat-preview"] iframe[title="App preview"]');
  await expect(game.getByRole("button", { name: "Tap me" })).toBeVisible();
  noErrors(errors);
});

test("AI Chat preview runs under the production CSP (sandboxed runner page, no inline scripts in the app)", async ({ page }) => {
  const errors = await start(page);
  await underProductionCsp(page);
  await page.route(MOCK, (route) => say(route, PIECES.join("")));
  await ask(page, "Make a tiny counter game");
  await expect(page.getByText("Open it and click!")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("chat-preview").getByTestId("preview-building")).toHaveCount(0); // the final render, with every file inlined
  await expect(page.getByTestId("chat-files")).toContainText("3 files saved to");
  const game = page.frameLocator('[data-testid="chat-preview"] iframe[title="App preview"]');
  await animationsDone(page);
  await game.getByRole("button", { name: "Click me" }).click();
  await expect(game.locator("#score")).toHaveText("1");
  // the generated page can't reach the app: opaque origin, no storage
  await expect(page.locator('[data-testid="chat-preview"] iframe[title="App preview"]')).toHaveAttribute("sandbox", "allow-scripts allow-modals allow-pointer-lock allow-forms allow-popups");
  noErrors(errors);
});
