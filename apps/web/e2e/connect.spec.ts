import { expect, test, type Page } from "@playwright/test";
import { mockModelSettings, mockProvider, noErrors, prepare } from "./helpers";

/**
 * Connect everything. The desktop bridge at :4466 is the real e2e engine. Its environment-key endpoint is builder B's contract
 * (GET/POST /bridge/sync/env-keys) and is mocked here; third-party APIs (OpenAI, Anthropic) are mocked with page.route.
 */
const UI_TOKEN = "ui-token-for-e2e-0123456789abcdef";
const BRIDGE = "http://127.0.0.1:4466";
const OPENAI_KEY = "sk-env-openai-1234567890abcd";
const ANTHROPIC_KEY = "sk-ant-env-0987654321zyxw";

async function setup(page: Page, o: { bridge: boolean; providers?: unknown[] }) {
  const errors = await prepare(page, mockModelSettings);
  await page.addInitScript(([p, conn]) => {
    try { localStorage.setItem("omniforge.providers", JSON.stringify(p)); if (conn) localStorage.setItem("omniforge.bridge", JSON.stringify(conn)); } catch { /* sandboxed frame */ }
  }, [o.providers ?? mockProvider, o.bridge ? { url: BRIDGE, token: UI_TOKEN, kind: "ui" } : null] as const);
  return errors;
}

test("Connect: Sync tests saved providers (enabling a working disabled one), scans local servers and CLIs, then imports shell keys after confirmation", async ({ page }) => {
  const providers = [...mockProvider, { ...mockProvider[0], id: "mock-off", label: "Mock (disabled)", enabled: false }];
  const errors = await setup(page, { bridge: true, providers });
  const posted: { names: string[] }[] = [];
  await page.route(`${BRIDGE}/bridge/sync/env-keys`, async (route) => {
    const req = route.request();
    expect(req.headers()["authorization"]).toBe(`Bearer ${UI_TOKEN}`);
    const cors = { "access-control-allow-origin": "*", "content-type": "application/json" };
    if (req.method() === "GET") return route.fulfill({ status: 200, headers: cors, body: JSON.stringify({ keys: [
      { name: "OPENAI_API_KEY", provider: "openai", present: true, masked: "sk-…abcd" },
      { name: "ANTHROPIC_API_KEY", provider: "anthropic", present: true, masked: "sk-…zyxw" },
      { name: "GROQ_API_KEY", provider: "groq", present: false },
      { name: "MY_CUSTOM_TOKEN", present: true, masked: "abc…1234" },
    ] }) });
    const b = JSON.parse(req.postData() ?? "{}"); posted.push(b);
    return route.fulfill({ status: 200, headers: cors, body: JSON.stringify({ keys: b.names.map((n: string) => ({ name: n, value: n === "OPENAI_API_KEY" ? OPENAI_KEY : ANTHROPIC_KEY })) }) });
  });
  const openaiAuth: string[] = [];
  await page.route("https://api.openai.com/v1/models", async (route) => {
    const auth = route.request().headers()["authorization"] ?? ""; openaiAuth.push(auth);
    const cors = { "access-control-allow-origin": "*", "content-type": "application/json" };
    return auth === `Bearer ${OPENAI_KEY}` ? route.fulfill({ status: 200, headers: cors, body: JSON.stringify({ object: "list", data: [{ id: "gpt-5", object: "model" }, { id: "tts-1", object: "model" }] }) }) : route.fulfill({ status: 401, headers: cors, body: JSON.stringify({ error: { message: "Incorrect API key provided" } }) });
  });
  await page.route("https://api.anthropic.com/v1/models**", (route) => route.fulfill({ status: 401, headers: { "access-control-allow-origin": "*", "content-type": "application/json" }, body: JSON.stringify({ type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }) }));

  await page.goto("/#/connect");
  await expect(page.getByRole("heading", { name: "Connect everything" })).toBeVisible();
  // environment keys: names + masked values only; an unset key and an unknown name can't be imported
  const env = page.getByTestId("connect-env");
  await expect(env.getByTestId("env-key")).toHaveCount(4);
  await expect(env.getByRole("checkbox", { name: "Import GROQ_API_KEY" })).toBeDisabled();
  await expect(env.getByTestId("env-key").filter({ hasText: "MY_CUSTOM_TOKEN" })).toContainText("no matching provider");
  await expect(env.getByRole("checkbox", { name: "Import OPENAI_API_KEY" })).toBeChecked();

  await page.getByRole("button", { name: "Sync", exact: true }).click();
  await expect(page.getByRole("button", { name: "Sync", exact: true })).toBeEnabled({ timeout: 60_000 });
  const row = (id: string) => page.locator(`[data-testid="connect-row"][data-id="${id}"]`);
  await expect(row("key:mock")).toHaveAttribute("data-state", "ok");
  await expect(row("key:mock")).toContainText("1 model");
  await expect(row("key:mock-off")).toHaveAttribute("data-state", "ok");
  await expect(row("key:mock-off")).toContainText("enabled");
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("omniforge.providers") ?? "[]").find((p: { id: string }) => p.id === "mock-off").enabled)).toBe(true);
  await expect(page.getByTestId("connect-cli").getByTestId("connect-row").first()).toBeVisible(); // real CLI detection on this machine (any state)
  await expect(row("oauth:openrouter")).toHaveAttribute("data-state", "needs-action");
  await expect(row("oauth:openrouter").getByRole("button", { name: "Sign in with OpenRouter" })).toBeVisible();
  expect(posted).toHaveLength(0); // nothing imported without confirmation

  // import → confirm → values go to the vault, providers are created and tested for real
  await env.getByRole("button", { name: /Import selected \(2\)/ }).click();
  const dlg = page.getByRole("dialog");
  await expect(dlg).toContainText("OPENAI_API_KEY → OpenAI (new provider)");
  await expect(dlg).toContainText("ANTHROPIC_API_KEY → Anthropic");
  await dlg.getByRole("button", { name: "Import 2 keys" }).click();
  await expect(row("env:OPENAI_API_KEY")).toHaveAttribute("data-state", "ok", { timeout: 30_000 });
  await expect(row("env:OPENAI_API_KEY")).toContainText("1 model"); // tts-1 is not a chat model
  await expect(row("env:ANTHROPIC_API_KEY")).toHaveAttribute("data-state", "failed");
  await expect(row("env:ANTHROPIC_API_KEY")).toContainText("HTTP 401: invalid x-api-key"); // the exact provider error
  expect(posted).toEqual([{ names: ["OPENAI_API_KEY", "ANTHROPIC_API_KEY"] }]);
  expect(openaiAuth).toContain(`Bearer ${OPENAI_KEY}`);
  // secrets never reach the page text or localStorage
  const text = await page.locator("body").innerText();
  expect(text).not.toContain(OPENAI_KEY); expect(text).not.toContain(ANTHROPIC_KEY);
  const ls = await page.evaluate(() => JSON.stringify(localStorage));
  expect(ls).not.toContain(OPENAI_KEY); const saved = await page.evaluate(() => localStorage.getItem("omniforge.providers") ?? "");
  expect(saved).toContain('"preset":"openai"'); expect(saved).toContain('"preset":"anthropic"');
  // Settings links here
  await page.goto("/#/settings"); await page.getByTestId("settings-connect-link").click();
  await expect(page.getByRole("heading", { name: "Connect everything" })).toBeVisible();
  // the failing key's 401, and the bridge's 502 "nothing is listening" answers from the local-server scan, are logged by the browser
  noErrors(errors.filter((e) => !/401 \(Unauthorized\)/.test(e) && !/502 \(Bad Gateway\) @ http:\/\/127\.0\.0\.1:4466\/bridge\/forward/.test(e)));
});

