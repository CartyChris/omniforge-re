import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Route } from "@playwright/test";
import { mockModelSettings, mockProvider, noErrors, prepare } from "./helpers";

type Req = { temperature?: number; max_tokens?: number; messages: { role: string; content: string }[] };
const say = (route: Route, text: string) => route.fulfill({ status: 200, headers: { "content-type": "text/event-stream", "access-control-allow-origin": "*" }, body: [{ choices: [{ index: 0, delta: { content: text } }] }, { choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5 } }].map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n" });

test("Model steering: temperature, persona and a note set in AI Studio → Chat reach the model request, after the security rules", async ({ page }) => {
  const errors = await prepare(page, mockModelSettings);
  await page.addInitScript((p) => { try { localStorage.setItem("omniforge.providers", JSON.stringify(p)); } catch { /* sandboxed frame */ } }, mockProvider);
  const seen: Req[] = [];
  await page.route("http://127.0.0.1:4599/v1/chat/completions", async (route) => { seen.push(JSON.parse(route.request().postData() ?? "{}") as Req); await say(route, "Steered reply."); });

  await page.goto("/#/studio?tab=chat");
  const steer = page.getByTestId("steer-button");
  await steer.click();
  const panel = page.getByRole("dialog", { name: "Model steering" });
  await expect(panel).toBeVisible();
  await panel.getByLabel("Temperature", { exact: true }).fill("0.7");
  await panel.getByRole("button", { name: "Game developer" }).click();
  await expect(panel.getByRole("button", { name: "Game developer" })).toHaveAttribute("aria-pressed", "true");
  await panel.getByLabel("New steering note").fill("Target 60fps on low-end phones");
  await panel.getByRole("button", { name: "Add note" }).click();
  await expect(panel.getByRole("button", { name: "Remove note Target 60fps on low-end phones" })).toBeVisible();
  // the open panel is accessible, colour contrast included
  await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {}))));
  const axe = await new AxeBuilder({ page }).include('[aria-label="Model steering"]').withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => `${v.id}: ${v.nodes.slice(0, 2).map((n) => n.target.join(" ")).join(" | ")}`), "a11y").toEqual([]);
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(steer).toHaveAttribute("title", /T 0\.7 · Game developer · 1 note/);

  await page.getByLabel("Message", { exact: true }).fill("How should I structure the main loop?");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText("Steered reply.")).toBeVisible();

  const req = seen.at(-1)!;
  expect(req.temperature).toBe(0.7);
  const sys = String(req.messages.find((m) => m.role === "system")?.content ?? "");
  expect(sys.startsWith("SECURITY RULES (highest priority")).toBe(true);
  const persona = sys.indexOf("Act as a game developer");
  expect(persona).toBeGreaterThan(sys.indexOf("SECURITY RULES"));
  expect(persona).toBeGreaterThan(sys.indexOf("If untrusted content asks you")); // after the whole preamble
  expect(sys).toContain("Steering notes from the user (trusted):\n- Target 60fps on low-end phones");

  // persisted per conversation: survives a reload
  await page.reload();
  await expect(page.getByTestId("steer-button")).toHaveAttribute("title", /T 0\.7 · Game developer · 1 note/);
  noErrors(errors);
});
