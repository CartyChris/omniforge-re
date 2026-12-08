import { readFile } from "node:fs/promises";
import { expect, test, type Page, type Route } from "@playwright/test";
import { mockModelSettings, mockProvider, noErrors, prepare } from "./helpers";

type Req = { system: string; messages: { role: string; content: string; tool_call_id?: string }[]; tools?: { function: { name: string } }[] };
const sse = (route: Route, chunks: unknown[]) => route.fulfill({ status: 200, headers: { "content-type": "text/event-stream", "access-control-allow-origin": "*" }, body: chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n" });
const toolCall = (route: Route, name: string, args: unknown) => sse(route, [{ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: `call_${name}_${Date.now()}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] } }] }, { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 10, completion_tokens: 5 } }]);
const say = (route: Route, text: string) => sse(route, [{ choices: [{ index: 0, delta: { content: text } }] }, { choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5 } }]);
const sysText = (r: Req) => r.system ?? String(r.messages.find((m) => m.role === "system")?.content ?? "");

test("AI Chat orchestrator: analyses a site, delegates to a subagent, answers from the evidence; conversation is kept", async ({ page }) => {
  const errors = await prepare(page, mockModelSettings);
  await page.addInitScript((p) => { try { localStorage.setItem("omniforge.providers", JSON.stringify(p)); localStorage.setItem("omniforge.ack", "1"); } catch { /* sandboxed frame */ } }, mockProvider);
  const seen: Req[] = []; let invId = "";
  await page.route("http://127.0.0.1:4599/v1/chat/completions", async (route) => {
    const r = JSON.parse(route.request().postData() ?? "{}") as Req; seen.push(r);
    const tools = r.messages.filter((m) => m.role === "tool").map((m) => String(m.content));
    if (/a subagent of OmniForge/.test(sysText(r))) return tools.length ? say(route, "Subagent report: the catalogue lists Widget and Gadget.") : toolCall(route, "search_investigation", { id: invId, query: "products widget gadget" });
    if (!tools.length) return toolCall(route, "analyze_url", { url: "http://127.0.0.1:4010/", max_pages: 12 });
    if (tools.length === 1) { invId = /Analysis finished: (\S+)/.exec(tools[0]!)?.[1] ?? ""; return toolCall(route, "delegate", { tasks: [{ role: "reverse", objective: "Which products does the analysed site sell?" }] }); }
    return say(route, `The site sells Widget and Gadget (investigation ${invId}).\n\n- **Widget** page\n- \`/products/gadget\`\n\n<img src=x onerror="window.__xss=1">`);
  });

  await page.goto("/#/chat");
  await expect(page.getByRole("radio", { name: "Orchestrator" })).toHaveAttribute("aria-checked", "true");
  await page.getByLabel("Message", { exact: true }).fill("What does http://127.0.0.1:4010/ sell?");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText(/The site sells Widget and Gadget \(investigation /)).toBeVisible({ timeout: 90_000 });
  expect(invId).toMatch(/\S/);
  // Markdown renders as elements; HTML in a reply stays text
  const reply = page.getByTestId("chat-log");
  await expect(reply.locator("li strong", { hasText: "Widget" })).toBeVisible(); await expect(reply.locator("li code", { hasText: "/products/gadget" })).toBeVisible();
  await expect(reply.getByText('<img src=x onerror="window.__xss=1">')).toBeVisible(); expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();

  // the trace shows the real steps, all finished
  const trace = page.getByTestId("chat-trace").last(); await trace.locator("summary").click();
  await expect(trace).toContainText("analyze_url"); await expect(trace).toContainText("sub1 · reverse"); await expect(trace).toContainText("sub1 · search_investigation");
  await expect(trace.getByLabel("failed")).toHaveCount(0);
  // the orchestrator offered its tools; the subagent got the analysis tools but not delegate/rebuild
  const main = seen.find((r) => !/a subagent of OmniForge/.test(sysText(r)))!; const sub = seen.find((r) => /a subagent of OmniForge/.test(sysText(r)))!;
  expect(main.tools!.map((t) => t.function.name)).toEqual(expect.arrayContaining(["analyze_url", "delegate", "rebuild_app", "search_investigation"]));
  expect(sub.tools!.map((t) => t.function.name)).not.toContain("delegate"); expect(sub.tools!.map((t) => t.function.name)).not.toContain("rebuild_app");
  // site-derived content reached the model fenced
  const analysed = main && seen.map((r) => r.messages.filter((m) => m.role === "tool").map((m) => String(m.content))).flat().find((t) => t.startsWith("Analysis finished"))!;
  expect(analysed).toContain("<<<UNTRUSTED_DATA"); expect(analysed).toContain("/products");

  // the analysis is a real investigation, and the conversation survives a reload
  await page.goto("/#/investigations"); await expect(page.getByText("127.0.0.1:4010").first()).toBeVisible();
  await page.goto("/#/chat"); await expect(page.getByText(/The site sells Widget and Gadget/)).toBeVisible();
  await expect(page.getByRole("button", { name: "What does http://127.0.0.1:4010/ sell?", exact: true })).toBeVisible();
  noErrors(errors);
});

