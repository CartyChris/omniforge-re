import { expect, test, type Page, type Route } from "@playwright/test";
import { mockModelSettings, mockProvider, noErrors, prepare, underProductionCsp } from "./helpers";

// Every test boots a real Linux kernel (unkernel, WebAssembly) in the page: nothing here is mocked except the AI model.
test.describe.configure({ mode: "serial" });

const term = (page: Page) => page.getByTestId("terminal").locator(".xterm-rows");
async function typeLine(page: Page, line: string) {
  await expect(term(page)).toContainText("~", { timeout: 30_000 }); // the shell's prompt is up (base: "base ~ #", Alpine: "~ ⇒")
  // A shell that has just printed its prompt asks the terminal for the cursor position and drops what is typed meanwhile:
  // make sure it reads input (an echo whose output differs from what was typed) before typing the line under test.
  await expect(async () => {
    const n = Math.floor(Math.random() * 1e6);
    await page.getByTestId("terminal").locator(".xterm-helper-textarea").focus();
    await page.keyboard.type(`echo ok$((${n}+1))`); await page.keyboard.press("Enter");
    await expect(term(page)).toContainText(`ok${n + 1}`, { timeout: 3_000 });
  }).toPass({ timeout: 30_000 });
  await page.getByTestId("terminal").locator(".xterm-helper-textarea").focus();
  await page.keyboard.type(line); await page.keyboard.press("Enter");
}
async function bootFromUi(page: Page, system: RegExp) {
  const machine = page.getByRole("dialog", { name: "Machine" });
  await expect(machine.getByTestId("support")).toContainText("ready", { timeout: 60_000 });
  await machine.getByRole("radio", { name: system }).click();
  await machine.getByRole("button", { name: /^Boot / }).click();
  await expect(machine.getByTestId("machine-status")).toHaveText("Running", { timeout: 150_000 });
  await expect(page.getByRole("tab", { name: "Terminal 1" })).toBeVisible({ timeout: 30_000 });
}

test("Computer use: boots the base shell under the production CSP, runs uname in the UI terminal, passes a recipe", async ({ page }) => {
  test.setTimeout(300_000);
  const errors = await prepare(page);
  await underProductionCsp(page);
  await page.goto("/#/computer");
  await expect(page.getByRole("heading", { name: "Computer use" })).toBeVisible();
  // the licence notice is one click away
  await page.getByRole("button", { name: "About & licences", exact: true }).click();
  const about = page.getByTestId("licence");
  await expect(about).toContainText("GPL-2.0");
  await expect(about).toContainText("MIT");
  await expect(about.getByRole("link", { name: /v0\.3\.0-261211-8c60aa6/ })).toHaveAttribute("href", "https://github.com/pithings/unkernel/tree/v0.3.0-261211-8c60aa6");
  const gpl = await page.request.get("/unkernel/LICENSE-GPL-2.0.txt"); expect(gpl.ok()).toBe(true); expect(await gpl.text()).toContain("GNU GENERAL PUBLIC LICENSE");

  await bootFromUi(page, /Base shell/);
  await expect(page.getByTestId("boot-time")).toHaveText(/\d/);
  await typeLine(page, "uname -a; echo sum=$((40+2))");
  await expect(term(page)).toContainText("Linux", { timeout: 30_000 });
  await expect(term(page)).toContainText("sum=42");

  // a second tab is its own shell session
  await page.getByRole("button", { name: "New terminal" }).click();
  await expect(page.getByRole("tab", { name: "Terminal 2" })).toHaveAttribute("aria-selected", "true");
  await typeLine(page, "echo tty=$(tty)");
  await expect(term(page)).toContainText(/tty=\/dev\/pts\/\d/, { timeout: 20_000 });

  // a deterministic recipe: fixed commands, asserted, PASS
  await page.getByRole("button", { name: "Testing recipes", exact: true }).click();
  const recipes = page.getByRole("dialog", { name: "Testing recipes" });
  for (const name of [/Run a CLI and assert output/, /HTTP server inside the guest/]) {
    await recipes.getByRole("combobox", { name: "Recipe" }).click();
    await page.getByRole("option", { name }).click();
    await recipes.getByRole("button", { name: "Run recipe" }).click();
    const report = recipes.getByTestId("recipe-report").first();
    await expect(report).toContainText(name, { timeout: 90_000 });
    await expect(report).toContainText("PASS");
    await expect(report).toContainText("✓");
    await expect(report).not.toContainText("✗");
  }
  await expect(recipes.getByTestId("recipe-report").first()).toContainText("hello from the guest"); // served by nc in the guest, read with vm.fetch

  // the machine belongs to the app: leave the page and come back, the terminal is still there
  await page.goto("/#/settings");
  await page.goto("/#/computer");
  await expect(page.getByRole("dialog", { name: "Machine" }).getByTestId("machine-status")).toHaveText("Running");
  await page.getByRole("button", { name: "Terminal", exact: true }).click(); // bring the Terminal window to the front
  await page.getByRole("tab", { name: "Terminal 1" }).click();
  await expect(term(page)).toContainText("sum=42");
  noErrors(errors);
});

