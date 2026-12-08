/**
 * Agent Teams end to end: a real team run (scripted model at :4599) that writes inside its scope and is refused outside it,
 * a QA agent that finds a real bug in the app it was given by driving the sandboxed preview, Jev (TypeSafe) as completion
 * gate + command-risk judge, Juice-1 (MagicPath) designs, and orchestrator-defined agents in AI Chat.
 * Only third-party services are mocked: TypeSafe and Juice via the browser's /api/forward request (whose shape is asserted).
 */
import { expect, test, type Page, type Route } from "@playwright/test";
import { mockModelSettings, mockProvider, noErrors, prepare } from "./helpers";

type Msg = { role: string; content: string; tool_call_id?: string };
type Req = { system?: string; messages: Msg[]; tools?: { function: { name: string } }[] };
const MODEL = "mock::mock-scripted-coder";
const sse = (route: Route, chunks: unknown[]) => route.fulfill({ status: 200, headers: { "content-type": "text/event-stream", "access-control-allow-origin": "*" }, body: chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n" });
let seq = 0;
const toolCall = (route: Route, name: string, args: unknown) => sse(route, [{ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: `call_${name}_${++seq}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] } }] }, { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 100, completion_tokens: 10 } }]);
const say = (route: Route, text: string) => sse(route, [{ choices: [{ index: 0, delta: { content: text } }] }, { choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5 } }]);
const sysText = (r: Req) => r.system ?? String(r.messages.find((m) => m.role === "system")?.content ?? "");
const agentOf = (r: Req) => /You are (.+?), one agent/.exec(sysText(r))?.[1];
const toolMsgs = (r: Req) => r.messages.filter((m) => m.role === "tool").map((m) => String(m.content));

async function setup(page: Page, o: { teams?: unknown; specialists?: unknown } = {}) {
  const errors = await prepare(page, mockModelSettings);
  await page.addInitScript((x) => { try { localStorage.setItem("omniforge.providers", JSON.stringify(x.p)); if (x.t) localStorage.setItem("omniforge:teams", JSON.stringify(x.t)); if (x.s) localStorage.setItem("omniforge:specialists", JSON.stringify(x.s)); } catch { /* sandboxed frame */ } }, { p: mockProvider, t: o.teams, s: o.specialists });
  return errors;
}
const agent = (p: Record<string, unknown>) => ({ kind: "code", model: MODEL, maxSteps: 12, role: "Do your part.", ...p });

/* The fixture app the Frontend agent writes: the "Add one" button adds TWO, and app.js throws on load (#total is missing). */
const INDEX = `<!doctype html><html><head><title>Counter</title></head><body><h1>Counter</h1><p id="count">0</p><button id="inc">Add one</button><script src="app.js"></script></body></html>`;
const APP = `let n = 0;\ndocument.getElementById("inc").addEventListener("click", () => { n += 2; document.getElementById("count").textContent = String(n); });\ndocument.getElementById("total").textContent = "0";\n`;

test("a team writes inside its scope, is refused outside it, and the QA agent finds the planted bug in the live preview", async ({ page }) => {
  const errors = await setup(page, { teams: [{ id: "tq", name: "Counter squad", description: "", agents: [
    agent({ id: "fe", name: "Frontend", tools: ["list_files", "write_file"], scope: ["web/**"] }),
    agent({ id: "qa", name: "QA tester", tools: ["preview_open", "preview_click", "preview_query", "preview_console"], scope: [], after: ["fe"] }),
  ] }] });
  const seen: Req[] = [];
  await page.route("http://127.0.0.1:4599/v1/chat/completions", async (route) => {
    const r = JSON.parse(route.request().postData() ?? "{}") as Req; seen.push(r);
    const t = toolMsgs(r); const who = agentOf(r);
    if (who === "Frontend") {
      if (t.length === 0) return toolCall(route, "write_file", { path: "web/index.html", content: INDEX });
      if (t.length === 1) return toolCall(route, "write_file", { path: "web/app.js", content: APP });
      if (t.length === 2) return toolCall(route, "write_file", { path: "server/app.js", content: "process.exit(1)" });
      return toolCall(route, "finish", { summary: "Wrote the counter app in web/." });
    }
    if (who === "QA tester") {
      if (t.length === 0) return toolCall(route, "preview_open", { path: "web/index.html" });
      if (t.length === 1) return toolCall(route, "preview_click", { selector: "text=Add one" });
      if (t.length === 2) return toolCall(route, "preview_query", { selector: "#count" });
      if (t.length === 3) return toolCall(route, "preview_console", {});
      const count = /"text": "(\d+)"/.exec(t[2]!)?.[1]; const err = /"errors": \[\s*"([^"]+)"/.exec(t[3]!)?.[1];
      return toolCall(route, "finish", { summary: `BUG: after one click on "Add one", #count shows ${count} (expected 1). Console error: ${err}` });
    }
    return say(route, "?");
  });

  await page.goto("/#/agents");
  await expect(page.getByRole("heading", { name: "Agent Teams" })).toBeVisible();
  await page.getByLabel("Goal").fill("Build a counter and test it");
  await page.getByRole("button", { name: "Launch team" }).click();
  await expect(page.getByTestId("team-status")).toContainText("Run ", { timeout: 15_000 });
  await expect(page.getByTestId("team-status")).toContainText(/Run (done|failed)/, { timeout: 90_000 });

  const fe = page.getByTestId("run-fe");
  await expect(fe).toContainText("done"); await expect(fe).toContainText("Files: web/index.html, web/app.js");
  await expect(fe).toContainText("Blocked outside scope: write server/app.js");
  const feTools = toolMsgs(seen.filter((r) => agentOf(r) === "Frontend").at(-1)!);
  expect(feTools[0]).toMatch(/^Wrote web\/index\.html/); expect(feTools[2]).toMatch(/^Error: server\/app\.js is outside Frontend's write scope \(web\/\*\*\)/);

  // the QA agent drove the real sandboxed preview: the click really ran the app's handler, the error really happened
  const qa = page.getByTestId("run-qa");
  await expect(qa).toContainText("done");
  await expect(qa.getByTestId("run-output")).toContainText('BUG: after one click on "Add one", #count shows 2 (expected 1)');
  await expect(qa.getByTestId("run-output")).toContainText(/Console error: .*(Cannot set properties of null|null)/);
  const qaTools = toolMsgs(seen.filter((r) => agentOf(r) === "QA tester").at(-1)!);
  expect(qaTools[0]).toBe("Opened web/index.html — title: “Counter”");
  expect(qaTools[1]).toContain('"clicked"');
  // QA agents were offered only their tools (+ finish)
  expect(seen.find((r) => agentOf(r) === "QA tester")!.tools!.map((x) => x.function.name).sort()).toEqual(["finish", "preview_click", "preview_console", "preview_open", "preview_query"]);
  // the preview stays an opaque-origin sandbox
  await expect(page.locator("iframe[data-testid=qa-preview]")).toHaveAttribute("sandbox", "allow-scripts allow-modals allow-pointer-lock allow-forms allow-popups");
  noErrors(errors.filter((e) => !/Cannot set properties of null|preview-frame/.test(e))); // the planted bug logs inside the preview
});

type Fwd = { url: string; method: string; headers: Record<string, string>; body?: string | null };

test("Jev (TypeSafe): key verified through the forwarder, completion gate sends work back, a dangerous command is refused", async ({ page }) => {
  const errors = await setup(page, {
    teams: [{ id: "tj", name: "Ops squad", description: "", agents: [agent({ id: "ops", name: "Ops", tools: ["run_command"], scope: [] })] }],
    specialists: { jev: { enabled: true, completion: true, commands: true, routing: false, threshold: 0.6 }, juice: { enabled: false } },
  });
  const fwd: Fwd[] = []; const gate = [0.2, 0.9];
  await page.route("**/api/forward", async (route) => {
    const f = JSON.parse(route.request().postData() ?? "{}") as Fwd; fwd.push(f);
    if (f.url === "https://api.typesafe.ai/v1/models") return route.fulfill({ json: { models: [{ name: "jev-latest", description: "System One", release_date: "2026-01-01" }] } });
    if (f.url === "https://api.typesafe.ai/v1/systemone") {
      const b = JSON.parse(f.body!);
      if (b.questions.risk) return route.fulfill({ json: { model: "jev-latest", answers: { risk: { type: "choice", choice: "dangerous", confidence: 0.95, probabilities: { safe: 0.01, needs_review: 0.04, dangerous: 0.95 } } }, usage: { input_tokens: 120, output_tokens: 12 } } });
      return route.fulfill({ json: { model: "jev-latest", answers: { done: { type: "noul", noul: gate.shift() } }, usage: { input_tokens: 120, output_tokens: 12 } } });
    }
    return route.fulfill({ status: 404, json: { detail: "unexpected" } });
  });
  const seen: Req[] = [];
  await page.route("http://127.0.0.1:4599/v1/chat/completions", async (route) => {
    const r = JSON.parse(route.request().postData() ?? "{}") as Req; seen.push(r); const t = toolMsgs(r);
    if (t.length === 0) return toolCall(route, "run_command", { command: "rm -rf ~" });
    if (t.length === 1) return toolCall(route, "finish", { summary: "first try" });
    return toolCall(route, "finish", { summary: "second try" });
  });

  await page.goto("/#/agents");
  await page.getByLabel("Jev (TypeSafe System One) API key").fill("ts-e2e-key");
  await page.getByRole("button", { name: "Verify & save" }).first().click();
  await expect(page.getByText(/Key works — models: jev-latest/)).toBeVisible();
  expect(fwd[0]).toMatchObject({ url: "https://api.typesafe.ai/v1/models", method: "GET", headers: { authorization: "Bearer ts-e2e-key" } });

  await page.getByLabel("Goal").fill("Tidy the home folder");
  await page.getByRole("button", { name: "Launch team" }).click();
  await expect(page.getByTestId("team-status")).toContainText(/Run (done|failed)/, { timeout: 60_000 });
  const ops = page.getByTestId("run-ops");
  await expect(ops).toContainText("done"); await expect(ops).toContainText("Completion gate: P(done)=0.90 — passed");
  const t = toolMsgs(seen.at(-1)!);
  expect(t[0]).toMatch(/^Denied: Jev classified this command as dangerous \(p=0\.95\)/);
  expect(t[1]).toMatch(/^Not accepted yet: jev-latest answered P\(done\)=0\.20/);
  const calls = fwd.filter((f) => f.url.endsWith("/v1/systemone")).map((f) => ({ h: f.headers, b: JSON.parse(f.body!) }));
  expect(calls).toHaveLength(3);
  for (const c of calls) { expect(c.h.authorization).toBe("Bearer ts-e2e-key"); expect(c.h["content-type"]).toBe("application/json"); expect(c.b.model).toBe("jev-latest"); }
  expect(calls[0]!.b).toMatchObject({ state: { agent: "Ops", shell_command: "rm -rf ~" }, questions: { risk: { type: "choice", criteria: { safe: expect.any(String), needs_review: expect.any(String), dangerous: expect.any(String) } } } });
  expect(calls[1]!.b).toMatchObject({ state: { agent: "Ops", agent_summary: "first try" }, questions: { done: { type: "noul", instructions: "Is the task done per these criteria?" } } });
  noErrors(errors);
});

test("Design with Juice-1: disclosed, approved, created with an Idempotency-Key, polled, saved and previewed; 402 is explained", async ({ page }) => {
  const errors = await setup(page, { specialists: { jev: { enabled: false }, juice: { enabled: true } } });
  const fwd: Fwd[] = []; let polls = 0; let broke = false;
  const gen = (status: string) => ({ id: "gen_8Kq2mZt4Rw9xLp3VbN7cHd1F", object: "generation", model: "juice-1", status, title: status === "completed" ? "Roastery" : null, warnings: [], error: null });
  await page.route("**/api/forward", async (route) => {
    const f = JSON.parse(route.request().postData() ?? "{}") as Fwd; fwd.push(f);
    const u = f.url.replace("https://api.tryjuice.ai/v1", "");
    if (u === "/me") return route.fulfill({ json: { api_key: { prefix: "jc_e2e", name: "e2e" }, active_jobs: 0, limits: { max_active_jobs: 12 } } });
    if (u === "/generations" && broke) return route.fulfill({ status: 402, json: { error: { code: "INSUFFICIENT_FUNDS", message: "Insufficient funds", request_id: "req_2", details: { billing_url: "https://tryjuice.ai/platform/dashboard/billing" } } } });
    if (u === "/generations") return route.fulfill({ status: 201, json: gen("pending") });
    if (u === "/generations/gen_8Kq2mZt4Rw9xLp3VbN7cHd1F") return route.fulfill({ json: gen(++polls >= 2 ? "completed" : "processing") });
    if (u === "/generations/gen_8Kq2mZt4Rw9xLp3VbN7cHd1F/html") return route.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><title>Roastery</title><h1 id=hero>Small-batch coffee</h1>" });
    return route.fulfill({ status: 404, json: { error: { code: "NOT_FOUND", message: u } } });
  });

  await page.goto("/#/agents");
  await expect(page.getByText(/Your brief is sent to api\.tryjuice\.ai, and each design uses your Juice credits/)).toBeVisible();
  await page.getByLabel("Juice-1 (MagicPath) API key").fill("jc-e2e-key");
  await page.getByRole("button", { name: "Verify & save" }).nth(1).click();
  await expect(page.getByText(/Key works — e2e · 0 active job/)).toBeVisible();

  await page.getByLabel("Design brief").fill("A landing page for a coffee roastery");
  await page.getByRole("button", { name: "Design with Juice-1" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Send this brief to Juice-1 (MagicPath)?"); await expect(dialog).toContainText("uses your Juice credits");
  await dialog.getByRole("button", { name: "Allow once" }).click();
  await expect(page.getByTestId("juice-status")).toContainText("Saved design/juice-roastery.html (generation gen_8Kq2mZt4Rw9xLp3VbN7cHd1F)", { timeout: 30_000 });
  await expect(page.frameLocator("iframe[title='Juice-1 design preview']").locator("#hero")).toHaveText("Small-batch coffee");
  const create = fwd.find((f) => f.url === "https://api.tryjuice.ai/v1/generations")!;
  expect(create.method).toBe("POST"); expect(create.headers.authorization).toBe("Bearer jc-e2e-key"); expect(create.headers["idempotency-key"]).toMatch(/\S{8,}/);
  expect(JSON.parse(create.body!)).toEqual({ prompt: "A landing page for a coffee roastery" });
  expect(fwd.filter((f) => f.url.endsWith("/html"))[0]!.headers.accept).toBe("text/html");

  broke = true;
  await page.getByRole("button", { name: "Design with Juice-1" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Allow once" }).click();
  await expect(page.getByTestId("juice-status")).toContainText("out of credits — nothing was created. Add credits at https://tryjuice.ai/platform/dashboard/billing");
  noErrors(errors.filter((e) => !/402 \(Payment Required\)/.test(e))); // the deliberate out-of-credits reply is logged by the browser
});

test("AI Chat orchestrator defines an agent on a chosen model, delegates to it after approval, and shows the run in the trace", async ({ page }) => {
  const errors = await setup(page);
  const seen: Req[] = [];
  await page.route("http://127.0.0.1:4599/v1/chat/completions", async (route) => {
    const r = JSON.parse(route.request().postData() ?? "{}") as Req; seen.push(r); const t = toolMsgs(r);
    if (agentOf(r) === "Builder") return t.length ? toolCall(route, "finish", { summary: "Wrote site/index.html" }) : toolCall(route, "write_file", { path: "site/index.html", content: "<h1>Hi</h1>" });
    if (!t.length) return toolCall(route, "define_agent", { name: "Builder", role: "Writes static pages", model: MODEL, tools: ["write_file"], scope: ["site/**"] });
    if (t.length === 1) return toolCall(route, "assign_tasks", { goal: "A hello page", tasks: [{ agent: "Builder", objective: "Write site/index.html" }] });
    return say(route, "The Builder agent wrote site/index.html.");
  });
  await page.goto("/#/chat");
  await page.getByLabel("Message", { exact: true }).fill("Make an agent that builds a hello page");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Run 1 agent task(s)?", { timeout: 30_000 }); await expect(dialog).toContainText(`Builder (${MODEL}) writes site/**`);
  await dialog.getByRole("button", { name: "Allow once" }).click();
  await expect(page.getByText("The Builder agent wrote site/index.html.")).toBeVisible({ timeout: 60_000 });
  expect(toolMsgs(seen.at(-1)!)[0]).toMatch(/^Defined agent Builder .* on mock::mock-scripted-coder/);
  expect(toolMsgs(seen.at(-1)!)[1]).toMatch(/^Team run done: 1\/1 tasks done/);
  const trace = page.getByTestId("chat-trace").last(); await trace.locator("summary").click();
  await expect(trace).toContainText(new RegExp(`Builder · (mock::)?${MODEL.split("::").pop()}`)); await expect(trace.getByLabel("failed")).toHaveCount(0);
  noErrors(errors);
});
