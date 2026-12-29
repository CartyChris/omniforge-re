import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, test } from "./test";
import { animationsDone, noErrors, prepare, underProductionCsp } from "./helpers";
import { layoutProblems, SIZES } from "./layout";

/** One press on Analyze: the normal analysis runs and its result opens by itself, with no question asked first. */
async function trySample(page: Page, label: string) {
  await page.goto("/#/analyze"); await page.getByRole("group", { name: "Samples to try" }).getByRole("button", { name: label }).click();
  await expect(page).toHaveURL(/#\/investigations\/[^?]+\?tab=/, { timeout: 60_000 });
}
const onASmallPhone = async (page: Page) => { await page.setViewportSize(SIZES["small phone"]); await page.waitForTimeout(200); expect(await layoutProblems(page)).toEqual([]); await page.setViewportSize(SIZES.laptop); };
/** Colours are measured once the page has faded in (.animate-in): half-way there, any text is too faint. */
const accessible = async (page: Page, selector: string) => { await expect(page.locator(selector)).toBeVisible(); await animationsDone(page); const axe = await new AxeBuilder({ page }).include(selector).withTags(["wcag2a", "wcag2aa"]).analyze(); expect(axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => `${v.id}: ${v.nodes[0]?.target}`), "a11y").toEqual([]); };

test("Android sample: the App tab says what it is, may do, is opened by, is built with and is signed by", async ({ page }) => {
  test.setTimeout(120_000); const errors = await prepare(page); await underProductionCsp(page); await page.goto("/#/analyze");
  await onASmallPhone(page); await accessible(page, "[aria-label='Samples to try']");
  await trySample(page, "Android app"); await expect(page.getByRole("tab", { name: "App", exact: true })).toHaveAttribute("data-state", "active");
  const card = (name: string) => page.getByTestId("app-tab").getByRole("region", { name }); await expect(page.getByRole("heading", { name: "Pocket Garden 1.2.0" })).toBeVisible();
  await expect(card("Identity")).toContainText("example.pocketgarden"); await expect(card("Identity")).toContainText("26 (Android 8.0)"); await expect(card("Identity")).toContainText("Read from AndroidManifest.xml");
  const access = card("What it can access"); await expect(access.getByRole("listitem").first()).toContainText("sensitive"); await expect(access).toContainText("Take photos and record video"); await expect(access).toContainText("android.permission.CAMERA");
  await expect(card("Who can open it from outside")).toContainText("pocketgarden://plant"); await expect(card("Who can open it from outside")).toContainText("only for the app itself");
  await expect(card("What it is built with")).toContainText("OkHttp"); await expect(card("What it is built with")).toContainText("Found by class package okhttp3");
  await expect(card("Signed by")).toContainText("CN=Sample made for OmniForge"); await expect(card("Signed by")).toContainText("Read, not verified"); await expect(card("Signed by")).toContainText(/valid until .*2051/);
  await expect(card("Code by package")).toContainText("example.pocketgarden.data"); await expect(card("What could not be read")).toContainText("not verified");
  await accessible(page, "[data-testid=app-tab]"); await onASmallPhone(page);
  // the report has a section for it
  await page.getByRole("tab", { name: "Report", exact: true }).click(); await expect(page.getByText("App package").first()).toBeVisible(); noErrors(errors);
});

test("desktop app sample: the risky setting is a finding, and a kind without permissions says so", async ({ page }) => {
  test.setTimeout(120_000); const errors = await prepare(page); await trySample(page, "Desktop app"); const tab = page.getByTestId("app-tab");
  await expect(page.getByRole("heading", { name: "Recipe Box 2.4.1" })).toBeVisible(); await expect(tab).toContainText("This kind of package has no permission list."); await expect(tab).toContainText("recipebox://"); await expect(tab).toContainText("33.2.0"); await expect(tab).toContainText("No signature was found in this file.");
  await onASmallPhone(page); await page.getByRole("tab", { name: /^Findings/ }).click(); await expect(page.getByText("Web pages in this app can use Node.js").first()).toBeVisible(); noErrors(errors);
});

test("API recording, requirements PDF and minified script open on the tab that shows them; they have no App tab", async ({ page }) => {
  test.setTimeout(180_000); const errors = await prepare(page);
  await trySample(page, "API recording"); await expect(page.getByText(/\/v1\/schedule/).first()).toBeVisible(); await expect(page.getByRole("tab", { name: "App", exact: true })).toHaveCount(0); expect(await page.locator("main").innerText()).not.toContain("sample-not-a-real-token"); await onASmallPhone(page);
  await trySample(page, "Requirements PDF"); await expect(page.getByRole("heading", { name: "Reminders" })).toBeVisible(); await onASmallPhone(page);
  await page.goto(page.url().replace("tab=features", "tab=app")); await expect(page.getByRole("tab", { name: "Overview" })).toHaveAttribute("data-state", "active");
  await trySample(page, "Minified script"); await page.getByRole("button", { name: /watering\.min\.js/ }).click(); await expect(page.locator("pre code").first()).toContainText("PocketGarden"); await onASmallPhone(page); noErrors(errors);
});

test("a sample that cannot be loaded says so and leaves the buttons usable", async ({ page }) => {
  await prepare(page); let release = () => {}; await page.route("**/samples/pocket-garden.apk", async (r) => { await new Promise<void>((ok) => { release = ok; }); await r.fulfill({ status: 500, body: "" }); });
  await page.goto("/#/analyze"); const samples = page.getByRole("group", { name: "Samples to try" }); await samples.getByRole("button", { name: "Android app" }).click(); await expect(samples.getByRole("button", { name: "API recording" })).toBeDisabled();
  release(); await expect(page.getByText("The sample could not be loaded (HTTP 500).")).toBeVisible(); await expect(samples.getByRole("button", { name: "Android app" })).toBeEnabled(); await expect(page).toHaveURL(/#\/analyze$/);
});