type Req = { messages: { role: string; content: unknown; tool_call_id?: string }[]; tools?: { function: { name: string } }[] };
const sse = (route: Route, chunks: unknown[]) => route.fulfill({ status: 200, headers: { "content-type": "text/event-stream", "access-control-allow-origin": "*" }, body: chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n" });
const toolCall = (route: Route, name: string, args: unknown) => sse(route, [{ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: `call_${name}_1`, type: "function", function: { name, arguments: JSON.stringify(args) } }] } }] }, { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 10, completion_tokens: 5 } }]);
const say = (route: Route, text: string) => sse(route, [{ choices: [{ index: 0, delta: { content: text } }] }, { choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5 } }]);

test("Computer use: the AI operator calls run_command on the machine and its real output comes back", async ({ page }) => {
  test.setTimeout(300_000);
  const errors = await prepare(page, mockModelSettings);
  const providers = [{ ...mockProvider[0], manualModels: [{ id: "mock-operator", name: "Mock Operator", capabilities: ["chat", "tools"] }] }];
  await page.addInitScript((p) => { try { localStorage.setItem("omniforge.providers", JSON.stringify(p)); } catch { /* sandboxed frame */ } }, providers);
  const bodies: Req[] = [];
  await page.route("http://127.0.0.1:4599/v1/chat/completions", async (route) => {
    const r = JSON.parse(route.request().postData() ?? "{}") as Req; bodies.push(r);
    const results = r.messages.filter((m) => m.role === "tool");
    if (!results.length) return toolCall(route, "run_command", { command: "echo op-$((6*7)); uname -s" });
    return say(route, `The machine answered: ${String(results[0]!.content).split("\n").slice(0, 3).join(" / ")}`);
  });
  await page.goto("/#/computer");
  await bootFromUi(page, /Base shell/);
  await page.getByRole("button", { name: "AI operator", exact: true }).click();
  const op = page.getByRole("dialog", { name: "AI operator" });
  await expect(op.getByRole("combobox", { name: "Operator model" })).toBeEnabled({ timeout: 30_000 });
  await op.getByRole("combobox", { name: "Operator model" }).click();
  await page.getByRole("option", { name: /Mock Operator/ }).click();
  await expect(op.getByRole("combobox", { name: "Operator model" })).toContainText("Mock Operator");
  await op.getByRole("textbox", { name: "Task for the AI operator" }).fill("Print 6*7 and the kernel name.");
  await op.getByRole("button", { name: "Run operator" }).click();

  const result = op.getByTestId("operator-result");
  await expect(result).toContainText("done", { timeout: 60_000 });
  const step = result.getByTestId("operator-step").first();
  await expect(step).toContainText("run_command: echo op-$((6*7)); uname -s");
  await expect(step).toContainText("exit code: 0");
  await expect(step).toContainText("op-42"); // computed by the guest shell, not by the mock
  await expect(step).toContainText("Linux");
  await expect(result).toContainText("The machine answered: exit code: 0 / op-42 / Linux");

  // the request carried the operator's tools, and the tool result went back to the model
  expect(bodies[0]!.tools?.map((t) => t.function.name)).toEqual(["run_command", "type_text", "press_key", "screenshot", "read_file", "write_file"]);
  expect(String(bodies[1]!.messages.find((m) => m.role === "tool")?.content)).toContain("op-42");
  // the AI typed into its own visible terminal tab
  await page.getByRole("button", { name: "Terminal", exact: true }).click();
  await page.getByRole("tab", { name: /AI operator/ }).click();
  await expect(term(page)).toContainText("op-42");
  // and the run is in History with its step
  await page.goto("/#/history");
  await expect(page.getByText(/Computer: Print 6\*7/).first()).toBeVisible({ timeout: 20_000 });
  noErrors(errors);
});

