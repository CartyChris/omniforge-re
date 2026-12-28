import { expect, test } from "@playwright/test";
import { layoutProblems, SIZES } from "./layout";
import { animationsDone, prepare } from "./helpers";

/** Every page and every tab on it, at six window sizes: nothing may reach past the window, run out of its box, or be cut off without a sign. */
const PAGES = ["", "analyze", "chat", "agents", "repo-rip", "investigations", "investigations/compare", "applications", "features", "remake", "studio", "workspace", "linux", "computer", "launch", "tools", "runtimes", "models", "hardware", "binary", "integrations", "deployments", "history", "frankenstein", "settings", "connect"];

test.describe.configure({ mode: "parallel" }); // independent pages: shards may split them
for (const p of PAGES) {
  test(`layout: /${p || "dashboard"} fits at every size, on each of its tabs`, async ({ page }) => {
    await prepare(page); const bad = new Map<string, Set<string>>();
    const look = async (where: string) => { await animationsDone(page); for (const [size, v] of Object.entries(SIZES)) { await page.setViewportSize(v); await page.waitForTimeout(80); for (const x of await layoutProblems(page)) { bad.set(x, (bad.get(x) ?? new Set()).add(`${where}, ${size}`)); } } await page.setViewportSize(SIZES.phone); };
    await page.setViewportSize(SIZES.phone); await page.goto(`/#/${p}`); await expect(page.locator("main")).toBeVisible(); await page.waitForLoadState("networkidle"); await look("first view");
    // each tab, segmented choice and folded section
    const picks = page.locator("main").locator('[role=tab],[role=radio],summary,[aria-pressed][data-segment]'); const n = Math.min(await picks.count(), 24);
    for (let i = 0; i < n; i++) { const t = picks.nth(i); if (!(await t.isVisible().catch(() => false)) || !(await t.isEnabled())) continue; const label = (await t.innerText()).trim().split("\n")[0]!.slice(0, 30); await t.click({ timeout: 3_000 }).catch(() => {}); await page.waitForTimeout(150); await look(`"${label}"`); }
    expect([...bad].map(([k, v]) => `${k}  [${[...v].slice(0, 4).join("; ")}${v.size > 4 ? `; ${v.size - 4} more` : ""}]`)).toEqual([]);
  });
}
