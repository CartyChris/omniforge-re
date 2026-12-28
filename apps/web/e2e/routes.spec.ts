import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { mockModelSettings, mockProvider, noErrors, prepare, underProductionCsp } from "./helpers";

const ROUTES = ["launch", "", "analyze", "chat", "agents", "repo-rip", "investigations", "applications", "features", "studio", "workspace", "linux", "computer", "tools", "models", "integrations", "deployments", "settings"];

for (const r of ROUTES) {
  test(`/${r || "dashboard"}: renders under the production CSP, no console errors, no horizontal scroll, no serious a11y violations`, async ({ page }) => {
    const errors = await prepare(page);
    await underProductionCsp(page);
    await page.goto(`/#/${r}`);
    await page.waitForLoadState("networkidle");
    await expect(page.locator("main")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), "horizontal overflow").toBe(true);
    await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {})))); // measure the settled page, not mid-fade
    const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze(); // includes color-contrast (every theme is also checked in themes.spec)
    const bad = axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
    expect(bad.map((v) => `${v.id}: ${v.nodes.slice(0, 2).map((n) => n.target.join(" ")).join(" | ")}`), "a11y").toEqual([]);
    noErrors(errors);
  });
}

test("keyboard: command palette opens with Ctrl/Cmd+K and navigates", async ({ page }) => {
  await prepare(page);
  await page.goto("/#/");
  await expect(page.getByRole("heading", { name: /Understand any app/ })).toBeVisible(); // the shell's key listener is attached once the app has rendered
  const input = page.getByPlaceholder(/Type a URL, a GitHub repo/);
  await expect(async () => { if (!(await input.isVisible())) await page.keyboard.press("Control+k"); await expect(input).toBeVisible({ timeout: 2_000 }); }).toPass({ timeout: 15_000 });
  await input.fill("settings");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/#\/settings/);
});

test("first run: onboarding appears once and the choice is remembered", async ({ page }) => {
  await page.goto("/#/");
  await expect(page.getByRole("heading", { name: "Welcome to OmniForge RE" })).toBeVisible();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Welcome to OmniForge RE" })).toHaveCount(0);
});

test("audit trail: privacy-mode change is recorded, persists across reload, and can be cleared", async ({ page }) => {
  await prepare(page);
  await page.goto("/#/settings");
  await page.getByRole("tab", { name: "Privacy & security" }).click();
  await page.getByRole("switch", { name: /Local-only mode/ }).click();
  await page.getByRole("tab", { name: "Diagnostics" }).click();
  const trail = page.getByTestId("audit-trail");
  await expect(trail).toContainText(/local-only mode (enabled|disabled)/);
  await page.reload();
  await page.getByRole("tab", { name: "Diagnostics" }).click();
  await expect(page.getByTestId("audit-trail")).toContainText(/local-only mode (enabled|disabled)/);
  await page.getByRole("button", { name: "Clear" }).first().click();
  await expect(page.getByTestId("audit-trail")).toContainText("Nothing recorded yet");
});

test("integrations: the MCP card shows copyable, consistent setup commands for Claude Code and JSON clients", async ({ page }) => {
  const errors = await prepare(page);
  await page.goto("/#/integrations");
  const cmd = await page.getByTestId("mcp-claude").innerText();
  expect(cmd).toBe('claude mcp add omniforge -- "/Applications/OmniForge RE.app/Contents/MacOS/omniforge-bridge" mcp');
  const cfg = JSON.parse(await page.getByTestId("mcp-json").innerText());
  expect(cfg).toEqual({ mcpServers: { omniforge: { command: "/Applications/OmniForge RE.app/Contents/MacOS/omniforge-bridge", args: ["mcp"] } } });
  noErrors(errors);
});

test("agent teams: content sits inside the page gutter (not flush top-left) and the heading is centred on phones", async ({ page }, info) => {
  await prepare(page);
  await page.goto("/#/agents");
  const h = page.getByRole("heading", { level: 1, name: "Agent Teams" });
  await expect(h).toBeVisible();
  await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {})))); // the page slides in: measure where it settles
  const main = (await page.locator("main").boundingBox())!; const hb = (await h.boundingBox())!;
  expect(hb.y - main.y, "top gutter").toBeGreaterThanOrEqual(16);
  const mobile = info.project.name === "mobile";
  if (mobile) {
    expect(await h.evaluate((el) => getComputedStyle(el).textAlign)).toBe("center");
    expect(Math.abs((hb.x + hb.width / 2) - (main.x + main.width / 2)), "heading centred").toBeLessThan(4);
  } else {
    expect(hb.x - main.x, "left gutter").toBeGreaterThanOrEqual(16);
  }
});

test("dashboard: on phones every section is one tap away; on desktop the sidebar does that job", async ({ page }, info) => {
  await prepare(page);
  await page.goto("/#/");
  const grid = page.getByTestId("dashboard-nav");
  if (info.project.name !== "mobile") { await expect(grid).toBeHidden(); return; }
  await expect(grid).toBeVisible();
  const { NAV } = await import("../src/nav");
  const want = NAV.filter((n) => n.id !== "dashboard");
  await expect(grid.getByRole("link")).toHaveCount(want.length);
  for (const n of want) await expect(grid.getByRole("link", { name: n.short ?? n.label, exact: true })).toHaveAttribute("href", `#${n.to}`);
  await grid.getByRole("link", { name: "Models", exact: true }).click();
  await expect(page).toHaveURL(/#\/models$/);
  await expect(page.getByTestId("gguf-card")).toBeVisible();
});

test("chat: a toast never covers the Send button (it used to swallow the click and stay while hovered)", async ({ page }) => {
  await prepare(page, mockModelSettings);
  await page.addInitScript((p) => { try { localStorage.setItem("omniforge.providers", JSON.stringify(p)); } catch { /* sandboxed frame */ } }, mockProvider);
  await page.goto("/#/chat");
  await page.getByLabel("Message", { exact: true }).fill("a reusable prompt");
  await page.getByRole("button", { name: "Save as prompt" }).click();
  const toast = page.locator("[data-sonner-toast]").filter({ hasText: "Saved: type /" });
  await expect(toast).toBeVisible();
  await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {}))));
  const t = (await toast.boundingBox())!; const s = (await page.getByRole("button", { name: "Send", exact: true }).boundingBox())!;
  const overlap = t.x < s.x + s.width && s.x < t.x + t.width && t.y < s.y + s.height && s.y < t.y + t.height;
  expect(overlap, `toast ${JSON.stringify(t)} over Send ${JSON.stringify(s)}`).toBe(false);
  await page.getByRole("button", { name: "Send", exact: true }).click({ timeout: 5_000 }); // and the click lands
  await expect(page.locator('[data-testid="chat-message"][data-role="user"]')).toHaveCount(1);
});