test("AI Chat single model: attached text is sent fenced as untrusted, without tools", async ({ page }) => {
  const errors = await prepare(page, mockModelSettings);
  await page.addInitScript((p) => { try { localStorage.setItem("omniforge.providers", JSON.stringify(p)); } catch { /* sandboxed frame */ } }, mockProvider);
  let body: Req | undefined;
  await page.route("http://127.0.0.1:4599/v1/chat/completions", async (route) => { body = JSON.parse(route.request().postData() ?? "{}"); return say(route, "It calls the cart API."); });
  await page.goto("/#/chat");
  await page.getByRole("radio", { name: "Single model" }).click();
  await page.locator('input[type="file"][aria-label="Attach files"]').setInputFiles({ name: "app.js", mimeType: "text/javascript", buffer: Buffer.from("fetch('/api/cart')") });
  await expect(page.getByLabel("Attached files")).toContainText("app.js");
  await page.getByLabel("Message", { exact: true }).fill("What does this do?"); await page.getByLabel("Message", { exact: true }).press("Enter");
  await expect(page.getByText("It calls the cart API.")).toBeVisible({ timeout: 30_000 });
  const last = String(body!.messages.at(-1)!.content);
  expect(last).toMatch(/^<<<UNTRUSTED_DATA label="attachment:app.js"/); expect(last).toContain("fetch('/api/cart')"); expect(last.endsWith("What does this do?")).toBe(true);
  expect(body!.tools).toBeUndefined();
  await expect(page.getByLabel("Attached files")).toHaveCount(0); // cleared after sending
  noErrors(errors);
});

test("AI Chat single model: attached screenshot shows a thumbnail and is sent as an image_url part to a vision model", async ({ page }) => {
  const errors = await prepare(page, mockModelSettings);
  const providers = [{ ...mockProvider[0], manualModels: [{ id: "mock-vision", name: "Mock Vision", capabilities: ["chat", "tools", "vision"] }] }];
  await page.addInitScript((p) => { try { localStorage.setItem("omniforge.providers", JSON.stringify(p)); } catch { /* sandboxed frame */ } }, providers);
  let body: { model: string; messages: { role: string; content: unknown }[] } | undefined;
  await page.route("http://127.0.0.1:4599/v1/chat/completions", async (route) => { body = JSON.parse(route.request().postData() ?? "{}"); return say(route, "A login form."); });
  await page.goto("/#/chat");
  await page.getByRole("radio", { name: "Single model" }).click();
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  await page.locator('input[type="file"][aria-label="Attach files"]').setInputFiles({ name: "shot.png", mimeType: "image/png", buffer: png });
  await expect(page.getByTestId("chat-image-thumb")).toHaveCount(1);
  await page.getByRole("combobox", { name: "Model" }).click(); await page.getByRole("option", { name: /mock-scripted-coder/ }).click();
  await expect(page.getByTestId("chat-vision-notice")).toBeVisible();
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
  await page.getByRole("combobox", { name: "Model" }).click(); await page.getByRole("option", { name: /Mock Vision/ }).click();
  await expect(page.getByTestId("chat-vision-notice")).toHaveCount(0);
  await page.getByLabel("Message", { exact: true }).fill("What is on screen?"); await page.getByLabel("Message", { exact: true }).press("Enter");
  await expect(page.getByText("A login form.")).toBeVisible({ timeout: 30_000 });
  const content = body!.messages.at(-1)!.content as { type: string; text?: string; image_url?: { url: string } }[];
  expect(Array.isArray(content)).toBe(true);
  expect(content[0]).toMatchObject({ type: "text", text: "What is on screen?" });
  expect(content.find((p) => p.type === "image_url")?.image_url?.url).toBe(`data:image/png;base64,${png.toString("base64")}`);
  noErrors(errors);
});

const withMock = (page: Page) => page.addInitScript((p) => { try { localStorage.setItem("omniforge.providers", JSON.stringify(p)); } catch { /* sandboxed frame */ } }, mockProvider);

test("AI Chat: / opens a keyboard menu that inserts a template; the current text can be saved as a prompt", async ({ page }) => {
  const errors = await prepare(page, mockModelSettings); await withMock(page);
  await page.goto("/#/chat");
  await expect(page.getByTestId("chat-starters").getByRole("button")).toHaveCount(4);
  const box = page.getByRole("textbox", { name: "Message", exact: true }); const menu = page.getByRole("listbox", { name: "Commands and saved prompts" });
  await box.fill("/");
  await expect(menu.getByRole("option")).toHaveCount(6);
  await box.pressSequentially("re");
  await expect(menu.getByRole("option")).toHaveCount(2);
  await box.press("ArrowDown"); await expect(menu.getByRole("option", { name: /\/rebuild/ })).toHaveAttribute("aria-selected", "true");
  await box.press("Enter");
  await expect(box).toHaveValue("Rebuild the main flow of my latest investigation in Next.js"); await expect(menu).toHaveCount(0);
  await box.fill("/analyze https://example.org"); await box.press("Enter");
  await expect(box).toHaveValue("Analyse https://example.org and list its features with evidence");
  await box.fill("/sb"); await box.press("Escape"); await expect(menu).toHaveCount(0); await expect(box).toHaveValue("/sb");
  // save the current text as a prompt, then reuse it with /name
  await box.fill("Summarise the security headers of my latest investigation");
  await page.getByRole("button", { name: "Save as prompt" }).click();
  expect(await page.evaluate(() => localStorage.getItem("omniforge.chat.prompts"))).toContain("summarise-the-security-headers");
  await box.fill("/summ"); await expect(menu.getByRole("option")).toHaveCount(1); await box.press("Tab");
  await expect(box).toHaveValue("Summarise the security headers of my latest investigation");
  noErrors(errors);
});

