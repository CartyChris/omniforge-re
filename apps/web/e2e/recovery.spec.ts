/** What happens when something goes wrong: a model that fails is stood in for by name, and a project whose files do not fit together is found, named and repaired. */
import { expect, test, type Page, type Route } from "./test";
import { mockModelSettings, mockProvider, noErrors, prepare } from "./helpers";

const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "*" };
const sse = (route: Route, chunks: unknown[]) => route.fulfill({ status: 200, headers: { ...CORS, "content-type": "text/event-stream" }, body: chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n" });
const say = (route: Route, text: string) => sse(route, [{ choices: [{ index: 0, delta: { content: text } }] }, { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }]);
const toolCall = (route: Route, name: string, args: unknown) => sse(route, [{ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: `call_${name}_${Date.now()}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] } }] }, { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] }]);
const withProviders = (page: Page, list: unknown[]) => page.addInitScript((p) => { try { localStorage.setItem("omniforge.providers", JSON.stringify(p)); } catch { /* sandboxed frame */ } }, list);
const second = { ...mockProvider[0]!, id: "spare", label: "Spare", baseUrl: "http://127.0.0.1:4599/spare/v1" };

/** The first provider refuses every chat; the second answers. */
async function twoProviders(page: Page, settings: object = {}, local = true) {
  await prepare(page, { ...mockModelSettings, ...settings }); await withProviders(page, [...mockProvider, second].map((p) => ({ ...p, local })));
  const asked: string[] = [];
  await page.route("http://127.0.0.1:4599/spare/v1/**", (route) => { if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: CORS }); if (route.request().url().endsWith("/models")) return route.fulfill({ headers: CORS, json: { data: [{ id: "spare-coder" }] } }); asked.push("spare"); return say(route, "The spare model wrote this."); });
  await page.route("http://127.0.0.1:4599/v1/chat/completions", (route) => { if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: CORS }); asked.push("main"); return route.fulfill({ status: 401, headers: CORS, json: { error: { message: "key revoked" } } }); });
  await page.goto("/#/chat"); await page.getByRole("radio", { name: "Single model" }).click();
  const model = page.getByRole("combobox", { name: "Model", exact: true }); await expect(model).toContainText("coder", { timeout: 15_000 });
  await model.click(); await page.getByRole("option", { name: /mock-scripted-coder/ }).click(); await expect(model).toContainText("mock-scripted-coder");
  await page.getByLabel("Message", { exact: true }).fill("Hello"); await page.getByRole("button", { name: "Send", exact: true }).click();
  return asked;
}

test("a model that fails is stood in for by another one, which is named with the reason", async ({ page }) => {
  const asked = await twoProviders(page);
  const log = page.getByTestId("chat-log"); await expect(log.getByText("The spare model wrote this.")).toBeVisible({ timeout: 20_000 });
  await expect(log.getByText(/AI-generated · spare-coder/)).toBeVisible();
  await expect(page.getByText("spare-coder is answering instead of mock-scripted-coder")).toBeVisible();
  const trace = page.getByTestId("chat-trace").last(); await trace.locator("summary").click(); await expect(trace).toContainText("its key was refused");
  expect(asked).toEqual(["main", "spare"]);
  // it is remembered for a while: the next message goes straight to the model that works
  await page.getByLabel("Message", { exact: true }).fill("Again"); await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(log.getByText("The spare model wrote this.")).toHaveCount(2, { timeout: 20_000 }); expect(asked).toEqual(["main", "spare", "spare"]);
});

test("a model that may cost money is offered, and answers only once the user allows it", async ({ page }) => {
  const asked = await twoProviders(page, {}, false);
  await expect(page.getByText("spare-coder can take over, but it may cost money")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("chat-log").getByText(/key revoked.*Paid backups/)).toBeVisible(); expect(asked).toEqual(["main"]);
  await page.getByRole("button", { name: "Allow paid backups" }).click();
  await page.getByLabel("Message", { exact: true }).fill("Again"); await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByTestId("chat-log").getByText("The spare model wrote this.")).toBeVisible({ timeout: 20_000 }); expect(asked).toEqual(["main", "spare"]);
  await page.goto("/#/settings"); await expect(page.getByRole("switch", { name: "Paid backups" })).toBeChecked();
});

test("with backup models off, the failure is shown and nothing else is asked", async ({ page }) => {
  const asked = await twoProviders(page, { backups: "off" });
  await expect(page.getByTestId("chat-log").getByText(/key revoked/)).toBeVisible({ timeout: 20_000 }); expect(asked).toEqual(["main"]);
});

test("the project check names what is missing, also in TypeScript, and an agent repairs it", async ({ page }) => {
  const errors = await prepare(page, mockModelSettings); await withProviders(page, mockProvider);
  await page.route("http://127.0.0.1:4599/v1/chat/completions", (route) => {
    const r = JSON.parse(route.request().postData() ?? "{}") as { messages: { role: string; content: string }[] }; const done = r.messages.filter((m) => m.role === "tool").length;
    if (done === 0) return toolCall(route, "write_file", { path: "lib.ts", content: "export const greet = (name: string): string => `Hi ${name}`;\n" });
    if (done === 1) return toolCall(route, "read_file", { path: "main.ts" });
    if (done === 2) return toolCall(route, "write_file", { path: "main.ts", content: 'import { greet } from "./lib";\nconst n: number = 1;\nconsole.log(greet(String(n)));\n' });
    return toolCall(route, "finish", { summary: "Added lib.ts and repaired main.ts" });
  });
  await page.goto("/#/workspace");
  await page.locator("input[type=file]").first().setInputFiles([{ name: "main.ts", mimeType: "text/plain", buffer: Buffer.from('import { greet } from "./lib";\nconst n: number = ;\nconsole.log(greet(n));\n') }]);
  await page.getByRole("tab", { name: /^Problems/ }).click(); await page.getByRole("button", { name: "Check project" }).click();
  const list = page.getByRole("region", { name: "Whole project" });
  await expect(list).toContainText("imports “./lib”, but there is no such file", { timeout: 30_000 }); await expect(list).toContainText("main.ts:1"); await expect(list).toContainText(/cannot be read: Unexpected ";"/); await expect(list).toContainText("main.ts:2");
  await list.getByRole("button", { name: "Fix with AI" }).click();
  await expect(list.getByRole("status")).toContainText("everything fits together", { timeout: 45_000 });
  await expect(page.getByText("lib.ts").first()).toBeVisible();
  noErrors(errors);
});
