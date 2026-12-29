import { readFileSync } from "node:fs";
import { strToU8, zipSync } from "fflate";
import { expect, test } from "./test";
import { noErrors, prepare, underProductionCsp } from "./helpers";

const file = (n: string) => readFileSync(new URL(`../../../${n}`, import.meta.url));

test("an iPhone app dropped on Analyze: identity, permissions in plain words, and no key or buyer in what is kept", async ({ page }) => {
  test.setTimeout(120_000); const errors = await prepare(page); await underProductionCsp(page); await page.goto("/#/analyze");
  const plist = (d: Record<string, string>) => strToU8(`<?xml version="1.0"?><plist version="1.0"><dict>${Object.entries(d).map(([k, v]) => `<key>${k}</key><string>${v}</string>`).join("")}</dict></plist>`);
  const key = ["AKIA", "Z7Q2W4E6R3T5Y2U4"].join("");
  const ipa = zipSync({ "Payload/Shop.app/Info.plist": plist({ CFBundleIdentifier: "com.example.shop", CFBundleName: "Shop", CFBundleShortVersionString: "3.1", NSCameraUsageDescription: `Scan ${key}` }), "iTunesMetadata.plist": plist({ appleId: "jane.buyer@icloud.example" }) });
  await page.locator("input[type=file]").first().setInputFiles({ name: "Shop.ipa", mimeType: "application/octet-stream", buffer: Buffer.from(ipa) });
  await page.getByRole("button", { name: "Open results" }).click({ timeout: 60_000 });
  await expect(page.getByText("App package identity")).toBeVisible(); await expect(page.getByText(/iOS app \(IPA\): Shop 3\.1/).first()).toBeVisible();
  await page.getByRole("tab", { name: /^Findings/ }).click(); await expect(page.getByText("Asks for: take photos and record video").first()).toBeVisible();
  const text = await page.locator("main").innerText(); expect(text).not.toContain(key); expect(text).not.toContain("jane.buyer"); noErrors(errors);
});

test("a Word document is read as requirements, a picture as a screenshot", async ({ page }) => {
  test.setTimeout(120_000); const errors = await prepare(page); await underProductionCsp(page); await page.goto("/#/analyze");
  await page.locator("input[type=file]").first().setInputFiles({ name: "brief.docx", mimeType: "application/octet-stream", buffer: file("packages/core/test/fixtures/documents/brief.docx") });
  await page.getByRole("button", { name: "Open results" }).click({ timeout: 60_000 }); await expect(page.getByText("Documents read", { exact: true })).toBeVisible();
  await page.goto("/#/analyze"); await page.locator("input[type=file]").first().setInputFiles({ name: "graph.png", mimeType: "image/png", buffer: file("docs/screenshots/graph.png") });
  await expect(page.getByText(/size and colours/i).first()).toBeVisible({ timeout: 60_000 }); noErrors(errors);
});
