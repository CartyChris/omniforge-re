import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { noErrors, prepare } from "./helpers";

async function analyse(page: Page, url: string) {
  await page.goto("/#/analyze");
  await page.getByLabel(/Website URL, GitHub repository/).fill(url);
  await page.getByRole("button", { name: /Analyze/ }).last().click();
  await page.getByText("Open results").waitFor({ timeout: 90_000 });
}

async function axe(page: Page) {
  // entrance animations fade cards in; measure contrast on the settled page, not mid-fade
  await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {}))));
  const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze(); // includes color-contrast
  const bad = r.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  expect(bad.map((v) => `${v.id}: ${v.nodes.slice(0, 2).map((n) => n.target.join(" ")).join(" | ")}`), "a11y").toEqual([]);
}

test("quick start: 0 of N on a fresh profile, analysing ticks a step, activity lists it, dismiss + bring back from the palette", async ({ page }) => {
  const errors = await prepare(page);
  await page.goto("/#/");
  const qs = page.getByTestId("quick-start");
  await expect(qs).toBeVisible();
  await expect(page.getByTestId("quick-start-progress")).toHaveText(/^0 of \d+ done$/);
  await expect(page.getByTestId("qs-analyse")).toHaveAttribute("data-done", "false");
  await expect(page.getByTestId("qs-analyse")).toHaveAttribute("href", "#/analyze");

  await analyse(page, "http://127.0.0.1:4010/");
  await page.goto("/#/");
  await expect(page.getByTestId("qs-analyse")).toHaveAttribute("data-done", "true");
  await expect(page.getByTestId("quick-start-progress")).toHaveText(/^1 of \d+ done$/);
  const timeline = page.getByTestId("activity-timeline");
  await expect(timeline.getByText("Analysis started").first()).toBeVisible();
  await expect(timeline.getByText("Analysis complete").first()).toBeVisible();
  await expect(timeline.getByText(/127\.0\.0\.1:4010/).first()).toBeVisible();
  await expect(timeline.getByText(/just now|min ago/).first()).toBeVisible();
  await axe(page);

  // opening an investigation's Features tab ticks that step
  await page.goto("/#/investigations");
  await page.locator('a[href^="#/investigations/inv"]').first().click();
  await page.getByRole("tab", { name: /^Features/ }).click();
  await expect(page.getByRole("tab", { name: /^Features/ })).toHaveAttribute("aria-selected", "true");
  await expect.poll(() => page.evaluate(() => localStorage.getItem("omniforge.workflow.featuresOpened"))).toBe("true"); // recorded before we navigate away
  await page.goto("/#/");
  await expect(page.getByTestId("qs-features")).toHaveAttribute("data-done", "true");

  // dismiss: persisted across reloads; the command palette brings it back
  await page.getByRole("button", { name: "Dismiss quick start" }).click();
  await expect(qs).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId("activity-timeline")).toBeVisible();
  await expect(qs).toHaveCount(0);
  await page.keyboard.press("Control+k");
  await page.getByPlaceholder(/Type a URL, a GitHub repo/).fill("Show quick start");
  await page.keyboard.press("Enter");
  await expect(qs).toBeVisible();
  noErrors(errors);
});

test("pin + tag investigations: persisted after reload, tag filter, pinned first on the Dashboard", async ({ page }) => {
  const errors = await prepare(page);
  await analyse(page, "http://127.0.0.1:4010/");
  await analyse(page, "http://127.0.0.1:4010/about");
  await page.goto("/#/investigations");
  const cards = page.getByTestId("inv-card");
  await expect(cards).toHaveCount(2);
  // newest first: the /about analysis leads; star the older one (the site root) and tag it
  const isRoot = (c: ReturnType<Page["getByTestId"]>) => c.getByText("http://127.0.0.1:4010/", { exact: true });
  await expect(isRoot(cards.nth(1))).toBeVisible();
  await cards.nth(1).getByRole("button", { name: /^Pin / }).click();
  // pinned sorts first
  await expect(isRoot(cards.first())).toBeVisible();
  await expect(cards.first().getByRole("button", { name: /^Unpin / })).toHaveAttribute("aria-pressed", "true");
  await expect(cards.nth(1).getByRole("button", { name: /^Pin / })).toHaveAttribute("aria-pressed", "false");
  const input = cards.first().getByRole("textbox", { name: /^Add a tag to/ });
  await input.fill("Client X"); await input.press("Enter");
  await expect(cards.first().getByRole("button", { name: /^Remove tag client-x from/ })).toBeVisible();
  await axe(page);

  await page.waitForTimeout(800); // project writes are debounced (500 ms)
  await page.reload();
  await expect(cards).toHaveCount(2);
  await expect(isRoot(cards.first())).toBeVisible();
  await expect(cards.first().getByRole("button", { name: /^Unpin / })).toHaveAttribute("aria-pressed", "true");
  await expect(cards.first().getByRole("button", { name: /^Remove tag client-x from/ })).toBeVisible();
  await expect(cards.nth(1).getByRole("button", { name: /^Remove tag/ })).toHaveCount(0);

  // tag filter
  const filter = page.getByRole("group", { name: "Filter by tag" });
  await filter.getByRole("button", { name: /#client-x/ }).click();
  await expect(cards).toHaveCount(1);
  await expect(isRoot(cards.first())).toBeVisible();
  await filter.getByRole("button", { name: "All tags" }).click();
  await expect(cards).toHaveCount(2);

  // Dashboard: pinned investigation first in "Recent investigations"
  await page.goto("/#/");
  await expect(page.getByLabel("Pinned")).toHaveCount(1);
  const firstRecent = page.locator('a[href^="#/investigations/inv"]').first();
  await expect(firstRecent.getByLabel("Pinned")).toBeVisible();
  noErrors(errors);
});