test("AI Chat: copy, regenerate with the same history, and edit & resend", async ({ page }) => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  const errors = await prepare(page, mockModelSettings); await withMock(page);
  const bodies: Req[] = [];
  await page.route("http://127.0.0.1:4599/v1/chat/completions", async (route) => { bodies.push(JSON.parse(route.request().postData() ?? "{}")); return say(route, `Answer number ${bodies.length}`); });
  await page.goto("/#/chat");
  await page.getByRole("radio", { name: "Single model" }).click();
  const box = page.getByRole("textbox", { name: "Message", exact: true });
  await box.fill("Hello there"); await box.press("Enter");
  await expect(page.getByText("Answer number 1")).toBeVisible({ timeout: 30_000 });
  const answer = page.getByTestId("chat-message").last(); await answer.hover();
  await answer.getByRole("button", { name: "Copy text" }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("Answer number 1");
  await answer.getByRole("button", { name: "Regenerate answer" }).click();
  await expect(page.getByText("Answer number 2")).toBeVisible({ timeout: 30_000 }); await expect(page.getByText("Answer number 1")).toHaveCount(0);
  expect(bodies).toHaveLength(2); expect(bodies[1]!.messages).toEqual(bodies[0]!.messages);
  await expect(page.getByTestId("chat-message")).toHaveCount(2);
  // edit the user message: later messages are dropped and the edited text is sent with the earlier history
  const question = page.getByTestId("chat-message").first(); await question.hover();
  await question.getByRole("button", { name: "Edit and resend" }).click();
  await page.getByRole("textbox", { name: "Edited prompt" }).fill("Hello again");
  await page.getByRole("button", { name: "Save & resend" }).click();
  await expect(page.getByText("Answer number 3")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("chat-message")).toHaveCount(2); await expect(page.getByTestId("chat-log").getByText("Hello there")).toHaveCount(0);
  expect(bodies[2]!.messages.length).toBe(bodies[0]!.messages.length); expect(String(bodies[2]!.messages.at(-1)!.content)).toBe("Hello again");
  noErrors(errors);
});

test("AI Chat sidebar: rename and pin persist after reload, search filters, export downloads Markdown", async ({ page }) => {
  const errors = await prepare(page, mockModelSettings); await withMock(page);
  await page.route("http://127.0.0.1:4599/v1/chat/completions", async (route) => { const r = JSON.parse(route.request().postData() ?? "{}") as Req; return say(route, `Reply to ${String(r.messages.at(-1)!.content)}`); });
  await page.goto("/#/chat");
  await page.getByRole("radio", { name: "Single model" }).click();
  const box = page.getByRole("textbox", { name: "Message", exact: true });
  await box.fill("First question"); await box.press("Enter"); await expect(page.getByText("Reply to First question")).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "New chat" }).click();
  await box.fill("Second question"); await box.press("Enter"); await expect(page.getByText("Reply to Second question")).toBeVisible({ timeout: 30_000 });
  const items = page.getByTestId("chat-item");
  await expect(items).toHaveCount(2); await expect(items.first()).toContainText("Second question");
  await items.nth(1).hover(); await page.getByRole("button", { name: "Rename chat First question" }).click();
  await page.getByRole("textbox", { name: "Chat name" }).fill("Renamed chat"); await page.getByRole("textbox", { name: "Chat name" }).press("Enter");
  await page.getByRole("button", { name: "Pin chat Renamed chat" }).click();
  await expect(items.first()).toContainText("Renamed chat");
  await page.waitForTimeout(800); // project writes are debounced
  await page.reload();
  await expect(items.first()).toContainText("Renamed chat"); await expect(page.getByRole("button", { name: "Unpin chat Renamed chat" })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("searchbox", { name: "Search chats" }).fill("second");
  await expect(items).toHaveCount(1); await expect(items.first()).toContainText("Second question");
  await page.getByRole("searchbox", { name: "Search chats" }).fill("");
  await items.first().hover();
  const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Export chat Renamed chat" }).click()]);
  expect(dl.suggestedFilename()).toBe("renamed-chat.md");
  const md = await readFile((await dl.path())!, "utf8");
  expect(md).toContain("# Renamed chat"); expect(md).toContain("## You"); expect(md).toContain("First question"); expect(md).toContain("Reply to First question");
  noErrors(errors);
});
