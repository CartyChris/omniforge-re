import { expect, test } from "@playwright/test";
import { mockModelSettings, mockProvider, noErrors, prepare } from "./helpers";

test("a Build plan keeps running when you switch section: back again it shows live with Stop, finishes, and History has it", async ({ page }) => {
  const errors = await prepare(page, mockModelSettings);
  await page.addInitScript((p) => { try { localStorage.setItem("omniforge.providers", JSON.stringify(p)); } catch { /* sandboxed frame */ } }, mockProvider);
  // hold the model's answers until we have left the page
  let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
  let held = 0;
  await page.route("http://127.0.0.1:4599/v1/chat/completions", async (route) => { held++; await gate; await route.continue(); });

  await page.goto("/#/studio?tab=build");
  await page.getByRole("radio", { name: /Build from scratch/ }).click();
  await page.getByLabel(/Describe the app/).fill("A tiny notes app");
  await page.getByRole("button", { name: "Generate plan" }).click();
  await page.getByRole("button", { name: "Run plan" }).click();
  await expect.poll(() => held, { timeout: 30_000 }).toBeGreaterThan(0);
  const count = await page.getByRole("button", { name: "Edit objective" }).count() + await page.locator("text=/\\d+\\/\\d+ done/").count();
  expect(count).toBeGreaterThan(0);

  // leave mid-run: the top bar still lists the run
  await page.getByRole("link", { name: "Investigations" }).click();
  await expect(page.getByTestId("jobs-indicator")).toHaveAttribute("aria-label", /1 AI run going/);

  // come back: the same plan, still running (Stop, not Run)
  await page.getByRole("link", { name: "AI Studio" }).click();
  await page.goto("/#/studio?tab=build");
  await expect(page.getByLabel(/Describe the app/)).toHaveValue("A tiny notes app");
  await expect(page.getByRole("button", { name: "Stop" })).toBeVisible();
  await expect(page.locator("text=/\\d+\\/\\d+ done/")).toBeVisible();

  // let it finish while we are on another page again
  await page.getByRole("link", { name: "Investigations" }).click();
  release();
  await expect(page.getByTestId("jobs-indicator")).not.toHaveAttribute("aria-label", /AI run going/, { timeout: 120_000 });
  await page.goto("/#/studio?tab=build");
  await expect(page.getByRole("button", { name: "Run plan" })).toBeVisible();
  await expect(page.locator("text=/[1-9]\\d*\\/\\d+ done/")).toBeVisible();

  // History has the run, with the files it wrote attributed to it
  await page.goto("/#/history");
  await expect(page.getByText("Build · A tiny notes app").first()).toBeVisible();
  noErrors(errors);
});
