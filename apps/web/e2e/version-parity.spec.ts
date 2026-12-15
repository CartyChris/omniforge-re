import { expect, test, type Page } from "@playwright/test";
import { noErrors, prepare } from "./helpers";

/**
 * The macOS app runs this same web build in a WebView. These tests pretend to be that app (a stub __TAURI_INTERNALS__ whose engine
 * is unreachable, as on a broken install) to check the two things that decide whether the desktop looks like the web:
 * the update notice (an outdated app is the usual cause), and that no page lays out differently in "desktop" mode.
 */
const pretendDesktop = () => {
  (window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = { invoke: () => Promise.reject(new Error("no desktop engine in this test")) };
};
const latest = (page: Page, tag: string) => page.route("https://api.github.com/repos/CartyChris/omniforge-re/releases/latest", (r) => r.fulfill({ json: { tag_name: tag, html_url: `https://github.com/CartyChris/omniforge-re/releases/tag/${tag}` } }));

test("Settings shows this build's version, and Check for updates reports the latest release", async ({ page }) => {
  const errors = await prepare(page);
  await latest(page, "v99.0.0");
  await page.goto("/#/settings");
  const card = page.getByTestId("version-card");
  await expect(card.getByTestId("app-version")).toHaveText(/^\d+\.\d+\.\d+$/);
  await expect(card).toContainText("web app");
  await card.getByRole("button", { name: "Check for updates" }).click();
  await expect(card.getByTestId("update-status")).toHaveText("Version 99.0.0 is available.");
  await page.waitForTimeout(4500);
  await expect(page.getByTestId("update-banner")).toHaveCount(0); // the web app is always the latest deploy
  noErrors(errors);
});

test("the macOS app offers a newer release once, and dismissing hides it until the next one", async ({ page }) => {
  await prepare(page);
  await page.addInitScript(pretendDesktop);
  await latest(page, "v99.0.0");
  await page.goto("/#/");
  const banner = page.getByTestId("update-banner");
  await expect(banner).toContainText("OmniForge RE 99.0.0 is available", { timeout: 15_000 });
  await expect(banner.getByRole("button", { name: "Download 99.0.0" })).toBeVisible();
  await banner.getByRole("button", { name: "Dismiss update notice" }).click();
  await expect(banner).toBeHidden();
  await page.reload();
  await page.waitForTimeout(5000);
  await expect(banner).toBeHidden();
});

test("no update notice when the macOS app is current", async ({ page }) => {
  await prepare(page);
  await latest(page, "v0.0.1");
  await page.addInitScript(pretendDesktop);
  await page.goto("/#/");
  await page.waitForTimeout(5500);
  await expect(page.getByTestId("update-banner")).toHaveCount(0);
});

/** Boxes of the page and its direct children, relative to the page. */
const layout = (page: Page, testId: string) => page.getByTestId(testId).evaluate((el) => {
  const o = el.getBoundingClientRect();
  const box = (r: DOMRect) => [Math.round(r.left - o.left), Math.round(r.top - o.top), Math.round(r.width), Math.round(r.height)];
  const main = el.closest("main") ?? document.body;
  return { page: box(o), left: Math.round(o.left - main.getBoundingClientRect().left), right: Math.round(main.getBoundingClientRect().right - o.right), children: [...el.children].map((c) => box(c.getBoundingClientRect())), overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth };
});

for (const size of [{ width: 1360, height: 880, name: "default" }, { width: 900, height: 600, name: "minimum" }]) {
  test(`Agent Teams lays out the same in the macOS app as on the web (${size.name} window, ${size.width}×${size.height})`, async ({ browser }) => {
    const shots: Awaited<ReturnType<typeof layout>>[] = [];
    for (const desktop of [false, true]) {
      const ctx = await browser.newContext({ viewport: { width: size.width, height: size.height } }); const page = await ctx.newPage();
      await prepare(page);
      if (desktop) await page.addInitScript(pretendDesktop);
      await page.goto("/#/agents");
      await expect(page.getByTestId("agent-teams-page")).toBeVisible();
      await page.waitForTimeout(400);
      shots.push(await layout(page, "agent-teams-page"));
      await ctx.close();
    }
    const [web, mac] = shots as [Awaited<ReturnType<typeof layout>>, Awaited<ReturnType<typeof layout>>];
    expect(web.overflow).toBe(false);
    expect(mac).toEqual(web);
    expect(Math.abs(web.left - web.right)).toBeLessThanOrEqual(1); // centred: equal gutters
  });
}
