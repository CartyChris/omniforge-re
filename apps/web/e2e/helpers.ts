import { expect, type Page } from "@playwright/test";

/** Skip onboarding + the one-time authorised-use dialog, and collect console/page errors for assertion. */
export async function prepare(page: Page, extra: Record<string, unknown> = {}) {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  // The report preview is sandbox="" (no scripts). Some Chromium builds log a console error when Playwright's own injected script is refused there —
  // that is the sandbox doing its job (analyze.spec asserts the attribute), not an app error. Location is "about:srcdoc:0" with no source file.
  page.on("console", (m) => { if (m.type() === "error" && !/^Blocked script execution in 'about:srcdoc'/.test(m.text())) { const l = m.location(); errors.push(`console: ${m.text().slice(0, 250)}${l?.url ? ` @ ${l.url}:${l.lineNumber}` : ""}`); } });
  await page.addInitScript((s) => { try { localStorage.setItem("omniforge.settings", JSON.stringify({ onboarded: true, ...s })); localStorage.setItem("omniforge.ack", "1"); } catch { /* sandboxed iframes have no storage */ } }, extra);
  return errors;
}
export const noErrors = (errors: string[]) => expect(errors, errors.join("\n")).toEqual([]);

/** The scripted mock model + providers/routing preseeded so every task kind uses it (the real Claude CLI may exist on a dev machine). */
export const mockModelSettings = { assignments: Object.fromEntries(["classify", "extract", "summarize", "architecture", "code", "review", "vision", "embed", "research", "test"].map((k) => [k, "mock::mock-scripted-coder"])) };
export const mockProvider = [{ id: "mock", label: "Scripted mock model", kind: "openai-compat", preset: "custom", baseUrl: "http://127.0.0.1:4599/v1", local: true, enabled: true }];

/** Serve every response with the production CSP so a test proves a feature works under the policy Vercel enforces (vite preview sends none). */
export async function underProductionCsp(page: Page) {
  const { CSP, PREVIEW_CSP, PREVIEW_PATH } = await import("../scripts/csp.mjs");
  await page.route("**/*", async (route) => {
    const res = await route.fetch();
    const csp = new URL(route.request().url()).pathname === PREVIEW_PATH ? PREVIEW_CSP : CSP; // the sandboxed preview runner has its own policy
    await route.fulfill({ response: res, headers: { ...res.headers(), "content-security-policy": csp } });
  });
}

/** Wait for finite CSS/Web animations to finish (panes slide and fade in; a click mid-transform can miss inside a frame). */
export async function animationsDone(page: Page) {
  await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {}))));
}
