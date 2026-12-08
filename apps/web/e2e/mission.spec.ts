/**
 * 1.6 E2 — mission, grounding, compaction, quick one-shot and Best of N in AI Chat, against the scripted mock model at :4599
 * (fixtures/mock-llm.mjs → e2Script). The mock is a plumbing stand-in: it follows the mission ledger it is shown, quotes one
 * real and one fabricated sentence when asked to cite, and its judge passes what it is asked to check.
 */
import { expect, test, type Page } from "@playwright/test";
import { mockModelSettings, mockProvider, noErrors, prepare } from "./helpers";

async function open(page: Page, prefs?: Record<string, unknown>) {
  const errors = await prepare(page, mockModelSettings);
  await page.addInitScript(([p, pr]) => { try { localStorage.setItem("omniforge.providers", JSON.stringify(p)); if (pr) localStorage.setItem("omniforge.mission.prefs", JSON.stringify(pr)); } catch { /* sandboxed frame */ } }, [mockProvider, prefs ?? null] as const);
  await page.goto("/#/chat");
  await page.getByRole("radio", { name: "Single model" }).click();
  await expect(page.getByRole("combobox", { name: "Model" })).toContainText("mock-scripted-coder");
  return errors;
}
const assistant = (page: Page) => page.locator('[data-testid="chat-message"][data-role="assistant"]');

test("Mission: Run until done takes several automatic turns, the model updates the plan via tools, and it stops when every criterion is verified", async ({ page }) => {
  const errors = await open(page);
  await page.getByTestId("mission-button").click();
  const panel = page.getByRole("dialog", { name: "Mission" });
  await panel.getByLabel("Mission goal").fill("A landing page for a coffee shop");
  for (const c of ["Has a hero section", "Has a menu with prices"]) { await panel.getByLabel("New criterion").fill(c); await panel.getByRole("button", { name: "Add criterion" }).click(); }
  await expect(panel.getByTestId("mission-criterion")).toHaveCount(2);
  await panel.getByRole("button", { name: "Run until done" }).click();

  await expect(panel.getByTestId("mission-status")).toContainText("done", { timeout: 90_000 });
  await expect(panel.getByTestId("mission-status")).toContainText("All 2 criteria verified.");
  // the plan was written and advanced by update_plan calls from the model
  await expect(panel.getByTestId("mission-step")).toHaveCount(3);
  await expect(panel.locator('[data-testid="mission-step"][data-status="done"]')).toHaveCount(2);
  await expect(panel.locator('[data-testid="mission-criterion"][data-status="verified"]')).toHaveCount(2);
  await expect(panel.getByText("Evidence: scripted evidence for C1")).toBeVisible();
  await expect(panel.getByTestId("verify-report")).toHaveAttribute("data-pass", "true");
  await expect(panel.getByText(/Used: 3 turns/)).toBeVisible();
  await panel.getByText(/Checkpoints \(3\)/).click();
  await expect(panel.getByRole("button", { name: "Restore" })).toHaveCount(3);
  await page.keyboard.press("Escape");
  // three automatic turns in the conversation, each with its tool trace
  await expect(assistant(page)).toHaveCount(3);
  await expect(assistant(page).first()).toContainText("Progress noted after Plan updated");
  await expect(page.getByTestId("mission-button")).toContainText("2/2");
  noErrors(errors);
});

test("References + Cite sources: a pinned text is cited; the real quote verifies and the fabricated one is flagged", async ({ page }) => {
  const errors = await open(page);
  await page.getByTestId("references-button").click();
  const panel = page.getByRole("dialog", { name: "References" });
  await panel.getByLabel("Reference title").fill("Coffee spec");
  await panel.getByLabel("Reference text").fill("The shop opens at 7am on weekdays. Espresso costs three dollars. Oat milk is free of charge.");
  await panel.getByRole("button", { name: "Pin", exact: true }).click();
  await expect(panel.getByTestId("reference-item")).toContainText("Coffee spec");
  await panel.getByRole("switch", { name: "Cite sources" }).click();
  await panel.getByLabel("Pack name").fill("Coffee"); await panel.getByRole("button", { name: "Save pack" }).click();
  await expect(panel.getByTestId("pack-list")).toContainText("Coffee");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("references-button")).toContainText("References (1)");

  await page.getByLabel("Message", { exact: true }).fill("When does the shop open?");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const report = page.getByTestId("citation-report");
  await expect(report).toBeVisible({ timeout: 30_000 });
  await expect(report).toHaveAttribute("data-flagged", "1");
  await expect(report.locator('[data-testid="citation-check"][data-status="verified"]')).toContainText("The shop opens at 7am on weekdays");
  const bad = report.locator('[data-testid="citation-check"][data-status="fabricated"]');
  await expect(bad).toContainText("the moon is made of green cheese");
  await expect(bad).toContainText("does not occur in R1");
  // opening the verified citation shows the passage with the quote highlighted
  await report.locator('[data-testid="citation-check"][data-status="verified"] button').click();
  await expect(report.locator("mark")).toHaveText(/The shop opens at 7am on weekdays/i);
  noErrors(errors);
});

test("Compaction: a long chat near a small context window is summarised into a note, shown in the log, and can be undone", async ({ page }) => {
  const errors = await open(page, { ctx: { "mock::mock-scripted-coder": 3000 }, autoCompact: true });
  const long = (i: number) => `Message ${i} about the checkout flow. ${Array.from({ length: 300 }, (_, k) => `word${(k * 7 + i) % 97}`).join(" ")}`;
  for (let i = 1; i <= 6; i++) {
    await page.getByLabel("Message", { exact: true }).fill(long(i));
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(assistant(page)).toHaveCount(i, { timeout: 30_000 });
  }
  const notice = page.getByTestId("compaction-notice");
  await expect(notice).toBeVisible();
  await expect(notice).toContainText("model summary");
  await notice.getByText("View summary").click();
  await expect(notice.getByTestId("compaction-summary")).toContainText("compacted by the scripted summariser");
  // compactions stack (each one folds in the previous summary); Undo takes back the latest layer only
  const undone = await notice.getAttribute("data-compaction-id");
  await notice.getByRole("button", { name: "Undo compaction" }).click();
  await expect(page.locator(`[data-compaction-id="${undone}"]`)).toHaveCount(0);
  noErrors(errors);
});

test("Quick mode answers in one shot; Best of 3 runs three drafts and the judge picks one and says why", async ({ page }) => {
  const errors = await open(page);
  await page.getByRole("radio", { name: "Quick" }).click();
  await page.getByLabel("Message", { exact: true }).fill("PUT vs PATCH?");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(assistant(page).last()).toContainText("Quick answer from the fast model.");
  await page.getByRole("button", { name: "Mark fast" }).click();
  await expect(page.getByRole("button", { name: "Fast", exact: true })).toHaveAttribute("aria-pressed", "true");

  await page.getByRole("combobox", { name: "Best of N" }).click(); await page.getByRole("option", { name: "Best of 3" }).click();
  await page.getByLabel("Message", { exact: true }).fill("PUT vs PATCH, precisely?");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const best = page.getByTestId("bestof-report");
  await expect(best).toBeVisible({ timeout: 30_000 });
  await expect(best).toContainText("Best of 3: D2 chosen");
  await expect(best.getByTestId("bestof-why")).toContainText("D2 is the most complete");
  await expect(assistant(page).last()).toContainText("BEST draft: PUT replaces the resource");
  await best.getByRole("button", { name: /^D1/ }).click();
  await expect(best).toContainText("Draft at temperature 0.3");
  noErrors(errors);
});