test("Computer use: boots the bundled Alpine image (checked against its SHA-256) and reads /etc/alpine-release", async ({ page }) => {
  test.setTimeout(300_000);
  const errors = await prepare(page);
  await page.goto("/#/computer");
  await bootFromUi(page, /Alpine Linux/);
  await typeLine(page, "cat /etc/alpine-release; . /etc/os-release; echo id=$ID");
  await expect(term(page)).toContainText(/3\.24\.\d+/, { timeout: 30_000 });
  await expect(term(page)).toContainText("id=alpine");

  // apk add needs Alpine's package mirror. This machine has no network relay, so the recipe is reported as skipped with
  // the reason (never as a pass); with a relay whose network cannot reach the mirror, its preflight skips it with apk's error.
  await page.getByRole("button", { name: "Testing recipes", exact: true }).click();
  const recipes = page.getByRole("dialog", { name: "Testing recipes" });
  await recipes.getByRole("combobox", { name: "Recipe" }).click();
  await page.getByRole("option", { name: /Check a package installs/ }).click();
  await recipes.getByRole("button", { name: "Run recipe" }).click();
  const report = recipes.getByTestId("recipe-report").first();
  await expect(report).toContainText("SKIPPED", { timeout: 60_000 });
  await expect(report).toContainText(/Skipped: needs a network: apk downloads from Alpine's mirrors/);
  noErrors(errors);
});

test("Computer use: Debian through the app's range proxy, or an honest reason it is unavailable", async ({ page }) => {
  test.setTimeout(420_000);
  const errors = await prepare(page);
  await page.goto("/#/computer");
  const machine = page.getByRole("dialog", { name: "Machine" });
  await expect(machine.getByTestId("support")).toContainText("ready", { timeout: 60_000 });
  const debian = machine.getByRole("radio", { name: /Debian 13/ });
  await debian.click(); // picking it checks the proxy (one small range request)
  await expect(debian).not.toContainText(/Checking the proxy|checked when you pick it/, { timeout: 30_000 });
  if (await debian.isDisabled()) {
    const why = (await debian.innerText()).replace(/\s+/g, " ");
    expect(why).toMatch(/Unavailable: /);
    test.skip(true, `Debian is unavailable in this environment, and the page says why: ${why}`);
  }
  await expect(debian).toHaveAttribute("aria-checked", "true");
  await machine.getByRole("button", { name: /^Boot / }).click();
  await expect(machine.getByTestId("machine-status")).toHaveText("Running", { timeout: 300_000 });
  await expect(page.getByRole("tab", { name: "Terminal 1" })).toBeVisible({ timeout: 60_000 });
  await typeLine(page, "cat /etc/debian_version");
  await expect(term(page)).toContainText(/debian_version\s*13\.\d+/, { timeout: 120_000 });
  noErrors(errors);
});
