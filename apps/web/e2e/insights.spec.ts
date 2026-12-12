import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { noErrors, prepare } from "./helpers";

test("insights: an analysed site shows accessible charts and a readiness badge on its card", async ({ page }) => {
  const errors = await prepare(page);
  await page.goto("/#/analyze");
  await page.getByLabel(/Website URL, GitHub repository/).fill("http://127.0.0.1:4010/");
  await page.getByRole("button", { name: /Analyze/ }).last().click();
  await page.getByText("Open results").waitFor({ timeout: 90_000 });
  await page.getByRole("button", { name: "Open results" }).click();

  // the Insights tab sits right after Overview
  await expect(page.getByRole("tab", { name: /^Insights/ })).toBeVisible();
  const tabs = (await page.getByRole("tab").allInnerTexts()).map((t) => t.trim());
  expect(tabs.findIndex((t) => /^Insights/.test(t))).toBe(tabs.findIndex((t) => /^Overview/.test(t)) + 1);
  await page.getByRole("tab", { name: /^Insights/ }).click();
  await expect(page.getByTestId("insights")).toBeVisible();

  // each chart is an image with a text alternative, plus a visually-hidden data table
  await expect(page.getByRole("img", { name: /^Rebuild readiness \d+ out of 100$/ })).toBeVisible();
  await expect(page.getByRole("img", { name: /^Coverage \d+%: \d+ done/ })).toBeVisible();
  await expect(page.getByRole("img", { name: /^Pages by crawl depth: depth 0: 1/ })).toBeVisible();
  await expect(page.getByRole("img", { name: /^Evidence items by kind: observed \d+/ })).toBeVisible();
  await expect(page.getByRole("img", { name: /^Detection confidence per technology: .*React/ })).toBeVisible();
  await expect(page.getByTestId("insight-findings").getByRole("img").or(page.getByTestId("insight-findings").getByText("No findings recorded."))).toBeVisible();
  await expect(page.getByRole("table", { name: "Pages by crawl depth" })).toBeAttached();
  await expect(page.getByRole("table", { name: "Evidence items by kind" })).toBeAttached();
  await expect(page.getByRole("list", { name: "Why this readiness score" }).getByRole("listitem")).toHaveCount(5);

  await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {})))); // measure the settled page, not mid-fade
  const axe = await new AxeBuilder({ page }).include("[data-testid=insights]").withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id), "a11y").toEqual([]);

  // the same score appears as a badge on the investigation card
  const score = (await page.getByRole("img", { name: /^Rebuild readiness/ }).getAttribute("aria-label"))!.match(/\d+/)![0];
  await page.goto("/#/investigations");
  await expect(page.getByTestId("readiness-badge").first()).toHaveText(new RegExp(`Readiness ${score}\\b`));
  noErrors(errors);
});
