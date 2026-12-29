import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, type Page } from "@playwright/test";
import { drawPalette, hullSamples } from "../src/lib/backgrounds";
import { parseColor, relLuminance } from "../src/lib/themes";

/** Skip onboarding + the one-time authorised-use dialog, and collect console/page errors for assertion. */
export const LATEST_RELEASE_API = "https://api.github.com/repos/CartyChris/omniforge-re/releases/latest";

/** The settings are written again on every load, a reload included. `seedOnce` leaves a reload alone, for a test about what a reload keeps: it goes by the kind of load, because writing whenever nothing is found would hide that the storage was lost. */
export async function prepare(page: Page, extra: Record<string, unknown> = {}, seedOnce = false) {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  // The report preview is sandbox="" (no scripts). Some Chromium builds log a console error when Playwright's own injected script is refused there —
  // that is the sandbox doing its job (analyze.spec asserts the attribute), not an app error. Location is "about:srcdoc:0" with no source file.
  page.on("console", (m) => { if (m.type() === "error" && !/^Blocked script execution in 'about:srcdoc'/.test(m.text())) { const l = m.location(); errors.push(`console: ${m.text().slice(0, 250)}${l?.url ? ` @ ${l.url}:${l.lineNumber}` : ""}`); } });
  // The desktop update notice asks GitHub for the latest release. Tests never depend on GitHub's live answer (an unauthenticated
  // runner is rate-limited, and the browser logs the 403 as a console error): answer "you are current". A test that exercises the
  // check registers its own answer after this one, and later routes win.
  await page.route(LATEST_RELEASE_API, (r) => r.fulfill({ json: { tag_name: "v0.0.0", html_url: "https://github.com/CartyChris/omniforge-re/releases/latest" } }));
  await page.addInitScript(({ extra: s, seedOnce: once }) => { try { if (once && (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)?.type === "reload") return; localStorage.setItem("omniforge.settings", JSON.stringify({ onboarded: true, ...s })); localStorage.setItem("omniforge.ack", "1"); } catch { /* sandboxed iframes have no storage */ } }, { extra, seedOnce });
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
    if (route.request().url() === LATEST_RELEASE_API) return route.fallback(); // answered by prepare() / the test, never the live API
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

/**
 * Pixels beside the content column (only the background shows there) whose luminance lies outside what a scene may draw: mixtures of
 * the theme's bg and its draw palette, seen through the scrim at the layer's reveal. The theme colours are read from the page, as the
 * background layer reads them. A scene drawing an unset colour (black), white, or any colour outside the palette fails this, which a
 * frame counter cannot see. `drawn` counts sampled pixels that differ from bg at all, so a capture that shows no scene (nothing drawn
 * there, or a canvas the screenshot cannot see) is not mistaken for a pass.
 */
export async function bgStrayPixels(page: Page) {
  const vars = await page.evaluate(() => { const cs = getComputedStyle(document.documentElement); return Object.fromEntries(["bg", "accent", "teal", "info"].map((k) => [k, cs.getPropertyValue(`--${k}`).trim()])); });
  const reveal = Number(await bgLayer(page).getAttribute("data-reveal"));
  const bg = parseColor(vars.bg!)!;
  const ls = hullSamples([bg, ...drawPalette(vars).map((c) => parseColor(c)!)]).map((p) => relLuminance([0, 1, 2].map((i) => bg[i]! + (p[i]! - bg[i]!) * reveal) as [number, number, number]));
  const lo = Math.min(...ls) - 0.02, hi = Math.max(...ls) + 0.02;
  const vp = page.viewportSize()!; const clip = { x: vp.width - 230, y: 80, width: 200, height: vp.height - 120 };
  const png = (await page.screenshot({ clip })).toString("base64");
  return page.evaluate(async ({ png, lo, hi, bg }) => {
    const img = new Image(); img.src = `data:image/png;base64,${png}`; await img.decode();
    const c = document.createElement("canvas"); c.width = img.width; c.height = img.height; const g = c.getContext("2d")!; g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data; const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    let n = 0, bad = 0, drawn = 0, worst = "";
    for (let i = 0; i < d.length; i += 4 * 7) {
      n++; if (Math.max(Math.abs(d[i]! - bg[0]!), Math.abs(d[i + 1]! - bg[1]!), Math.abs(d[i + 2]! - bg[2]!)) >= 2) drawn++;
      const l = 0.2126 * f(d[i]!) + 0.7152 * f(d[i + 1]!) + 0.0722 * f(d[i + 2]!); if (l < lo || l > hi) { bad++; worst ||= `rgb(${d[i]},${d[i + 1]},${d[i + 2]}) l=${l.toFixed(3)} not in [${lo.toFixed(3)}, ${hi.toFixed(3)}]`; }
    }
    return { n, bad, drawn, worst };
  }, { png, lo, hi, bg });
}

/* ---- launch engines: the CDN's addresses answered with the publisher's own files (npm registry, GitHub), fetched once per machine ---- */
const KEEP = path.join(os.tmpdir(), "omniforge-e2e-engines"); fs.mkdirSync(KEEP, { recursive: true });
const curl = (url: string, to: string) => { const tmp = `${to}.${crypto.randomUUID()}`; execFileSync("curl", ["-fsSL", "--retry", "3", "-o", tmp, url]); fs.renameSync(tmp, to); };
/** The same file from its publisher: the npm registry's own package, or the GitHub repository at that tag. The page still checks its SHA-256. */
function published(url: string): Buffer {
  const at = path.join(KEEP, crypto.createHash("sha256").update(url).digest("hex")); if (fs.existsSync(at)) return fs.readFileSync(at);
  const npm = /\/npm\/((?:@[^/]+\/)?[^/@]+)@([^/]+)\/(.+)$/.exec(url); const gh = /\/gh\/([^/]+\/[^/@]+)@([^/]+)\/(.+)$/.exec(url);
  if (npm) {
    const [, name, version, file] = npm as unknown as [string, string, string, string]; const tgz = path.join(KEEP, `${name.replace("/", "+")}-${version}.tgz`);
    if (!fs.existsSync(tgz)) curl(`https://registry.npmjs.org/${name}/-/${name.split("/").pop()}-${version}.tgz`, tgz);
    const tmp = `${at}.${crypto.randomUUID()}`; fs.writeFileSync(tmp, execFileSync("tar", ["-xzOf", tgz, `package/${file}`], { maxBuffer: 1 << 28 })); fs.renameSync(tmp, at);
  } else if (gh) curl(`https://raw.githubusercontent.com/${gh[1]}/${gh[2]}/${gh[3]}`, at); else throw new Error(`no publisher known for ${url}`);
  return fs.readFileSync(at);
}
export async function engines(page: Page, change?: (url: string, body: Buffer) => Buffer) {
  await page.route("https://cdn.jsdelivr.net/**", async (route) => { const url = route.request().url(); const body = published(url); await route.fulfill({ status: 200, headers: { "access-control-allow-origin": "*", "content-type": "application/octet-stream" }, body: change ? change(url, body) : body }); });
}
/** A 16 KB NES cartridge that paints the screen red and counts in its battery memory. */
export function nesRom() {
  const prg = Buffer.alloc(16384, 0xea); Buffer.from("78d8a2ff9aa9008d00208d01202c022010fb2c022010fba93f8d0620a9008d0620a9168d0720a93f8d0620a9008d0620a9088d0120a9008d05208d0520ee00604c3dc0", "hex").copy(prg);
  const loop = prg.indexOf(Buffer.from("ee0060", "hex")); prg.writeUInt16LE(0xc000 + loop, loop + 4); for (const v of [0x3ffa, 0x3ffc, 0x3ffe]) prg.writeUInt16LE(0xc000, v);
  return Buffer.concat([Buffer.from("4e45531a010102000000000000000000", "hex"), prg, Buffer.alloc(8192)]);
}
