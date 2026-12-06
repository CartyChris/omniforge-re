import { expect, test } from "@playwright/test";
import { noErrors, mockModelSettings, mockProvider, prepare } from "./helpers";

const UI_TOKEN = "ui-token-for-e2e-0123456789abcdef";

/** The desktop shell hands the web view its engine through Tauri's invoke; emulate exactly that contract against the real engine. */
async function asDesktop(page: import("@playwright/test").Page) {
  const errors = await prepare(page, mockModelSettings);
  await page.addInitScript(([p, token]) => {
    try { localStorage.setItem("omniforge.providers", JSON.stringify(p)); } catch { /* the sandboxed preview iframe has no storage */ }
    let cb = 0;
    (window as unknown as { __TAURI_EVENT_PLUGIN_INTERNALS__: unknown }).__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
    (window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {
      transformCallback: () => ++cb, unregisterCallback: () => {},
      invoke: async (cmd: string) => (cmd === "bridge_info" ? { url: "http://127.0.0.1:4466", uiToken: token, version: "1.0.0" } : cmd === "plugin:event|listen" ? 1 : null),
    };
  }, [mockProvider, UI_TOKEN] as const);
  return errors;
}

const MAIN_PY = "import sys\nprint('Hello from the sandbox', 6 * 7)\nprint('warn line', file=sys.stderr)\n";

test("desktop: a main.py in the workspace runs on the Mac after approving the exact steps, output streams back", async ({ page }) => {
  const errors = await asDesktop(page);
  await page.goto("/#/workspace");
  await page.locator("input[type=file]").first().setInputFiles({ name: "main.py", mimeType: "text/x-python", buffer: Buffer.from(MAIN_PY) });
  await page.getByText("main.py").first().waitFor();
  await page.getByRole("tab", { name: "Run", exact: true }).click();
  await expect(page.getByLabel("Runtime")).toBeVisible({ timeout: 20_000 }); // desktop engine connected
  await expect(page.getByLabel("Runtime").locator("option").first()).toHaveText("Auto: Python");
  await page.getByRole("button", { name: "Run", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("python3 -u main.py")).toBeVisible(); // the exact argv is shown before anything runs
  await dialog.getByRole("button", { name: "Allow once" }).click();
  const log = page.getByRole("log", { name: "Program output" });
  await expect(log).toContainText("Hello from the sandbox 42", { timeout: 30_000 });
  await expect(log).toContainText("warn line");
  await expect(log).toContainText("Exited with code 0");
  noErrors(errors);
});

test("desktop: denying the approval runs nothing", async ({ page }) => {
  const errors = await asDesktop(page);
  await page.goto("/#/workspace");
  await page.locator("input[type=file]").first().setInputFiles({ name: "main.py", mimeType: "text/x-python", buffer: Buffer.from(MAIN_PY) });
  await page.getByRole("tab", { name: "Run", exact: true }).click();
  await page.getByRole("button", { name: "Run", exact: true }).click({ timeout: 20_000 });
  await page.getByRole("dialog").getByRole("button", { name: "Deny" }).click();
  await expect(page.getByRole("log", { name: "Program output" })).not.toContainText("Hello from the sandbox");
  noErrors(errors);
});

test("web only: running Python needs the Mac app, with a download link; web code still previews", async ({ page }) => {
  const errors = await prepare(page);
  await page.goto("/#/workspace");
  await page.locator("input[type=file]").first().setInputFiles({ name: "main.py", mimeType: "text/x-python", buffer: Buffer.from(MAIN_PY) });
  await page.getByRole("tab", { name: "Run", exact: true }).click();
  await expect(page.getByText(/Running Python\/Go\/… needs the OmniForge Mac app/)).toBeVisible();
  await expect(page.getByText(/browser can still preview web code/)).toBeVisible();
  await expect(page.getByRole("link", { name: /Download the Mac app/ })).toHaveAttribute("href", "https://github.com/CartyChris/omniforge-re/releases/latest");
  await expect(page.getByRole("button", { name: "Run", exact: true })).toHaveCount(0);
  noErrors(errors);
});
