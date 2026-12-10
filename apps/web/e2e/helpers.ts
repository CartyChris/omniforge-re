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
    // Every response is re-served (a fulfilled document has no address space, so Chromium's Local Network Access would refuse any
    // loopback call that is not fulfilled the same way). route.fetch() drops the browser's Origin header unless it is passed on —
    // and the desktop bridge binds terminal tickets to the requesting origin, so it must arrive exactly as the browser sent it.
    try {
      const origin = (await route.request().allHeaders())["origin"];
      const res = await route.fetch(origin && origin !== "null" ? { headers: { ...route.request().headers(), origin } } : undefined); // not the sandboxed runner's opaque origin
      const csp = new URL(route.request().url()).pathname === PREVIEW_PATH ? PREVIEW_CSP : CSP; // the sandboxed preview runner has its own policy
      await route.fulfill({ response: res, headers: { ...res.headers(), "content-security-policy": csp } });
    } catch (e) {
      // A request still in flight when the test ends (a background poll, a late asset) is not a failure of the page under test.
      // Only that case is ignored: any other error still fails the test.
      if (page.isClosed() || /Test ended|Target page, context or browser has been closed/.test((e as Error).message)) return;
      throw e;
    }
  });
}

/** Wait for finite CSS/Web animations to finish (panes slide and fade in; a click mid-transform can miss inside a frame). */
export async function animationsDone(page: Page) {
  await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {}))));
}

/* ---- app backgrounds (backgrounds*.spec.ts); :5174 serves the production CSP as a real header ---- */
export const CSP_ORIGIN = "http://127.0.0.1:5174";
export const bgLayer = (page: Page) => page.getByTestId("app-background");
export const bgFrames = (page: Page) => page.evaluate(() => Number(document.querySelector("[data-testid=app-background] canvas")?.getAttribute("data-frames") ?? NaN));

/** Collect every CSP violation `page` reports, across navigations and reloads. */
async function collectCsp(page: Page) {
  const seen: string[] = [];
  await page.exposeFunction("__cspViolation", (v: string) => { seen.push(v); });
  await page.addInitScript(() => document.addEventListener("securitypolicyviolation", (e) =>
    void (window as unknown as { __cspViolation: (v: string) => void }).__cspViolation(`${e.violatedDirective} ${e.blockedURI} @ ${e.sourceFile}:${e.lineNumber}:${e.columnNumber}`)));
  return seen;
}

/**
 * Record CSP violations on `page`; the returned function lists those the app does not already cause with no background at all.
 * (zod probes for eval with `new Function("")` inside a try/catch the first time it parses; under the production CSP that probe is
 * refused, harmlessly, and reported. It happens on every page load, so it is measured on a plain page and subtracted.)
 */
export async function watchCsp(page: Page) {
  const seen = await collectCsp(page);
  const plain = await page.context().newPage();
  await plain.addInitScript(() => { localStorage.setItem("omniforge.settings", JSON.stringify({ onboarded: true })); localStorage.setItem("omniforge.ack", "1"); });
  const baseline = await collectCsp(plain);
  await plain.goto(`${CSP_ORIGIN}/#/settings`); await plain.locator("main h1").first().waitFor(); await plain.waitForTimeout(1500);
  await plain.close();
  return async () => seen.filter((v) => !baseline.includes(v));
}

/** Wait for the background to report its renderer; check the canvas agrees with it. */
export async function bgRendererOf(page: Page) {
  await expect(bgLayer(page)).toHaveAttribute("data-renderer", /^(webgpu|webgl|css)$/, { timeout: 30_000 });
  const r = (await bgLayer(page).getAttribute("data-renderer"))!;
  if (r === "css") await expect(bgLayer(page).locator("canvas")).toHaveCount(0);
  else await expect(bgLayer(page).locator("canvas")).toHaveAttribute("data-renderer", r);
  return r;
}

export async function chooseBackground(page: Page, label: string) {
  await page.goto(`${CSP_ORIGIN}/#/settings`);
  await page.getByRole("radio", { name: `${label} background` }).click();
  await expect(page.getByRole("radio", { name: `${label} background` })).toHaveAttribute("aria-checked", "true");
}
