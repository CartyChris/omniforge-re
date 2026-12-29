import fs from "node:fs";
import type { Page } from "@playwright/test";
import { expect, test } from "./test";
import { noErrors, prepare } from "./helpers";
import { layoutProblems, SIZES } from "./layout";

const URL_ = "http://127.0.0.1:4010/watch";
const serve = (page: Page, v: 1 | 2) => page.request.get(`http://127.0.0.1:4010/__watch?v=${v}`);
const analyse = async (page: Page) => {
  await page.goto("/#/analyze"); await page.getByLabel(/Website URL, GitHub repository/).fill(URL_);
  await page.getByRole("button", { name: /Analyze/ }).last().click();
};
const results = async (page: Page) => { await page.getByText("Open results").waitFor({ timeout: 90_000 }); await page.getByRole("button", { name: "Open results" }).click(); };

test("analyse a site again: the earlier run is kept and the Changes tab says what is different, price first", async ({ page }) => {
  const errors = await prepare(page);
  await serve(page, 1); await analyse(page); await results(page);
  await expect(page.getByRole("tab", { name: "Overview" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Changes" })).toHaveCount(0); // nothing to compare with yet
  await serve(page, 2);
  await page.getByRole("button", { name: "Analyse again" }).click(); await results(page);
  await page.getByRole("tab", { name: "Changes" }).click();
  const items = page.getByTestId("change-item");
  await expect(items.first()).toContainText("Price text changed on /watch: $10 → $12");
  await expect(items.filter({ hasText: "New form on /watch: POST /api/subscribe" })).toBeVisible();
  await expect(items.filter({ hasText: /Text changed on \/watch/ })).toBeVisible(); // a pattern minds the case: "Price text changed on /watch" is another item
  await expect(page.getByTestId("changes-summary")).toContainText(/changes?: 1 price/);
  // evidence of both runs opens from the item
  await items.first().getByRole("button", { name: /evidence/ }).click();
  await items.first().getByRole("button", { name: "observed" }).first().click();
  await expect(page.getByText("Captured")).toBeVisible(); await page.keyboard.press("Escape");
  // filters
  await page.getByRole("radio", { name: /^high / }).click(); await expect(items).toHaveCount(1);
  await page.getByRole("radio", { name: /^All / }).click();
  // exports
  const [md] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Export the changes as Markdown" }).click()]);
  const text = fs.readFileSync((await md.path())!, "utf8"); expect(text).toContain("# What changed"); expect(text).toContain("$10 → $12");
  const [json] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Export the changes as JSON" }).click()]);
  expect(JSON.parse(fs.readFileSync((await json.path())!, "utf8"))).toMatchObject({ sameTarget: true });
  await page.setViewportSize(SIZES["small phone"]); await page.waitForTimeout(200); expect(await layoutProblems(page)).toEqual([]);
  await page.setViewportSize(SIZES.laptop);
  // the list shows both runs of the target and links to the changes; Compare shows the same list
  await page.goto("/#/investigations");
  await expect(page.getByTestId("inv-runs").first()).toContainText("Run 2 of 2"); await expect(page.getByTestId("inv-runs").nth(1)).toContainText("Run 1 of 2");
  await expect(page.getByRole("link", { name: /^What changed in/ })).toHaveCount(1);
  const boxes = page.getByRole("checkbox", { name: /to compare/ }); await boxes.nth(0).check(); await boxes.nth(1).check();
  await page.getByRole("button", { name: /^Compare/ }).click();
  await expect(page.getByRole("heading", { name: "What changed" })).toBeVisible(); await expect(items.first()).toContainText("$10 → $12"); // older run first, whatever the order of picking
  await serve(page, 1);
  noErrors(errors);
});
