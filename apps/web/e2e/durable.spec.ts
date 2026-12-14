import { expect, test, type Page, type Route } from "@playwright/test";
import { mockModelSettings, mockProvider, noErrors, prepare } from "./helpers";

/**
 * Work is never lost: an answer keeps going when you switch sections, survives a reload (interrupted, then Continue), is
 * fully traced in History, and files an AI run wrote can be rewound.
 */
type Req = { messages: { role: string; content: string }[] };
const sse = (route: Route, chunks: unknown[]) => route.fulfill({ status: 200, headers: { "content-type": "text/event-stream", "access-control-allow-origin": "*" }, body: chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n" });
const say = (route: Route, text: string, finish: "stop" | "length" = "stop") => sse(route, [{ choices: [{ index: 0, delta: { content: text } }] }, { choices: [{ index: 0, delta: {}, finish_reason: finish }], usage: { prompt_tokens: 10, completion_tokens: 5 } }]);

async function setup(page: Page) {
  const errors = await prepare(page, mockModelSettings);
  await page.addInitScript((p) => { try { localStorage.setItem("omniforge.providers", JSON.stringify(p)); localStorage.setItem("omniforge.ack", "1"); } catch { /* sandboxed frame */ } }, mockProvider);
  page.on("dialog", (d) => void d.accept()); // the "a run is still going, leave?" prompt on reload
  return errors;
}
const ask = async (page: Page, q: string) => {
  await page.getByRole("radio", { name: "Single model" }).click();
  await page.getByLabel("Message", { exact: true }).fill(q);
  await page.getByRole("button", { name: "Send", exact: true }).click();
};

test("an answer keeps going while you are in another section, shows in the top bar, and is traced in History", async ({ page }) => {
  const errors = await setup(page);
  let release!: () => void; const held = new Promise<void>((r) => { release = r; });
  await page.route("http://127.0.0.1:4599/v1/chat/completions", async (route) => { await held; return say(route, "Finished essay: the long answer arrived."); });
  await page.goto("/#/chat");
  await ask(page, "Write a long essay");
  await expect(page.getByTestId("chat-live")).toBeVisible();

  // leave AI Chat while the model is still answering
  await page.goto("/#/tools");
  await expect(page.getByTestId("jobs-indicator")).toHaveAttribute("aria-label", /1 AI run going/);
  await page.getByTestId("jobs-indicator").click();
  await expect(page.getByTestId("ai-runs")).toContainText("Write a long essay");
  await page.keyboard.press("Escape");

  // come back: still live, with Stop
  await page.goto("/#/chat");
  await expect(page.getByTestId("chat-live")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Stop/ }).first()).toBeVisible();

  // it finishes while we are elsewhere again: the answer is saved and a notice offers to open it
  await page.goto("/#/tools");
  release();
  await expect(page.getByText(/finished/i).first()).toBeVisible({ timeout: 20_000 });
  await page.goto("/#/chat");
  await expect(page.getByText("Finished essay: the long answer arrived.")).toBeVisible();
  await expect(page.getByTestId("chat-live")).toHaveCount(0);

  // History has the run with its text
  await page.goto("/#/history");
  await page.getByTestId("history-list").getByRole("button", { name: /Write a long essay/ }).click();
  await expect(page.getByTestId("history-run")).toContainText("done");
  await expect(page.getByTestId("history-text")).toContainText("Finished essay: the long answer arrived.");
  await page.getByTestId("history-scrubber").fill("1"); // just after the start: nothing written yet
  await expect(page.getByTestId("history-text")).toContainText("nothing written yet");
  noErrors(errors);
});