test("Connect without the desktop app says what is missing; an older engine without env-key support is reported, not hidden", async ({ page }) => {
  const errors = await setup(page, { bridge: false });
  await page.goto("/#/connect");
  await expect(page.getByTestId("connect-env-status")).toContainText("Needs the OmniForge desktop app");
  await page.getByRole("button", { name: "Sync", exact: true }).click();
  await expect(page.locator('[data-testid="connect-row"][data-id="cli:none"]')).toHaveAttribute("data-state", "unavailable");
  await expect(page.locator('[data-testid="connect-row"][data-id="cli:none"]')).toContainText("Needs the OmniForge desktop app");
  await expect(page.locator('[data-testid="connect-row"][data-id="key:mock"]')).toHaveAttribute("data-state", "ok", { timeout: 30_000 });
  // without the desktop app the local-server scan probes localhost ports directly; a closed port is logged by the browser
  noErrors(errors.filter((e) => !/ERR_CONNECTION_REFUSED/.test(e)));

  // an engine that doesn't serve the endpoint yet (the real e2e engine before builder B's change)
  const page2 = await page.context().newPage();
  const errors2 = await setup(page2, { bridge: true });
  await page2.route(`${BRIDGE}/bridge/sync/env-keys`, (route) => route.fulfill({ status: 404, headers: { "access-control-allow-origin": "*", "content-type": "application/json" }, body: JSON.stringify({ error: "Not found" }) }));
  await page2.goto("/#/connect");
  await expect(page2.getByTestId("connect-env-status")).toContainText("cannot read environment keys yet");
  noErrors(errors2.filter((e) => !/404/.test(e)));
});

test("AI Chat can use a subscription CLI as its model: the turn goes through the bridge's CLI run (read-only), images are listed as omitted", async ({ page }) => {
  const errors = await setup(page, { bridge: true });
  await page.route(`${BRIDGE}/bridge/info**`, async (route) => {
    const res = await route.fetch(); const j = await res.json();
    j.clis = [...(j.clis ?? []).filter((c: { id: string }) => c.id !== "claude-code"), { id: "claude-code", name: "Claude Code", vendor: "Anthropic", status: "ready", version: "9.9.9", methods: [], install: "", agentic: true }];
    return route.fulfill({ response: res, body: JSON.stringify(j) });
  });
  let runBody: { id: string; prompt: string } | undefined;
  await page.route(`${BRIDGE}/bridge/cli/run`, (route) => { runBody = JSON.parse(route.request().postData() ?? "{}"); return route.fulfill({ status: 200, headers: { "content-type": "text/event-stream", "access-control-allow-origin": "*" }, body: `event: text\ndata: ${JSON.stringify({ type: "text", text: "Hello from your Claude subscription." })}\n\nevent: end\ndata: {}\n\n` }); });
  await page.goto("/#/chat");
  await page.getByRole("radio", { name: "Single model" }).click();
  await page.getByRole("combobox", { name: "Model" }).click(); await page.getByRole("option", { name: /Claude Code \(agentic CLI\)/ }).click();
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("hello cli"); await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText("Hello from your Claude subscription.")).toBeVisible({ timeout: 30_000 });
  expect(runBody!.id).toBe("claude-code"); expect(runBody!.prompt).toContain("[user]\nhello cli");
  noErrors(errors);
});
