import { expect, test, type Locator, type Page, type Route } from "@playwright/test";
import { mockModelSettings, mockProvider, noErrors, prepare } from "./helpers";

/** Paste and drop anything into every prompt box: screenshots arrive at the provider as image parts, text files as fenced text. */

type Body = { model: string; messages: { role: string; content: unknown }[] };
const say = (route: Route, text: string) => route.fulfill({ status: 200, headers: { "content-type": "text/event-stream", "access-control-allow-origin": "*" }, body: [{ choices: [{ index: 0, delta: { content: text } }] }, { choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 3, completion_tokens: 2 } }].map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n" });
const PNG_1x1 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const visionProviders = [{ ...mockProvider[0], manualModels: [{ id: "mock-vision", name: "Mock Vision", capabilities: ["chat", "tools", "vision"] }] }];
const withProviders = (page: Page, p: unknown) => page.addInitScript((x) => { try { localStorage.setItem("omniforge.providers", JSON.stringify(x)); } catch { /* sandboxed frame */ } }, p);

/** Dispatch a real ClipboardEvent whose DataTransfer carries files (base64 PNGs or text) and/or plain text. */
async function paste(target: Locator, o: { files?: { name: string; type: string; b64?: string; text?: string; canvas?: { w: number; h: number } }[]; text?: string }) {
  await target.evaluate(async (el, o) => {
    const dt = new DataTransfer();
    for (const f of o.files ?? []) {
      let blob: Blob;
      if (f.canvas) { const c = document.createElement("canvas"); c.width = f.canvas.w; c.height = f.canvas.h; const g = c.getContext("2d")!; g.fillStyle = "#3366ff"; g.fillRect(0, 0, c.width, c.height); g.fillStyle = "#fff"; g.font = "64px sans-serif"; g.fillText("Login form", 40, 120); blob = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), "image/png")); }
      else if (f.b64) blob = new Blob([Uint8Array.from(atob(f.b64), (ch) => ch.charCodeAt(0))], { type: f.type });
      else blob = new Blob([f.text ?? ""], { type: f.type });
      dt.items.add(new File([blob], f.name, { type: f.type }));
    }
    if (o.text) dt.setData("text/plain", o.text);
    (el as HTMLElement).focus();
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  }, o);
}
/** Synthetic drag-and-drop of files onto an element. */
async function drop(target: Locator, files: { name: string; type: string; b64?: string; text?: string }[]) {
  await target.evaluate((el, files) => {
    const dt = new DataTransfer();
    for (const f of files) dt.items.add(new File([f.b64 ? Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0)) : (f.text ?? "")], f.name, { type: f.type }));
    el.dispatchEvent(new DragEvent("dragenter", { dataTransfer: dt, bubbles: true, cancelable: true }));
    el.dispatchEvent(new DragEvent("dragover", { dataTransfer: dt, bubbles: true, cancelable: true }));
    el.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }));
  }, files);
}
const imageUrls = (b?: Body) => ((b?.messages.at(-1)?.content ?? []) as { type: string; image_url?: { url: string } }[]).filter?.((p) => p.type === "image_url").map((p) => p.image_url!.url) ?? [];
/** Width × height from a base64 PNG's IHDR. */
const pngSize = (dataUrl: string) => { const b = Buffer.from(dataUrl.split(",")[1]!, "base64"); return { w: b.readUInt32BE(16), h: b.readUInt32BE(20), type: dataUrl.slice(5, dataUrl.indexOf(";")) }; };

