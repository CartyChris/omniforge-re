import { expect, test, type Page } from "@playwright/test";
import { noErrors, prepare, underProductionCsp } from "./helpers";

const term = (page: Page) => page.getByTestId("linux-terminal").locator(".xterm-rows");
async function typeLine(page: Page, line: string) {
  await page.getByTestId("linux-terminal").locator(".xterm-helper-textarea").focus();
  await page.keyboard.type(line); await page.keyboard.press("Enter");
}

test.describe.configure({ mode: "serial" });

test("Linux Sandbox: boots a real Linux VM in the browser under the production CSP, runs commands, takes uploads, survives navigation", async ({ page }) => {
  test.setTimeout(240_000);
  const errors = await prepare(page);
  await underProductionCsp(page);
  await page.goto("/#/linux");
  await expect(page.getByRole("heading", { name: "Linux Sandbox" })).toBeVisible();
  await page.getByTestId("linux-boot").click();
  await expect(page.getByText(/Running · booted in/)).toBeVisible({ timeout: 120_000 });
  await expect(term(page)).toContainText("/root/work", { timeout: 30_000 });

  // arithmetic the browser could not fake: it comes back from the VM's shell
  await typeLine(page, "echo result=$((6*7)); uname -s");
  await expect(term(page)).toContainText("result=42");
  await expect(term(page)).toContainText("Linux");

  // upload a file through the serial line and run it with the image's Lua
  await page.getByTestId("linux-upload").setInputFiles({ name: "hello.lua", mimeType: "text/plain", buffer: Buffer.from('print("lua:" .. 7*6)\n') });
  await expect(page.getByText(/1 file copied to \/root\/work/)).toBeVisible({ timeout: 30_000 });
  await typeLine(page, "lua hello.lua");
  await expect(term(page)).toContainText("lua:42");

  // 1.6: `python` inside the VM runs on the host's Pyodide engine through the serial bridge — the sum is computed by CPython
  await typeLine(page, "printf 'import sys\\nprint(\"py:\", sum(range(10)), sys.version_info[0])\\n' > s.py && python s.py");
  await expect(term(page)).toContainText("py: 45 3", { timeout: 120_000 });

  // a quick command button
  await page.getByRole("button", { name: "uname -a" }).click();
  await expect(term(page)).toContainText("i686");

  // the VM keeps running while you use the rest of the app, and the terminal history comes back
  await page.goto("/#/");
  await page.goto("/#/linux");
  await expect(page.getByText(/Running · booted in/)).toBeVisible();
  await expect(term(page)).toContainText("lua:42");
  await typeLine(page, "echo still=$((1+1))");
  await expect(term(page)).toContainText("still=2");

  await page.getByRole("button", { name: "Power off" }).click();
  await expect(page.getByTestId("linux-boot")).toBeVisible();
  noErrors(errors);
});

test("Linux Sandbox: the BIOS and Linux image ship with the app (same origin, no third-party host)", async ({ request }) => {
  for (const [path, min] of [["/linux/seabios.bin", 100_000], ["/linux/vgabios.bin", 30_000], ["/linux/linux.iso", 5_000_000], ["/linux/bzImage", 2_000_000]] as const) {
    const r = await request.get(path); expect(r.status(), path).toBe(200);
    expect((await r.body()).length, path).toBeGreaterThan(min);
  }
});
