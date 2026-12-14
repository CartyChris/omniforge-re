import { expect, test, type Route } from "@playwright/test";
import { mockModelSettings, mockProvider, noErrors, prepare } from "./helpers";

/**
 * The Craft loop (Remake): the real local test site is studied through the robots-respecting fetch, a scripted model builds a
 * poor first round and a faithful second one, each round is scored for likeness, the refine prompt carries the differences
 * and the current files, the best round is kept in the workspace, and the run is in History.
 */
type Req = { messages: { role: string; content: string }[] };
const sse = (route: Route, text: string) => route.fulfill({ status: 200, headers: { "content-type": "text/event-stream", "access-control-allow-origin": "*" }, body: [{ choices: [{ index: 0, delta: { content: text } }] }, { choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5 } }].map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n" });

const POOR = "```html index.html\n<!doctype html><html><head><title>Mine</title></head><body><p>Hello there</p></body></html>\n```";
const GOOD = "```html index.html\n<!doctype html><html lang=\"en\"><head><title>Home</title><link rel=\"stylesheet\" href=\"app.css\"></head><body><header><nav aria-label=\"Main\"><a href=\"/\">Home</a> <a href=\"/about\">About</a> <a href=\"/products\">Products</a> <a href=\"/login\">Login</a> <a href=\"/contact\">Contact</a></nav></header><main><h1>Home</h1><p>Welcome</p><form action=\"/search\" method=\"get\" role=\"search\"><input type=\"search\" name=\"q\" placeholder=\"Search products\"><button>Go</button></form><img src=\"logo.svg\" alt=\"logo\"><a href=\"/docs/getting-started\">Docs</a><a href=\"#\">External</a></main><footer><a href=\"/privacy\">Privacy</a></footer></body></html>\n```\n```css app.css\n:root{--brand:#3366ff}body{font-family:Inter,sans-serif;color:#111}\n```";

test("the Craft loop studies a page, builds, scores and refines it, keeps the best round, and traces it", async ({ page }) => {
  const errors = await prepare(page, mockModelSettings);
  await page.addInitScript((p) => { try { localStorage.setItem("omniforge.providers", JSON.stringify(p)); localStorage.setItem("omniforge.ack", "1"); } catch { /* sandboxed frame */ } }, mockProvider);
  const prompts: string[] = [];
  await page.route("http://127.0.0.1:4599/v1/chat/completions", async (route) => {
    const r = JSON.parse(route.request().postData() ?? "{}") as Req;
    const p = String(r.messages.at(-1)?.content ?? ""); prompts.push(p);
    return sse(route, prompts.length === 1 ? POOR : GOOD);
  });
  await page.goto("/#/remake");
  const craft = page.getByTestId("craft-loop");
  await craft.getByLabel("Craft original URL").fill("http://127.0.0.1:4010/");
  await craft.getByLabel("Target likeness").fill("85");
  await expect(craft.getByRole("button", { name: "Run craft loop" })).toBeEnabled({ timeout: 15_000 }); // models load in the background
  await craft.getByRole("button", { name: "Run craft loop" }).click();
  const auth = page.getByRole("button", { name: "I understand — continue" });
  if (await auth.isVisible({ timeout: 2_000 }).catch(() => false)) await auth.click();

  await expect(craft.getByTestId("craft-study")).toContainText("Studied http://127.0.0.1:4010/", { timeout: 20_000 });
  await expect(craft.getByTestId("craft-study")).toContainText("1 stylesheet(s)");
  const table = craft.getByTestId("craft-rounds");
  await expect(table.locator("tbody tr")).toHaveCount(2, { timeout: 20_000 });
  await expect(table.locator("tbody tr").nth(1).getByText("best")).toBeVisible({ timeout: 20_000 });
  const scores = await table.locator("tbody tr td:nth-child(2) [role=img]").evaluateAll((els) => els.map((e) => Number(/([\d.]+)%/.exec(e.getAttribute("aria-label") ?? "")?.[1])));
  expect(scores[0]).toBeLessThan(50);
  expect(scores[1]).toBeGreaterThanOrEqual(85); // reached the target: no third round
  expect(prompts).toHaveLength(2);
  // the first prompt carries the study; the second the measured differences and the current files
  expect(prompts[0]).toContain("Study of the original");
  expect(prompts[0]).toContain("Home");
  expect(prompts[1]).toMatch(/Check 1: .*\d+% alike/);
  expect(prompts[1]).toContain("```html index.html");
  expect(prompts[1]).toContain("Hello there");
  await expect(craft.getByTitle("Craft result preview")).toBeVisible();

  // the kept round is in the workspace, and the run (with both rounds' file versions) is in History
  await craft.getByRole("button", { name: /^Open craft\// }).click();
  await expect(page).toHaveURL(/#\/workspace/);
  await expect(page.getByRole("button", { name: /^Close craft\/127-0-0-1-4010-\w+\/index\.html$/ })).toBeVisible(); // the kept round, open in the editor
  await page.goto("/#/history");
  await expect(page.getByTestId("history-list")).toContainText("Craft loop · 127.0.0.1:4010/");
  noErrors(errors);
});