test("AI Chat: paste a screenshot, a large image (downscaled to 1568 px) and plain text; images reach the provider request", async ({ page }) => {
  const errors = await prepare(page, mockModelSettings); await withProviders(page, visionProviders);
  let body: Body | undefined;
  await page.route("http://127.0.0.1:4599/v1/chat/completions", async (route) => { body = JSON.parse(route.request().postData() ?? "{}"); return say(route, "I see a login form."); });
  await page.goto("/#/chat");
  await page.getByRole("radio", { name: "Single model" }).click();
  await page.getByRole("combobox", { name: "Model" }).click(); await page.getByRole("option", { name: /Mock Vision/ }).click();
  const box = page.getByRole("textbox", { name: "Message", exact: true });
  // plain text and HTML clipboard content still paste as text (no attachment)
  await paste(box, { text: "plain words" });
  await expect(page.getByTestId("chat-attachments")).toHaveCount(0);
  // a pasted screenshot (small: sent byte-for-byte) and a big one (downscaled client-side)
  await paste(box, { files: [{ name: "image.png", type: "image/png", b64: PNG_1x1 }] });
  await paste(box, { files: [{ name: "image.png", type: "image/png", canvas: { w: 3000, h: 1000 } }] });
  await expect(page.getByTestId("chat-image-thumb")).toHaveCount(2);
  await expect(page.getByTestId("chat-chip").nth(1)).toContainText("1568×523");
  await expect(page.getByTestId("chat-chip").nth(1)).toContainText("downscaled from 3000×1000");
  await expect(page.getByTestId("chat-chip").first()).toContainText(/^Pasted image/);
  await box.fill("What is on screen?"); await box.press("Enter");
  await expect(page.getByText("I see a login form.")).toBeVisible({ timeout: 30_000 });
  const urls = imageUrls(body);
  expect(urls).toHaveLength(2);
  expect(urls[0]).toBe(`data:image/png;base64,${PNG_1x1}`);
  expect(pngSize(urls[1]!)).toEqual({ w: 1568, h: 523, type: "image/png" }); // PNG kept for a screenshot
  await expect(page.getByTestId("chat-attachments")).toHaveCount(0); // cleared after sending
  noErrors(errors);
});

test("AI Chat: drag-drop an image and a code file; a model without vision warns, offers switch / send anyway, and never drops the images", async ({ page }) => {
  const errors = await prepare(page, mockModelSettings); await withProviders(page, visionProviders);
  const bodies: Body[] = [];
  await page.route("http://127.0.0.1:4599/v1/chat/completions", async (route) => { bodies.push(JSON.parse(route.request().postData() ?? "{}")); return say(route, `answer ${bodies.length}`); });
  await page.goto("/#/chat");
  await page.getByRole("radio", { name: "Single model" }).click();
  await page.getByRole("combobox", { name: "Model" }).click(); await page.getByRole("option", { name: /mock-scripted-coder/ }).click();
  await drop(page.getByTestId("chat-composer"), [{ name: "shot.png", type: "image/png", b64: PNG_1x1 }, { name: "app.ts", type: "", text: "export const cart = () => fetch('/api/cart');" }]);
  await expect(page.getByTestId("chat-image-thumb")).toHaveCount(1);
  await expect(page.getByLabel("Attached files")).toContainText("app.ts");
  const notice = page.getByTestId("chat-vision-notice");
  await expect(notice).toContainText("can't read images");
  await expect(notice.getByRole("button", { name: "Switch to Mock Vision" })).toBeVisible();
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("Review this");
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
  await notice.getByRole("button", { name: "Include images anyway" }).click();
  await expect(notice).toContainText("sent anyway");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText("answer 1")).toBeVisible({ timeout: 30_000 });
  expect(bodies[0]!.model).toBe("mock-scripted-coder");
  const content = bodies[0]!.messages.at(-1)!.content as { type: string; text?: string }[];
  expect(content[0]!.text).toMatch(/^<<<UNTRUSTED_DATA label="attachment:app.ts"/); expect(content[0]!.text).toContain("fetch('/api/cart')");
  expect(imageUrls(bodies[0])).toEqual([`data:image/png;base64,${PNG_1x1}`]);
  // switching model instead
  await paste(page.getByRole("textbox", { name: "Message", exact: true }), { files: [{ name: "image.png", type: "image/png", b64: PNG_1x1 }] });
  await page.getByTestId("chat-vision-notice").getByRole("button", { name: "Switch to Mock Vision" }).click();
  await expect(page.getByTestId("chat-vision-notice")).toHaveCount(0);
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("And now?"); await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText("answer 2")).toBeVisible({ timeout: 30_000 });
  expect(bodies[1]!.model).toBe("mock-vision"); expect(imageUrls(bodies[1])).toHaveLength(1);
  noErrors(errors);
});

