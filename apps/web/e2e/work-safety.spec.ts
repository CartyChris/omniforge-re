import { expect, test, type Page } from "@playwright/test";
import { mockModelSettings, mockProvider, noErrors, prepare } from "./helpers";

/**
 * Work that must not be lost: text still being typed, and files written in the Computer use machine when the tab is hidden and
 * then killed (what a phone does to a background tab). Each test takes the step a user would and checks the work is still there.
 */
async function withModel(page: Page) {
  const errors = await prepare(page, mockModelSettings);
  await page.addInitScript((p) => { try { localStorage.setItem("omniforge.providers", JSON.stringify(p)); } catch { /* sandboxed frame */ } }, mockProvider);
  return errors;
}

test("a half-written chat message and a team goal come back after a reload, and a sent message is not restored", async ({ page }) => {
  const errors = await withModel(page);
  await page.goto("/#/chat");
  const box = page.getByTestId("chat-composer").locator("textarea").first();
  await box.fill("Compare these two login flows and list the differences");
  await page.reload();
  await expect(page.getByTestId("chat-composer").locator("textarea").first()).toHaveValue("Compare these two login flows and list the differences");

  await page.goto("/#/agents");
  const goal = page.getByPlaceholder(/Build a to-do app/);
  await goal.fill("Ship a pricing page with tests");
  await page.reload();
  await expect(page.getByPlaceholder(/Build a to-do app/)).toHaveValue("Ship a pricing page with tests");

  // once sent, the draft is gone: a reload does not put the old message back in the box
  await page.goto("/#/chat");
  await page.getByTestId("chat-composer").locator("textarea").first().press("Enter");
  await expect(page.getByTestId("chat-composer").locator("textarea").first()).toHaveValue("");
  await page.reload();
  await expect(page.getByTestId("chat-composer").locator("textarea").first()).toHaveValue("");
  noErrors(errors);
});

const term = (page: Page) => page.getByTestId("terminal").locator(".xterm-rows");
async function typeLine(page: Page, line: string) {
  await expect(term(page)).toContainText("~", { timeout: 30_000 });
  await expect(async () => {
    const n = Math.floor(Math.random() * 1e6);
    await page.getByTestId("terminal").locator(".xterm-helper-textarea").focus();
    await page.keyboard.type(`echo ok$((${n}+1))`); await page.keyboard.press("Enter");
    await expect(term(page)).toContainText(`ok${n + 1}`, { timeout: 3_000 });
  }).toPass({ timeout: 30_000 });
  await page.getByTestId("terminal").locator(".xterm-helper-textarea").focus();
  await page.keyboard.type(line); await page.keyboard.press("Enter");
}
async function boot(page: Page) {
  await page.goto("/#/computer");
  const machine = page.getByRole("dialog", { name: "Machine" });
  await expect(machine.getByTestId("support")).toContainText("ready", { timeout: 60_000 });
  await machine.getByRole("radio", { name: /Base shell/ }).click();
  await machine.getByRole("button", { name: /^Boot / }).click();
  await expect(machine.getByTestId("machine-status")).toHaveText("Running", { timeout: 150_000 });
  await expect(page.getByRole("tab", { name: "Terminal 1" })).toBeVisible({ timeout: 30_000 });
  return machine;
}

test("Computer use: a file written just before the tab is hidden survives the tab being killed, and closing a running machine asks first", async ({ browser }) => {
  test.setTimeout(420_000);
  const context = await browser.newContext();
  const page = await context.newPage();
  await prepare(page);
  const machine = await boot(page);
  const word = `kept-${Date.now()}`;
  await typeLine(page, `echo ${word} > /data/omni-keep.txt && echo written-$((1+1))`);
  await expect(term(page)).toContainText("written-2", { timeout: 30_000 });
  // the tab goes to the background (a phone switching apps): the guest is asked to write everything back to the saved disk
  await page.evaluate(() => { Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" }); document.dispatchEvent(new Event("visibilitychange")); });
  await expect(machine.getByTestId("disk-saved")).toBeVisible({ timeout: 15_000 });
  // then the tab is killed without any further chance to save (no beforeunload, no clean power off)
  await page.close({ runBeforeUnload: false });

  const again = await context.newPage();
  await prepare(again);
  await boot(again);
  await typeLine(again, "echo got=$(cat /data/omni-keep.txt)");
  await expect(term(again)).toContainText(`got=${word}`, { timeout: 30_000 });

  // closing the tab while the machine is on asks first
  const dialog = again.waitForEvent("dialog");
  await again.close({ runBeforeUnload: true });
  const d = await dialog; expect(d.type()).toBe("beforeunload"); await d.accept();
  await context.close();
});
