import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { mockModelSettings, mockProvider, noErrors, prepare } from "./helpers";

const devices = [
  { id: "usb:2e8a:0005", name: "Raspberry Pi Pico", kind: "dev-board", transport: "usb", via: ["webusb"], vendor: "Raspberry Pi" },
  { id: "net:uuid:tv", name: "Living room TV", kind: "tv", transport: "network", via: ["ssdp"] },
];

test("Frankenstein builder: spec + devices → compatibility matrix, clashes-aware plan, schematic and blueprint; export, save, hand to AI; kept after reload", async ({ page }) => {
  const errors = await prepare(page, mockModelSettings);
  await page.addInitScript((d) => { try { if (!localStorage.getItem("omniforge.devices.last")) localStorage.setItem("omniforge.devices.last", JSON.stringify({ at: Date.now(), devices: d })); } catch { /* sandboxed */ } }, devices);
  await page.goto("/#/frankenstein");
  await expect(page.getByRole("heading", { name: "Frankenstein Builder" })).toBeVisible();
  await page.getByRole("button", { name: "Load an example spec" }).click();

  const matrix = page.getByTestId("fusion-matrix");
  const row = (name: string) => matrix.locator("tbody tr", { hasText: name });
  const cell = (name: string, col: number) => row(name).locator("td").nth(col);
  const col = (label: string) => matrix.locator("thead th").evaluateAll((ths, l) => ths.findIndex((t) => t.textContent === l) - 1, label);
  await expect(matrix.locator("tbody tr")).toHaveCount(4);
  // a file:// page cannot register a service worker; Chrome can
  await expect(cell("Works offline", await col("Single HTML file"))).toContainText("No");
  await expect(cell("Works offline", await col("Chrome / Edge (desktop)"))).toContainText("Yes");
  // USB serial: Chrome yes, Safari no
  await expect(cell("Flash firmware to a board over USB serial", await col("Safari (macOS)"))).toContainText("No");
  await expect(page.getByTestId("fusion-viable")).toContainText("Chrome / Edge (desktop)");

  // add both devices: the TV needs LAN discovery, which no browser has
  await page.getByRole("checkbox", { name: "Use device Raspberry Pi Pico" }).click();
  await page.getByRole("checkbox", { name: "Use device Living room TV" }).click();
  await expect(matrix.locator("tbody tr")).toHaveCount(6);
  await expect(cell("Use Living room TV", await col("Chrome / Edge (desktop)"))).toContainText("No");
  await expect(page.getByTestId("fusion-viable")).toContainText("Desktop app + native helper");
  await expect(page.getByTestId("fusion-viable")).not.toContainText("Chrome");
  // excluding the TV part puts Chrome back
  await page.getByRole("checkbox", { name: "Include Use Living room TV" }).click();
  await expect(page.getByTestId("fusion-viable")).toContainText("Chrome / Edge (desktop)");
  await page.getByRole("checkbox", { name: "Include Use Living room TV" }).click();

  // build for Chrome: the plan gets adapters for what Chrome lacks; the schematic draws them dashed
  await page.getByRole("combobox", { name: "Build for" }).click();
  await page.getByRole("option", { name: /Chrome \/ Edge \(desktop\)/ }).click();
  await expect(page.getByTestId("fusion-plan")).toContainText("Adapter: Find devices on the local network");
  await expect(page.getByTestId("fusion-schematic").locator("path[stroke-dasharray]").first()).toBeAttached();
  await expect(page.getByTestId("fusion-blueprint")).toContainText("# Bench Buddy — blueprint");

  // export the blueprint
  await page.getByRole("button", { name: "Export the blueprint" }).click();
  const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("menuitem", { name: /^Markdown/ }).click()]);
  expect(dl.suggestedFilename()).toBe("bench-buddy-blueprint.md");
  const md = await readFile((await dl.path())!, "utf8");
  for (const h of ["# Bench Buddy — blueprint", "## Compatibility", "## Transplant plan", "```mermaid", "flowchart LR", "- [ ] Works offline: Works offline"]) expect(md).toContain(h);

  // save to the workspace: it appears as a folder the builder can take parts from
  await page.getByRole("button", { name: "Save to workspace" }).click();
  await expect(page.getByTestId("fusion-sources").getByText("blueprints/bench-buddy/")).toBeVisible();

  // kept after a reload
  await page.reload();
  await expect(page.getByLabel("Name")).toHaveValue("Bench Buddy");
  await expect(matrix.locator("tbody tr")).toHaveCount(6);

  // hand to AI Chat with no model yet: the prompt is kept (not lost) and promised
  await page.getByRole("button", { name: "Build it with AI" }).click();
  await expect(page).toHaveURL(/#\/chat/);
  await expect(page.getByText("A prompt is waiting for you")).toBeVisible();
  // connect a model: the prompt fills a new chat, nothing sent
  await page.evaluate((p) => localStorage.setItem("omniforge.providers", JSON.stringify(p)), mockProvider);
  await page.reload();
  await expect(page.getByLabel("Message", { exact: true })).toHaveValue(/^Build "Bench Buddy" for Chrome \/ Edge \(desktop\)\./);
  await expect(page.getByRole("radio", { name: "Orchestrator" })).toHaveAttribute("aria-checked", "true");
  noErrors(errors);
});
