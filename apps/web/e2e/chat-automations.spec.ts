import { expect, test, type Route } from "@playwright/test";
import { mockModelSettings, mockProvider, noErrors, prepare } from "./helpers";

/** The AI Chat orchestrator driving OmniForge's own automations: stack guide, Code Runners, the workspace secret scan, and a
 * reference-pack download that local-only mode refuses. The model is scripted; every tool runs for real in the app. */
type Req = { system: string; messages: { role: string; content: string; tool_call_id?: string }[]; tools?: { function: { name: string } }[] };
const sse = (route: Route, chunks: unknown[]) => route.fulfill({ status: 200, headers: { "content-type": "text/event-stream", "access-control-allow-origin": "*" }, body: chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n" });
const toolCalls = (route: Route, calls: [string, unknown][]) => sse(route, [{ choices: [{ index: 0, delta: { tool_calls: calls.map(([name, args], index) => ({ index, id: `call_${name}_${index}`, type: "function", function: { name, arguments: JSON.stringify(args) } })) } }] }, { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 10, completion_tokens: 5 } }]);
const say = (route: Route, text: string) => sse(route, [{ choices: [{ index: 0, delta: { content: text } }] }, { choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5 } }]);
const lastUser = (r: Req) => String([...r.messages].reverse().find((m) => m.role === "user")?.content ?? "");

test("AI Chat orchestrator runs code, reads a stack guide and scans the workspace; local-only mode refuses a GitHub download", async ({ page }) => {
  const errors = await prepare(page, { ...mockModelSettings, localOnly: true });
  await page.addInitScript((p) => { try { localStorage.setItem("omniforge.providers", JSON.stringify(p)); } catch { /* sandboxed frame */ } }, mockProvider);
  const key = ["ghp", "_", "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"].join(""); // assembled at run time: no secret-shaped literal in git
  const seen: Req[] = [];
  await page.route("http://127.0.0.1:4599/v1/chat/completions", async (route) => {
    const r = JSON.parse(route.request().postData() ?? "{}") as Req; seen.push(r);
    const tools = r.messages.slice(r.messages.findLastIndex((m) => m.role === "user")).filter((m) => m.role === "tool").map((m) => String(m.content));
    if (/save the config/.test(lastUser(r))) return say(route, `Here it is:\n\n\`\`\`server/config.js\nexport const token = "${key}";\n\`\`\`\n`);
    if (!tools.length) return toolCalls(route, [["stack_guide", { id: "react-vite" }], ["run_code", { language: "javascript", code: "console.log(6 * 7)" }], ["scan_workspace_secrets", {}], ["fetch_reference_repo", { repo: "vitejs/vite" }]]);
    const run = tools.find((t) => t.startsWith("Ran ")) ?? ""; const scan = tools.find((t) => t.startsWith("Scanned ")) ?? "";
    return say(route, `Program printed ${/\n42\n/.test(run) ? "42" : "something else"}; scan ${/1 secret\(s\)/.test(scan) ? "found 1 secret" : "found nothing"}.`);
  });

  await page.goto("/#/chat");
  await expect(page.getByRole("radio", { name: "Orchestrator" })).toHaveAttribute("aria-checked", "true");
  // a first answer delivers a file; the chat saves it into the project's Code Workspace
  await page.getByLabel("Message", { exact: true }).fill("Please save the config file");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByTestId("chat-files").first()).toContainText("1 file saved to chat/", { timeout: 60_000 });

  await page.getByLabel("Message", { exact: true }).fill("Check the stack, compute 6*7 in JavaScript and scan the workspace for secrets");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText("Program printed 42; scan found 1 secret.")).toBeVisible({ timeout: 120_000 });

  const trace = page.getByTestId("chat-trace").last(); await trace.locator("summary").click();
  for (const name of ["stack_guide", "run_code", "scan_workspace_secrets", "fetch_reference_repo"]) await expect(trace).toContainText(name);
  await expect(trace).toContainText("Ran main.js (JavaScript)"); await expect(trace).toContainText("exit code 0");
  await expect(trace.getByLabel("failed")).toHaveCount(1); // only the GitHub download, refused in local-only mode
  await expect(trace).toContainText("local-only mode is on");

  const main = seen.find((r) => r.tools?.length)!;
  expect(main.tools!.map((t) => t.function.name)).toEqual(expect.arrayContaining(["list_stacks", "stack_guide", "compare_investigations", "run_code", "fetch_reference_repo", "read_reference", "scan_workspace_secrets", "scan_workspace_dependencies"]));
  const results = seen.at(-1)!.messages.filter((m) => m.role === "tool").map((m) => String(m.content));
  expect(results.find((t) => t.includes("Scaffold must contain:"))).toBeTruthy();
  const scan = results.find((t) => t.startsWith("Scanned "))!;
  expect(scan).toContain("<<<UNTRUSTED_DATA"); expect(scan).toMatch(/chat\/[^:]+\/server\/config\.js:1 Secret/); expect(scan).not.toContain(key);
  noErrors(errors);
});
