import fs from "node:fs";
import { test } from "./test"; import { prepare } from "./helpers";
const OUT = new URL("../lab-out/", import.meta.url).pathname; fs.mkdirSync(OUT, { recursive: true }); const say = (s: string) => fs.appendFileSync(`${OUT}notes.txt`, s + "\n");
test("speed", async ({ browser }) => {
  test.setTimeout(600_000);
  for (const [label, cpu, net, vp] of [["desktop", 1, null, { width: 1440, height: 900 }], ["phone", 4, { latency: 150, down: 1.6e6 / 8 * 2.5 }, { width: 390, height: 844 }]] as const) {
    const all: Record<string, Record<string, number>[]> = { before: [], after: [] };
    for (let i = 0; i < 30; i++) { const side = i % 2 ? "after" : "before"; const rows = all[side]!;
      const ctx = await browser.newContext({ viewport: vp, baseURL: side === "after" ? "http://127.0.0.1:5173" : "http://127.0.0.1:5190" }); const page = await ctx.newPage(); await prepare(page);
      await page.addInitScript(() => { const w = window as any; w.__lt = 0; w.__lcp = 0; w.__head = 0; const look = () => { if (!w.__head && /Understand any app/.test(document.querySelector("main h1, main h2, h1")?.textContent ?? "")) requestAnimationFrame(() => { w.__head ||= performance.now(); }); }; new MutationObserver(look).observe(document, { childList: true, subtree: true, characterData: true }); new PerformanceObserver((l) => { for (const e of l.getEntries()) w.__lt += e.duration - 50; }).observe({ type: "longtask", buffered: true }); new PerformanceObserver((l) => { for (const e of l.getEntries()) w.__lcp = e.startTime; }).observe({ type: "largest-contentful-paint", buffered: true }); });
      const cdp = await ctx.newCDPSession(page); await cdp.send("Emulation.setCPUThrottlingRate", { rate: cpu }); await cdp.send("Network.enable");
      if (net) await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: net.latency, downloadThroughput: net.down, uploadThroughput: net.down });
      await page.goto("/#/"); await page.getByRole("heading", { name: /Understand any app/ }).waitFor();
      await page.waitForFunction(() => (window as any).__head > 0); const ready = await page.evaluate(() => (window as any).__head); const jsAtReady = await page.evaluate(() => performance.getEntriesByType("resource").filter((r) => /\.js/.test(r.name)).reduce((a, r: any) => a + r.decodedBodySize, 0) / 1024); await page.waitForTimeout(1500);
      const m = await page.evaluate(() => ({ fcp: performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? 0, lcp: (window as any).__lcp, tbt: (window as any).__lt, js: performance.getEntriesByType("resource").filter((r) => /\.js/.test(r.name)).reduce((a, r: any) => a + r.decodedBodySize, 0) / 1024, n: performance.getEntriesByType("resource").length }));
      rows.push({ ready, jsAtReady, ...m }); await ctx.close();
    }
    for (const [side, rows] of Object.entries(all)) { const med = (k: string) => Math.round(rows.map((r) => r[k]!).sort((a, b) => a - b)[Math.floor(rows.length / 2)]!);
    const all2 = rows.map((r) => Math.round(r.ready!)).sort((a, b) => a - b); say(`range ${label} ${side} ready ${all2.join(" ")} lcp ${rows.map((r) => Math.round(r.lcp!)).sort((a, b) => a - b).join(" ")}`); say(`speed ${label} ${side} jsAtReadyKB ${med("jsAtReady")} ready ${med("ready")} fcp ${med("fcp")} lcp ${med("lcp")} tbt ${med("tbt")} jsKB ${med("js")} requests ${med("n")}`); }
  }
});
