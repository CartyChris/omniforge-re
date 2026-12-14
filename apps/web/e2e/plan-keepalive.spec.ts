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

test("a Workspace AI edit that finishes while you are elsewhere is waiting as a diff when you come back", async ({ page }) => {
  const errors = await prepare(page, mockModelSettings);
  await page.addInitScript((p) => { try { localStorage.setItem("omniforge.providers", JSON.stringify(p)); } catch { /* sandboxed */ } }, mockProvider);
  let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
  let held = 0;
  await page.route("http://127.0.0.1:4599/v1/chat/completions", async (route) => { held++; await gate; await route.continue(); });
  await page.goto("/#/workspace");
  await page.locator("input[type=file]").first().setInputFiles({ name: "app.js", mimeType: "text/javascript", buffer: Buffer.from("const a = 1;\nconsole.log(a);\n") });
  await page.getByText("app.js").first().click();
  await page.waitForSelector(".monaco-editor");
  await page.getByRole("tab", { name: /^AI/ }).click();
  await page.getByLabel("Describe the change").fill("add a header");
  await page.getByRole("button", { name: "Propose edit" }).click();
  await expect.poll(() => held, { timeout: 30_000 }).toBeGreaterThan(0);

  await page.getByRole("link", { name: "Investigations" }).click();
  await expect(page.getByTestId("jobs-indicator")).toHaveAttribute("aria-label", /1 AI run going/);
  release();
  await expect(page.getByTestId("jobs-indicator")).not.toHaveAttribute("aria-label", /AI run going/, { timeout: 60_000 });

  await page.getByRole("link", { name: "Code Workspace" }).click();
  const banner = page.getByRole("region", { name: "AI proposal" });
  await expect(banner).toBeVisible({ timeout: 20_000 });
  await expect(banner).toContainText("+1");
  await banner.getByRole("button", { name: "Accept changes" }).click();
  await expect(page.locator(".monaco-editor .view-lines")).toContainText("edited by scripted mock: add a header");
  noErrors(errors);
});
