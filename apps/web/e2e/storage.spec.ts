import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { unzipSync } from "fflate";
import { noErrors, prepare } from "./helpers";

/** Pretend this site has used `ratio` of its quota (the browser's own number can't be filled in a test). */
const fakeUsage = (ratio: number) => {
  const quota = 2_000_000_000;
  Object.defineProperty(navigator, "storage", { configurable: true, value: { estimate: async () => ({ usage: Math.round(quota * ratio), quota }), persisted: async () => true, persist: async () => true } });
};

test("storage nearly full: a banner says how full, Export everything downloads a backup, dismissing hides it", async ({ page }) => {
  const errors = await prepare(page);
  await page.addInitScript(fakeUsage, 0.92);
  await page.goto("/#/");
  const banner = page.getByTestId("storage-banner");
  await expect(banner).toBeVisible();
  await expect(banner).toContainText("92% full");
  await expect(banner).toContainText("1.84 GB of 2.00 GB");
  const [dl] = await Promise.all([page.waitForEvent("download"), banner.getByRole("button", { name: "Export everything" }).click()]);
  expect(dl.suggestedFilename()).toMatch(/^omniforge-backup-\d{4}-\d{2}-\d{2}\.zip$/);
  const zip = unzipSync(new Uint8Array(await readFile((await dl.path())!)));
  expect(Object.keys(zip).length).toBeGreaterThan(0);
  await banner.getByRole("button", { name: "Dismiss storage warning" }).click();
  await expect(banner).toBeHidden();
  noErrors(errors);
});

test("storage at 50%: no banner", async ({ page }) => {
  const errors = await prepare(page);
  await page.addInitScript(fakeUsage, 0.5);
  await page.goto("/#/");
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
  await page.waitForTimeout(500);
  await expect(page.getByTestId("storage-banner")).toBeHidden();
  noErrors(errors);
});

test("a save the browser refuses (quota) is never silent: the banner says changes stay in this tab", async ({ page }) => {
  const errors = await prepare(page);
  await page.goto("/#/settings");
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
  // from now on every localStorage write fails the way a full disk does
  await page.evaluate(() => { Storage.prototype.setItem = function () { throw new DOMException("The quota has been exceeded.", "QuotaExceededError"); }; });
  await page.getByRole("button", { name: "Toggle theme" }).click();
  const banner = page.getByTestId("storage-banner");
  await expect(banner).toBeVisible();
  await expect(banner).toContainText("Browser storage is full");
  noErrors(errors.filter((e) => !/quota/i.test(e)));
});
