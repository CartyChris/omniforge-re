import { expect, test } from "@playwright/test";
import { noErrors, prepare } from "./helpers";

test("hero: the generative canvas sits behind the dashboard hero, decorative and non-interactive", async ({ page }) => {
  const errors = await prepare(page);
  await page.goto("/#/");
  const c = page.getByTestId("hero-canvas");
  await expect(c).toHaveCount(1);
  await expect(c).toHaveAttribute("aria-hidden", "true");
  expect(await c.evaluate((el) => getComputedStyle(el).pointerEvents)).toBe("none");
  expect(await c.evaluate((el) => getComputedStyle(el).position)).toBe("absolute");
  // the hero text stays clickable/visible above it
  await expect(page.getByRole("heading", { name: /Understand any app/ })).toBeVisible();
  noErrors(errors);
});

test("motion: stagger children animate normally and have no animation under reduced motion", async ({ page }) => {
  await prepare(page);
  await page.goto("/#/applications");
  const first = page.locator(".stagger > *").first();
  await expect(first).toBeVisible();
  expect(await first.evaluate((el) => getComputedStyle(el).animationName)).toBe("rise-in");
  expect(await page.locator("main").evaluate((el) => getComputedStyle(el).animationName)).toBe("page-enter");

  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.reload();
  await expect(first).toBeVisible();
  const names = await page.locator(".stagger > *").evaluateAll((els) => els.map((el) => getComputedStyle(el).animationName));
  expect(names.length).toBeGreaterThan(0);
  expect(new Set(names)).toEqual(new Set(["none"]));
  expect(await page.locator("main").evaluate((el) => getComputedStyle(el).animationName)).toBe("none");
});

test("shortcuts: ? opens the shortcuts dialog, Escape closes it, and the palette lists it", async ({ page }) => {
  await prepare(page);
  await page.goto("/#/");
  await page.locator("main").click({ position: { x: 5, y: 5 } }); // focus the page, not the omnibox
  await page.keyboard.press("?");
  const dlg = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(dlg).toBeVisible();
  await expect(dlg.getByText("Open the command palette").first()).toBeVisible();
  await expect(dlg.getByText("Feature Library")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dlg).toHaveCount(0);

  // typing "?" in an input must not open it
  await page.getByPlaceholder(/./).first().focus();
  await page.keyboard.press("?");
  await expect(dlg).toHaveCount(0);

  // command palette item
  await page.keyboard.press("Control+k");
  await page.getByPlaceholder(/Type a URL, a GitHub repo/).fill("keyboard shortcuts");
  await page.keyboard.press("Enter");
  await expect(dlg).toBeVisible();
});

test("celebrations: the toggle persists across navigation, and gates the burst", async ({ page }) => {
  const errors = await prepare(page);
  await page.goto("/#/settings");
  const sw = page.getByRole("switch", { name: "Celebrations" });
  await expect(sw).toHaveAttribute("aria-checked", "true");

  // on: a finished job triggers a short burst that cleans itself up
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("omniforge:celebrate")));
  await expect(page.getByTestId("celebrate")).toHaveCount(1);
  await expect(page.getByTestId("celebrate")).toHaveCount(0, { timeout: 2500 });

  await sw.click();
  await expect(sw).toHaveAttribute("aria-checked", "false");
  await page.goto("/#/");
  await expect(page.getByTestId("hero-canvas")).toHaveCount(1);
  await page.goto("/#/settings");
  await expect(page.getByRole("switch", { name: "Celebrations" })).toHaveAttribute("aria-checked", "false");
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("omniforge.settings") ?? "{}").celebrations)).toBe(false);

  // off: no burst
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("omniforge:celebrate")));
  await page.waitForTimeout(150);
  await expect(page.getByTestId("celebrate")).toHaveCount(0);
  noErrors(errors);
});
