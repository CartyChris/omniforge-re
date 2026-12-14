import { readFile } from "node:fs/promises";
import { strFromU8, unzipSync } from "fflate";
import { expect, test, type Download, type Route } from "@playwright/test";
import { mockModelSettings, mockProvider, noErrors, prepare } from "./helpers";

const say = (route: Route, text: string) => route.fulfill({ status: 200, headers: { "content-type": "text/event-stream", "access-control-allow-origin": "*" },
  body: [{ choices: [{ index: 0, delta: { content: text } }] }, { choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5 } }].map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n" });
const bytes = async (d: Download) => new Uint8Array(await readFile((await d.path())!));

test("any single piece of work exports and comes back: a chat (JSON → import), a recorded run (ZIP → import), a workspace folder (ZIP)", async ({ page }) => {
  test.setTimeout(120_000);
  const errors = await prepare(page, mockModelSettings);
  await page.addInitScript((p) => { try { localStorage.setItem("omniforge.providers", JSON.stringify(p)); } catch { /* sandboxed frame */ } }, mockProvider);
  await page.route("http://127.0.0.1:4599/v1/chat/completions", (route) => say(route, "Exported answer: the page is ready."));

  // a chat with a reply
  await page.goto("/#/chat");
  await page.getByRole("radio", { name: "Single model" }).click();
  await page.getByLabel("Message", { exact: true }).fill("Plan a landing page");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByTestId("chat-log").getByText("Exported answer: the page is ready.")).toBeVisible({ timeout: 30_000 });

  // chat → JSON
  await page.getByRole("button", { name: "Export this chat" }).click();
  const [chatDl] = await Promise.all([page.waitForEvent("download"), page.getByRole("menuitem", { name: /^JSON/ }).click()]);
  expect(chatDl.suggestedFilename()).toMatch(/^chat-.*\.json$/);
  const chat = JSON.parse(strFromU8(await bytes(chatDl)));
  expect(chat.kind).toBe("omniforge.chat");
  expect(chat.conversation.messages.map((m: { role: string }) => m.role)).toEqual(["user", "assistant"]);
  expect(chat.conversation.messages[1].content).toContain("Exported answer");

  // … and back in as a new chat
  await page.getByLabel("Import chat").setInputFiles({ name: chatDl.suggestedFilename(), mimeType: "application/json", buffer: Buffer.from(await bytes(chatDl)) });
  await expect(page.getByTestId("chat-list").getByText(/\(imported\)/)).toBeVisible();
  await expect(page.getByTestId("chat-log").getByText("Exported answer: the page is ready.")).toBeVisible();

  // the chat's run → ZIP with transcript and re-importable run.json
  await page.goto("/#/history");
  const item = page.getByTestId("history-list").getByRole("button", { name: /Plan a landing page/ }).first();
  await item.click();
  await page.getByRole("button", { name: "Export this run" }).click();
  const [runDl] = await Promise.all([page.waitForEvent("download"), page.getByRole("menuitem", { name: /^Run ZIP/ }).click()]);
  const z = unzipSync(await bytes(runDl));
  expect(Object.keys(z)).toEqual(expect.arrayContaining(["run.json", "transcript.md"]));
  const runJson = JSON.parse(strFromU8(z["run.json"]!));
  expect(runJson.kind).toBe("omniforge.run"); expect(runJson.run.kind).toBe("chat");
  expect(strFromU8(z["transcript.md"]!)).toContain("Exported answer: the page is ready.");

  // delete it, then import the ZIP: the run is back
  page.once("dialog", (d) => void d.accept());
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByTestId("history-list").getByRole("button", { name: /Plan a landing page/ })).toHaveCount(0);
  await page.locator("input[type=file][accept*='.zip']").setInputFiles({ name: runDl.suggestedFilename(), mimeType: "application/zip", buffer: Buffer.from(await bytes(runDl)) });
  await expect(page.getByText(/Imported 1 run/)).toBeVisible();
  await expect(page.getByTestId("history-list").getByRole("button", { name: /Plan a landing page/ })).toHaveCount(1);

  // a workspace folder → ZIP of just that folder
  await page.goto("/#/workspace");
  for (const p of ["site/index.html", "site/css/app.css", "other.txt"]) {
    await page.getByRole("button", { name: "New file" }).click();
    await page.getByLabel("File path").fill(p); await page.getByRole("button", { name: "OK" }).click();
  }
  const folder = page.getByTitle("site", { exact: true });
  await folder.hover();
  const [dirDl] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download folder site" }).click()]);
  expect(dirDl.suggestedFilename()).toBe("site.zip");
  expect(Object.keys(unzipSync(await bytes(dirDl))).sort()).toEqual(["site/css/app.css", "site/index.html"]);
  noErrors(errors);
});