test("AI Chat Steer box: a screenshot pasted mid-stream goes with the steering note", async ({ page }) => {
  const errors = await prepare(page, mockModelSettings); await withProviders(page, visionProviders);
  const bodies: Body[] = [];
  await page.route("http://127.0.0.1:4599/v1/chat/completions", async (route) => {
    bodies.push(JSON.parse(route.request().postData() ?? "{}"));
    if (bodies.length === 1) { await new Promise((r) => setTimeout(r, 8_000)); return say(route, "slow first answer").catch(() => {}); }
    return say(route, "Steered answer with the screenshot.");
  });
  await page.goto("/#/chat");
  await page.getByRole("radio", { name: "Single model" }).click();
  await page.getByRole("combobox", { name: "Model" }).click(); await page.getByRole("option", { name: /Mock Vision/ }).click();
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("Build a page"); await page.getByRole("button", { name: "Send", exact: true }).click();
  const steer = page.getByTestId("chat-steer");
  await expect(steer).toBeVisible();
  await paste(steer.getByLabel("Steer", { exact: true }), { files: [{ name: "image.png", type: "image/png", b64: PNG_1x1 }] });
  await expect(page.getByTestId("steer-image-thumb")).toHaveCount(1);
  await steer.getByLabel("Steer", { exact: true }).fill("Match this design");
  await steer.getByRole("button", { name: "Steer" }).click();
  await expect(page.getByText("Steered answer with the screenshot.")).toBeVisible({ timeout: 30_000 });
  const last = bodies.at(-1)!; const content = last.messages.at(-1)!.content as { type: string; text?: string }[];
  expect(content[0]).toMatchObject({ type: "text", text: "Match this design" });
  expect(imageUrls(last)).toEqual([`data:image/png;base64,${PNG_1x1}`]);
  noErrors(errors);
});

test("AI Studio chat and the Workspace AI tab: pasted screenshots reach the request", async ({ page }) => {
  const errors = await prepare(page, mockModelSettings); await withProviders(page, visionProviders);
  const bodies: Body[] = [];
  await page.route("http://127.0.0.1:4599/v1/chat/completions", async (route) => { bodies.push(JSON.parse(route.request().postData() ?? "{}")); return say(route, "mock answer"); });
  // AI Studio → Chat
  await page.goto("/#/studio?tab=chat");
  await page.getByRole("combobox", { name: "Model" }).click(); await page.getByRole("option", { name: /Mock Vision/ }).click();
  const box = page.getByTestId("studio-chat").getByRole("textbox", { name: "Message" });
  await paste(box, { files: [{ name: "image.png", type: "image/png", b64: PNG_1x1 }, { name: "notes.md", type: "text/markdown", text: "# Spec\nA login form" }] });
  await expect(page.getByTestId("studio-chat-image-thumb")).toHaveCount(1);
  await box.fill("Describe it"); await box.press("Enter");
  await expect(page.getByTestId("studio-chat").getByText("mock answer")).toBeVisible({ timeout: 30_000 });
  expect(imageUrls(bodies.at(-1))).toEqual([`data:image/png;base64,${PNG_1x1}`]);
  expect(((bodies.at(-1)!.messages.at(-1)!.content as { text?: string }[])[0]!.text)).toContain('label="attachment:notes.md"');

  // Workspace → AI tab: the routed code model (no vision) warns; "Include images anyway" sends the image with the Explain request
  await page.goto("/#/workspace");
  await expect(page.getByText("This workspace is empty")).toBeVisible({ timeout: 15_000 });
  await page.locator("input[type=file]").first().setInputFiles({ name: "app.js", mimeType: "text/javascript", buffer: Buffer.from("const a = 1;\n") });
  await page.getByText("app.js").first().click();
  await page.getByRole("tab", { name: /^AI/ }).click();
  const describe = page.getByLabel("Describe the change");
  await paste(describe, { files: [{ name: "image.png", type: "image/png", b64: PNG_1x1 }] });
  await expect(page.getByTestId("ai-panel-image-thumb")).toHaveCount(1);
  const notice = page.getByTestId("ai-panel-vision-notice");
  await expect(notice).toContainText("can't read images");
  await notice.getByRole("button", { name: "Include images anyway" }).click();
  const n = bodies.length;
  await page.getByRole("button", { name: "Explain" }).click();
  await expect(page.getByTestId("ai-answer")).toContainText("mock answer", { timeout: 20_000 });
  expect(bodies.length).toBe(n + 1);
  expect(imageUrls(bodies.at(-1))).toEqual([`data:image/png;base64,${PNG_1x1}`]);
  // drop also works on the Workspace box
  await drop(page.getByTestId("ai-panel-composer"), [{ name: "drop.png", type: "image/png", b64: PNG_1x1 }]);
  await expect(page.getByTestId("ai-panel-chip").filter({ hasText: "drop.png" })).toBeVisible();
  noErrors(errors);
});
