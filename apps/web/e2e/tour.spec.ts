import fs from "node:fs";
import { expect, test } from "./test";
import { mockModelSettings, mockProvider, prepare } from "./helpers";
const OUT = new URL("../lab-out/", import.meta.url).pathname; fs.mkdirSync(OUT, { recursive: true });
const say = (s: string) => fs.appendFileSync(`${OUT}notes.txt`, s.replace(/\n/g, " ") + "\n");
const ROUTES = ["", "analyze", "chat", "agents", "repo-rip", "investigations", "applications", "features", "frankenstein", "remake", "studio", "workspace", "launch", "runtimes", "models", "connect", "history", "settings"];
const TABS = [/^Overview/, /^Insights/, /^Features/, /^Findings|^Evidence/, /^Ask/, /^Report/];
for (const [name, vp, theme] of [["d", { width: 1440, height: 900 }, "omniforge-dark"], ["m", { width: 390, height: 844 }, "omniforge-light"]] as const) {
  test(`tour ${name}`, async ({ page }) => {
    test.setTimeout(900_000);
    await page.setViewportSize(vp);
    await prepare(page, { ...mockModelSettings, theme });
    await page.addInitScript((p) => { try { localStorage.setItem("omniforge.providers", JSON.stringify(p)); } catch { /* */ } }, mockProvider);
    const shot = async (n: string) => { await page.waitForTimeout(700); await page.evaluate(() => document.querySelectorAll("[data-sonner-toaster]").forEach((t) => ((t as HTMLElement).style.display = "none"))).catch(() => {}); await page.screenshot({ path: `${OUT}${name}-${n}.jpg`, type: "jpeg", quality: 55 }).catch((e) => say(`${n} ${e.message.slice(0, 100)}`)); };
    await page.goto("/#/"); await shot("00-empty");
    await page.goto("/#/analyze"); await page.waitForTimeout(500);
    const box = page.getByRole("textbox").first(); await box.fill("http://127.0.0.1:4010/"); await shot("00-analyze-filled"); await box.press("Enter");
    await expect(page.getByText(/Coverage checks/)).toBeVisible({ timeout: 120_000 }).catch((e) => say("no analysis " + e.message.slice(0, 200)));
    const inv = page.url(); say(`${name} inv ${inv}`);
    for (const [i, t] of TABS.entries()) { const tab = page.getByRole("tab", { name: t }).first(); if (await tab.count()) { await tab.click().catch(() => {}); await shot(`inv-${i}`); } else say(`no tab ${t}`); }
    say(`${name} tabs ${(await page.getByRole("tab").allInnerTexts()).join(" | ")}`);
    for (const r of ROUTES) { await page.goto(`/#/${r}`); await shot(`r-${r || "home"}`); }
  });
}
test("speed", async ({ browser }) => {
  test.setTimeout(600_000);
  for (const [label, cpu, net, vp] of [["desktop", 1, null, { width: 1440, height: 900 }], ["phone", 4, { latency: 150, down: 1.6e6 / 8 * 2.5 }, { width: 390, height: 844 }]] as const) {
    const rows: Record<string, number>[] = [];
    for (let i = 0; i < 7; i++) {
      const ctx = await browser.newContext({ viewport: vp, baseURL: "http://127.0.0.1:5173" }); const page = await ctx.newPage(); await prepare(page);
      await page.addInitScript(() => { const w = window as any; w.__lt = 0; w.__lcp = 0; new PerformanceObserver((l) => { for (const e of l.getEntries()) w.__lt += e.duration - 50; }).observe({ type: "longtask", buffered: true }); new PerformanceObserver((l) => { for (const e of l.getEntries()) w.__lcp = e.startTime; }).observe({ type: "largest-contentful-paint", buffered: true }); });
      const cdp = await ctx.newCDPSession(page); await cdp.send("Emulation.setCPUThrottlingRate", { rate: cpu }); await cdp.send("Network.enable");
      if (net) await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: net.latency, downloadThroughput: net.down, uploadThroughput: net.down });
      await page.goto("/#/"); await page.getByRole("heading", { name: /Understand any app/ }).waitFor();
      const ready = await page.evaluate(() => performance.now()); await page.waitForTimeout(2500);
      const m = await page.evaluate(() => ({ fcp: performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? 0, lcp: (window as any).__lcp, tbt: (window as any).__lt, js: performance.getEntriesByType("resource").filter((r) => /\.js/.test(r.name)).reduce((a, r: any) => a + r.decodedBodySize, 0) / 1024, n: performance.getEntriesByType("resource").length }));
      rows.push({ ready, ...m }); await ctx.close();
    }
    const med = (k: string) => Math.round(rows.map((r) => r[k]!).sort((a, b) => a - b)[3]!);
    say(`speed ${label} ready ${med("ready")} fcp ${med("fcp")} lcp ${med("lcp")} tbt ${med("tbt")} jsKB ${med("js")} requests ${med("n")}`);
  }
});
