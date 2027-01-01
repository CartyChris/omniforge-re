import fs from "node:fs";
import { expect, test } from "./test";
import { mockModelSettings, mockProvider, prepare } from "./helpers";
const OUT = new URL("../lab-out/", import.meta.url).pathname; fs.mkdirSync(OUT, { recursive: true });
const say = (s: string) => fs.appendFileSync(`${OUT}notes.txt`, s.replace(/\n/g, " ") + "\n");
const ROUTES = ["", "analyze", "chat", "agents", "repo-rip", "investigations", "applications", "features", "frankenstein", "remake", "studio", "workspace", "launch", "runtimes", "models", "connect", "history", "settings"];
const TABS = [/^Overview/, /^Insights/, /^Features/, /^Findings|^Evidence/, /^Ask/, /^Report/];
for (const [name, vp, theme] of [["d", { width: 1440, height: 900 }, "dark"], ["m", { width: 390, height: 844 }, "light"]] as const) {
  test(`tour ${name}`, async ({ page }) => {
    test.setTimeout(240_000); page.setDefaultTimeout(8_000);
    await page.setViewportSize(vp);
    await prepare(page, { ...mockModelSettings, theme, themeId: theme });
    await page.addInitScript((p) => { try { localStorage.setItem("omniforge.providers", JSON.stringify(p)); } catch { /* */ } }, mockProvider);
    const shot = async (n: string) => { await page.waitForTimeout(700); await page.evaluate(() => document.querySelectorAll("[data-sonner-toaster]").forEach((t) => ((t as HTMLElement).style.display = "none"))).catch(() => {}); await page.screenshot({ path: `${OUT}${name}-${n}.jpg`, type: "jpeg", quality: 55 }).catch((e) => say(`${n} ${e.message.slice(0, 100)}`)); };
    await page.goto("/#/"); await shot("00-empty");
    await page.goto("/#/analyze"); await page.waitForTimeout(500);
    const box = page.getByRole("textbox").first(); await box.fill("http://127.0.0.1:4010/"); await shot("00-analyze-filled"); await box.press("Enter");
    await page.getByRole("button", { name: "Open results" }).first().click({ timeout: 60_000 }).catch(() => {});
    await expect(page.getByText(/Coverage checks/)).toBeVisible({ timeout: 20_000 }).catch((e) => say("no analysis " + e.message.slice(0, 200)));
    const inv = page.url(); say(`${name} inv ${inv}`);
    for (const [i, t] of TABS.entries()) { const tab = page.getByRole("tab", { name: t }).first(); if (await tab.count()) { await tab.click().catch(() => {}); await shot(`inv-${i}`); } else say(`no tab ${t}`); }
    say(`${name} tabs ${(await page.getByRole("tab").allInnerTexts()).join(" | ")}`);
    if (name === "m") { await page.goto("/#/"); await page.getByRole("button", { name: "More sections" }).click(); await shot("more"); await page.keyboard.press("Escape"); }
    await page.goto("/#/workspace"); await expect(page.getByText("This workspace is empty")).toBeVisible().catch(() => {}); if (name === "m") await page.getByRole("radio", { name: "Files" }).click().catch(() => {}); await page.waitForTimeout(600); await page.locator("input[type=file]").first().setInputFiles([{ name: "main.ts", mimeType: "text/plain", buffer: Buffer.from('import { greet } from "./lib";\nimport { z } from "zod";\nconst n: number = ;\n') }, { name: "package.json", mimeType: "application/json", buffer: Buffer.from('{"name":"demo","scripts":{"dev":"vite"},"dependencies":{}}') }]).catch((e) => say(e.message));
    if (name === "m") await page.getByRole("radio", { name: "Panels" }).click().catch(() => {});
    await page.getByRole("tab", { name: /^Problems/ }).click().catch((e) => say(e.message)); await page.getByRole("button", { name: "Check project" }).click().catch((e) => say(e.message)); await page.waitForTimeout(6000); await shot("problems");
    for (const r of ROUTES) { await page.goto(`/#/${r}`); await shot(`r-${r || "home"}`); }
  });
}
test("wide", async ({ page }) => { await page.setViewportSize({ width: 1680, height: 950 }); await prepare(page); await page.goto("/#/"); await page.waitForTimeout(1500); await page.screenshot({ path: `${OUT}w-home.jpg`, type: "jpeg", quality: 55 }); await page.goto("/#/settings"); await page.waitForTimeout(900); await page.getByText("Backup models").first().scrollIntoViewIfNeeded(); await page.screenshot({ path: `${OUT}w-settings.jpg`, type: "jpeg", quality: 55 }); });
