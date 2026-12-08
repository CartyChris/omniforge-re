import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { noErrors, prepare, underProductionCsp } from "./helpers";

const fixture = (n: string) => fs.readFileSync(path.join(__dirname, "../../../packages/core/test/fixtures/binary", n));

test("Binary Lab: parses and disassembles a real ELF in the browser under the production CSP", async ({ page }) => {
  test.setTimeout(120_000);
  const errors = await prepare(page);
  await underProductionCsp(page);
  await page.goto("/#/binary");
  await expect(page.getByRole("heading", { name: "Binary Lab" })).toBeVisible();
  await page.getByTestId("binary-file").setInputFiles({ name: "hello-x86_64.elf", mimeType: "application/octet-stream", buffer: fixture("hello-x86_64.elf") });
  await expect(page.getByTestId("bin-kind")).toHaveText("ELF64 PIE executable", { timeout: 30_000 });
  await expect(page.getByTestId("bin-arch")).toHaveText("x86_64");
  await expect(page.getByTestId("bin-entry")).toContainText("1060");
  // disassembly comes from Capstone (WebAssembly, self-hosted)
  await page.getByRole("tab", { name: /Functions/ }).click();
  await expect(page.getByTestId("functions")).toContainText("main", { timeout: 30_000 });
  noErrors(errors);
});

test("Binary Lab: WebAssembly modules become WAT; a non-binary is refused with a clear error", async ({ page }) => {
  test.setTimeout(120_000);
  const errors = await prepare(page);
  await underProductionCsp(page);
  await page.goto("/#/binary");
  await page.getByTestId("binary-file").setInputFiles({ name: "module.wasm", mimeType: "application/wasm", buffer: fixture("module.wasm") });
  await page.getByRole("tab", { name: /WebAssembly/ }).click({ timeout: 30_000 });
  await expect(page.getByTestId("wasm-functions")).toBeVisible();
  await expect(page.getByTestId("wat")).toContainText("func");
  await page.getByTestId("binary-file").setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("just text, not a program\n") });
  await expect(page.getByRole("alert")).toBeVisible();
  noErrors(errors);
});
