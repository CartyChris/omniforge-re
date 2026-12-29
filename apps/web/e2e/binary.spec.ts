import { readFileSync } from "node:fs";
import { expect, test } from "./test";
import { noErrors, prepare, underProductionCsp } from "./helpers";

const fixture = (n: string) => readFileSync(new URL(`../../../packages/core/test/fixtures/binary/${n}`, import.meta.url));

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

/** Binary Lab's worker as the page sees it: count the ones started and ended, and optionally never let the disassembler arrive. */
const watchWorkers = (page: import("./test").Page) => page.addInitScript(() => {
  const w = window as unknown as { labWorkers: number }; w.labWorkers = 0; const Real = Worker;
  window.Worker = class extends Real { constructor(u: string | URL, o?: WorkerOptions) { super(u, o); if (/binary\.worker/.test(String(u))) w.labWorkers++; } terminate() { w.labWorkers--; super.terminate(); } };
});

test("Binary Lab: works in a worker, can be stopped while analysing, and opens the next file", async ({ page }) => {
  test.setTimeout(120_000);
  const errors = await prepare(page); await watchWorkers(page);
  let release = () => {}; const held = new Promise<void>((r) => { release = r; });
  await page.route(/capstone[^/]*\.wasm/, async (r) => { await held; await r.continue().catch(() => {}); });
  await page.goto("/#/binary"); const running = () => page.evaluate(() => (window as unknown as { labWorkers: number }).labWorkers);
  const input = page.getByTestId("binary-file"); const elf = { name: "hello.elf", mimeType: "application/octet-stream", buffer: fixture("hello-x86_64.elf") };
  await input.setInputFiles(elf);
  await expect(page.getByTestId("binary-progress")).toContainText("Loading the disassembler", { timeout: 30_000 }); expect(await running()).toBe(1);
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(page.getByTestId("binary-progress")).toBeHidden(); expect(await running()).toBe(0);
  await expect(page.getByText("Analysis stopped.")).toBeVisible(); release();
  await input.setInputFiles(elf);
  await expect(page.getByTestId("bin-kind")).toHaveText("ELF64 PIE executable", { timeout: 30_000 }); expect(await running()).toBe(1);
  await page.getByRole("tab", { name: /Functions/ }).click(); await expect(page.getByTestId("functions")).toContainText("main");
  await expect(page.getByTestId("listing")).toContainText("ret");
  await page.getByRole("tab", { name: /Strings/ }).click(); await page.getByTestId("strings-search").fill("libc"); await expect(page.getByTestId("strings")).toContainText("libc.so.6");
  await page.getByRole("tab", { name: "Hex" }).click(); await expect(page.getByTestId("hex")).toContainText("00000000  7f 45 4c 46");
  await page.goto("/#/"); await expect.poll(running).toBe(0); // leaving the page ends it
  noErrors(errors);
});

test("Binary Lab: a universal binary switches architecture without opening the file again; without workers it still works", async ({ page }) => {
  test.setTimeout(120_000);
  const errors = await prepare(page);
  await page.addInitScript(() => { const Real = Worker; window.Worker = class extends Real { constructor(u: string | URL, o?: WorkerOptions) { if (/binary\.worker/.test(String(u))) throw new Error("no workers here"); super(u, o); } }; });
  await page.goto("/#/binary");
  await page.getByTestId("binary-file").setInputFiles({ name: "hello.macho", mimeType: "application/octet-stream", buffer: fixture("hello-universal.macho") });
  await expect(page.getByText(/could not start a background worker/)).toBeVisible({ timeout: 30_000 });
  const arch = page.getByTestId("bin-arch"); await expect(arch).toBeVisible({ timeout: 30_000 }); const first = await arch.textContent();
  await page.getByText(/Universal binary — slice/).locator("..").getByRole("button").nth(1).click();
  await expect(arch).not.toHaveText(first!, { timeout: 30_000 });
  noErrors(errors);
});
