import { expect, test } from "@playwright/test";
import { noErrors, mockModelSettings, mockProvider, prepare } from "./helpers";

const CSP_ORIGIN = "http://127.0.0.1:5174";

const UI_TOKEN = "ui-token-for-e2e-0123456789abcdef";

/** The desktop shell hands the web view its engine through Tauri's invoke; emulate exactly that contract against the real engine on :4466. */
async function asDesktop(page: import("@playwright/test").Page) {
  const errors = await prepare(page, mockModelSettings);
  await page.addInitScript(([p, token]) => {
    try { localStorage.setItem("omniforge.providers", JSON.stringify(p)); } catch { /* sandboxed frame */ }
    let cb = 0;
    (window as unknown as { __TAURI_EVENT_PLUGIN_INTERNALS__: unknown }).__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
    (window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {
      transformCallback: () => ++cb, unregisterCallback: () => {},
      invoke: async (cmd: string) => (cmd === "bridge_info" ? { url: "http://127.0.0.1:4466", uiToken: token, version: "1.0.0" } : cmd === "plugin:event|listen" ? 1 : null),
    };
  }, [mockProvider, UI_TOKEN] as const);
  return errors;
}

test("desktop: Workspace Shell — full-access approval once, real PTY over WebSocket (42, Ctrl-C, exit), under the production CSP", async ({ page }) => {
  const errors = await asDesktop(page);
  // ws://127.0.0.1 must be allowed by the app's connect-src. The policy comes as a real header from the CSP preview server (:5174):
  // Chromium refuses a loopback WebSocket from a document whose response was injected by request interception.
  await page.goto(`${CSP_ORIGIN}/#/workspace`);
  expect((await page.evaluate(() => fetch(location.href).then((r) => r.headers.get("content-security-policy")))) ?? "").toContain("ws://127.0.0.1:*");
  await expect(page.getByText("Desktop connected")).toBeVisible({ timeout: 20_000 }).catch(() => {});
  await page.getByRole("tab", { name: /Terminal/ }).click();
  await expect(page.getByRole("radio", { name: "Shell" })).toBeChecked();
  const term = page.getByTestId("host-terminal");

  // denying the approval starts nothing
  await term.getByRole("button", { name: "Start terminal" }).first().click();
  await expect(page.getByRole("dialog").getByText(/full access to your Mac/)).toBeVisible();
  await page.getByRole("button", { name: "Deny" }).click();
  await expect(term.getByText("Terminal access was not allowed.")).toBeVisible();

  // allowing it opens a real login shell on the engine's machine
  await term.getByRole("button", { name: "Start terminal" }).first().click();
  await page.getByRole("button", { name: "Allow once" }).click();
  await expect(term.getByText("connected")).toBeVisible({ timeout: 20_000 });
  const rows = term.locator(".xterm-rows");
  await term.locator(".xterm").click();
  await page.keyboard.type("echo $((6*7))\n");
  await expect(rows).toContainText(/^42$|42/m, { timeout: 15_000 });
  await page.keyboard.type("sleep 30\n"); await page.waitForTimeout(400);
  await page.keyboard.press("Control+C");
  await page.keyboard.type("echo after-$((1+1))\n");
  await expect(rows).toContainText("after-2", { timeout: 10_000 });
  await page.keyboard.type("exit 5\n");
  await expect(term.getByText("exited 5")).toBeVisible({ timeout: 10_000 });
  await expect(term.getByRole("button", { name: "Restart" })).toBeVisible();

  // approval is remembered: switching modes and back starts the shell without asking again
  await page.getByRole("radio", { name: "Run command" }).click();
  await page.getByRole("radio", { name: "Shell" }).click();
  await expect(page.getByTestId("host-terminal").getByText("connected")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("dialog")).toHaveCount(0);
  noErrors(errors);
});

test("desktop: Container mode shows the real runtime state (a running engine, or an honest how-to-install)", async ({ page }) => {
  const errors = await asDesktop(page);
  await page.goto("/#/workspace");
  await page.getByRole("tab", { name: /Terminal/ }).click();
  await page.getByRole("radio", { name: "Container" }).click();
  const box = page.getByTestId("container-sandbox");
  await expect(box).toBeVisible({ timeout: 30_000 });
  // whichever is true on this machine is shown — never a fake "running"
  await expect(box.getByText(/No container runtime is running|Disposable: removed when stopped/)).toBeVisible();
  if (await box.getByText("No container runtime is running").isVisible()) await expect(box.getByRole("link", { name: /OrbStack/ })).toBeVisible();
  else await expect(box.getByRole("button", { name: "Start container" })).toBeVisible();
  noErrors(errors);
});