test("a reload mid-answer keeps the partial answer, marks it interrupted, and Continue finishes it", async ({ page }) => {
  const errors = await setup(page);
  let calls = 0; let hold = true;
  await page.route("http://127.0.0.1:4599/v1/chat/completions", async (route) => {
    calls++;
    const r = JSON.parse(route.request().postData() ?? "{}") as Req;
    const continuing = r.messages.some((m) => m.role === "assistant" && String(m.content).includes("Part one of the answer."));
    if (!continuing) return say(route, "Part one of the answer.", "length"); // hit the output limit: the app asks for the rest
    if (hold) return; // the continuation never arrives before the reload
    return say(route, " Part two, the end.");
  });
  await page.goto("/#/chat");
  await ask(page, "Explain everything");
  await expect(page.getByTestId("chat-live")).toContainText("Part one of the answer.");
  await expect.poll(() => calls).toBeGreaterThanOrEqual(2); // the automatic continuation request was sent
  await page.waitForTimeout(1_500); // the journal writes about every 0.7 s

  hold = false;
  await page.reload();
  const log = page.getByTestId("chat-log");
  await expect(log).toContainText("Part one of the answer.", { timeout: 15_000 });
  await expect(log).toContainText("interrupted");
  await expect(page.getByRole("button", { name: "Explain everything", exact: true })).toBeVisible(); // the question is there too

  await expect(page.getByText("mock-scripted-coder").first()).toBeVisible(); // the model list has loaded
  await page.getByTestId("chat-continue").getByRole("button", { name: "Continue" }).click();
  await expect(log).toContainText("Part one of the answer. Part two, the end.", { timeout: 20_000 });
  await expect(log).not.toContainText("interrupted:");
  await expect(page.getByTestId("chat-continue")).toHaveCount(0);

  // after another reload nothing is duplicated
  await page.reload();
  await expect(log).toContainText("Part two, the end.");
  await expect(log.getByText(/Part one of the answer/)).toHaveCount(1);
  noErrors(errors);
});

test("History shows a file an AI run wrote, its diff, and rewinds the workspace (with undo)", async ({ page }) => {
  const errors = await setup(page);
  let n = 0;
  await page.route("http://127.0.0.1:4599/v1/chat/completions", async (route) => { n++; return say(route, `Here it is.\n\n\`\`\`html index.html\n<h1>Version ${n === 1 ? "one" : "two"}</h1>\n\`\`\`\n`); });
  await page.goto("/#/chat");
  await ask(page, "Make a page");
  await expect(page.getByTestId("chat-log")).toContainText("Version one");
  await page.getByLabel("Message", { exact: true }).fill("Change the heading");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByTestId("chat-log")).toContainText("Version two");

  await page.goto("/#/history");
  const list = page.getByTestId("history-list");
  await list.getByRole("button", { name: /Make a page/ }).first().click(); // newest first: the second answer
  const events = page.getByTestId("history-events");
  await expect(events).toContainText(/Changed chat\/.+\/index\.html/);
  await events.getByRole("button", { name: /^Diff / }).click();
  await expect(page.getByTestId("history-diff")).toContainText("- <h1>Version one</h1>");
  await expect(page.getByTestId("history-diff")).toContainText("+ <h1>Version two</h1>");

  // rewind to the end of the first answer: the file goes back to version one
  await list.getByRole("button", { name: /Make a page/ }).nth(1).click();
  await page.getByTestId("history-rewind").click();
  await expect(page.getByTestId("rewind-preview")).toContainText(/restore chat\/.+\/index\.html/);
  await page.getByTestId("rewind-preview").getByRole("button", { name: "Rewind", exact: true }).click();
  await expect(page.getByText("Workspace rewound: 1 file changed.")).toBeVisible();
  await list.getByRole("button", { name: /Rewound the workspace/ }).click();
  await events.getByRole("button", { name: /^Diff / }).click();
  await expect(page.getByTestId("history-diff")).toContainText("- <h1>Version two</h1>");
  await expect(page.getByTestId("history-diff")).toContainText("+ <h1>Version one</h1>");

  // undo the rewind: version two again
  await page.getByRole("button", { name: "Undo this rewind" }).click();
  await expect(page.getByText(/Undone \(1 file\)/)).toBeVisible();
  await expect(list.getByRole("button", { name: /Rewound the workspace/ })).toHaveCount(2);
  await list.getByRole("button", { name: /Rewound the workspace/ }).first().click();
  await events.getByRole("button", { name: /^Diff / }).click();
  await expect(page.getByTestId("history-diff")).toContainText("+ <h1>Version two</h1>");
  noErrors(errors);
});
