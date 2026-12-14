import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { drawPalette, hullSamples } from "../src/lib/backgrounds";
import { parseColor, relLuminance, themeVars } from "../src/lib/themes";
import { CSP_ORIGIN, bgFrames as frames, bgLayer as layer, bgRendererOf as rendererOf, chooseBackground as chooseInSettings, noErrors, prepare, watchCsp } from "./helpers";

/**
 * App backgrounds, served by the preview server that sends the production CSP as a real header (:5174), so a 3D background is
 * proven to load and draw without eval or remote code. Headless Chromium usually has WebGL but no WebGPU adapter, so the renderer
 * may be webgpu, webgl or (no GPU at all) the CSS fallback; backgrounds-webgpu.spec.ts asks for SwiftShader's adapter to cover that path.
 */
/**
 * Pixels beside the content column (only the background shows there) whose luminance lies outside what the scene may draw: mixtures of
 * the theme's bg and its draw palette, seen through the scrim at the layer's reveal. A scene drawing an unset colour (black) or a colour
 * outside the palette fails this, which a frame counter cannot see.
 */
async function strayPixels(page: Page, themeId: string) {
  const vars = themeVars(themeId, null).vars; const reveal = Number(await layer(page).getAttribute("data-reveal"));
  const bg = parseColor(vars.bg!)!;
  const ls = hullSamples([bg, ...drawPalette(vars).map((c) => parseColor(c)!)]).map((p) => relLuminance([0, 1, 2].map((i) => bg[i]! + (p[i]! - bg[i]!) * reveal) as [number, number, number]));
  const lo = Math.min(...ls) - 0.02, hi = Math.max(...ls) + 0.02;
  const vp = page.viewportSize()!; const clip = { x: vp.width - 230, y: 80, width: 200, height: vp.height - 120 };
  const png = (await page.screenshot({ clip })).toString("base64");
  return page.evaluate(async ({ png, lo, hi }) => {
    const img = new Image(); img.src = `data:image/png;base64,${png}`; await img.decode();
    const c = document.createElement("canvas"); c.width = img.width; c.height = img.height; const g = c.getContext("2d")!; g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data; const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    let n = 0, bad = 0, worst = "";
    for (let i = 0; i < d.length; i += 4 * 7) { n++; const l = 0.2126 * f(d[i]!) + 0.7152 * f(d[i + 1]!) + 0.0722 * f(d[i + 2]!); if (l < lo || l > hi) { bad++; worst ||= `rgb(${d[i]},${d[i + 1]},${d[i + 2]}) l=${l.toFixed(3)} not in [${lo.toFixed(3)}, ${hi.toFixed(3)}]`; } }
    return { n, bad, worst };
  }, { png, lo, hi });
}

test("a 3D background chosen in Settings draws behind the app under the production CSP, labels its renderer and persists", async ({ page }) => {
  const errors = await prepare(page); const csp = await watchCsp(page);
  await chooseInSettings(page, "Aurora");
  const r = await rendererOf(page);
  test.info().annotations.push({ type: "renderer", description: r });
  await expect(layer(page)).toHaveAttribute("aria-hidden", "true");
  expect(await layer(page).evaluate((el) => { const cs = getComputedStyle(el); return [cs.position, cs.pointerEvents, cs.zIndex]; })).toEqual(["fixed", "none", "-1"]);
  await expect(page.getByTestId("bg-renderer-label")).toContainText(r === "webgpu" ? "WebGPU" : r === "webgl" ? "WebGL" : "CSS");
  await expect(page.getByTestId("background-preview")).toHaveAttribute("data-renderer", /^(webgpu|webgl|css)$/);
  if (r !== "css") { const f = await frames(page); await expect.poll(() => frames(page)).toBeGreaterThan(f); } // it animates

  // the content stays usable on top of it: a click lands on the app, not the background
  await page.getByRole("radio", { name: "Nord theme" }).click();
  await expect(page.getByRole("radio", { name: "Nord theme" })).toHaveAttribute("aria-checked", "true");

  // persisted: a new tab in the same profile (without the test's settings seeding) opens another route with it
  const tab = await page.context().newPage();
  await tab.goto(`${CSP_ORIGIN}/#/chat`);
  await expect(layer(tab)).toHaveAttribute("data-background", "aurora");
  await rendererOf(tab);
  await tab.close();
  expect(await csp()).toEqual([]);
  noErrors(errors);
});

test("under prefers-reduced-motion a 3D background draws one still frame and stops; motion off does the same", async ({ page }) => {
  const errors = await prepare(page, { background: "waves", bgIntensity: 100 }); const csp = await watchCsp(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(`${CSP_ORIGIN}/#/chat`);
  const r = await rendererOf(page);
  test.skip(r === "css", "no WebGL or WebGPU in this browser: the CSS fallback has no frames to count");
  await expect.poll(() => frames(page)).toBeGreaterThan(0); // the still frame was drawn
  const still = await frames(page); await page.waitForTimeout(1200);
  expect(await frames(page)).toBe(still);

  // control: the same page with motion allowed animates (so the counter above could have moved)
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await expect.poll(() => frames(page), { timeout: 10_000 }).toBeGreaterThan(still + 5);

  // the motion switch in Settings stops it too
  await page.goto(`${CSP_ORIGIN}/#/settings`);
  await page.getByRole("switch", { name: "Background motion" }).click();
  await expect(page.getByRole("switch", { name: "Background motion" })).toHaveAttribute("aria-checked", "false");
  await page.waitForTimeout(300);
  const off = await frames(page); await page.waitForTimeout(1200);
  expect(await frames(page)).toBe(off);
  expect(await csp()).toEqual([]);
  noErrors(errors);
});

test("None (the default) renders no background layer and no canvas; CSS backgrounds render no canvas either", async ({ page }) => {
  const errors = await prepare(page, { background: "particles" }); const csp = await watchCsp(page);
  await page.goto(`${CSP_ORIGIN}/#/settings`);
  await rendererOf(page);
  await page.getByRole("radio", { name: "None background" }).click();
  await expect(layer(page)).toHaveCount(0);
  await expect(page.locator("canvas")).toHaveCount(0); // the 3D engine let go of its canvas (and the preview drew none)
  await expect(page.getByTestId("bg-renderer-label")).toHaveCount(0);

  await page.getByRole("radio", { name: "Grid background" }).click();
  await expect(layer(page)).toHaveAttribute("data-renderer", "css");
  await expect(page.locator("canvas")).toHaveCount(0);

  // a fresh profile starts with no background at all
  const fresh = await page.context().newPage();
  await fresh.addInitScript(() => { localStorage.clear(); localStorage.setItem("omniforge.settings", JSON.stringify({ onboarded: true })); localStorage.setItem("omniforge.ack", "1"); });
  await fresh.goto(`${CSP_ORIGIN}/#/chat`); await fresh.locator("main h1").first().waitFor();
  await expect(fresh.getByTestId("app-background")).toHaveCount(0);
  await expect(fresh.locator("canvas")).toHaveCount(0);
  await fresh.close();
  expect(await csp()).toEqual([]);
  noErrors(errors);
});

test("each scene preset sets its theme and its moving 3D background together, and every scene draws and animates", async ({ page }) => {
  test.setTimeout(240_000);
  const errors = await prepare(page, { bgIntensity: 100 }); const csp = await watchCsp(page);
  await page.goto(`${CSP_ORIGIN}/#/settings`);
  const shots = process.env.SCENE_SHOTS;
  const stray: string[] = [];
  for (const [scene, theme, bg, id] of [["Space", "Deep Space", "Galaxy", "deep-space"], ["Clouds", "Cloud Nine", "Clouds", "cloud-nine"], ["Beach", "Coastline", "Beach", "coastline"], ["Mountains", "Alpine", "Mountains", "alpine"], ["Cyber", "Neon Grid", "Cyber", "neon-grid"]] as const) {
    await page.getByRole("radio", { name: `${scene} scene` }).click();
    await expect(page.getByRole("radio", { name: `${scene} scene` })).toHaveAttribute("aria-checked", "true");
    await expect(page.getByRole("radio", { name: `${theme} theme` })).toHaveAttribute("aria-checked", "true");
    await expect(page.getByRole("radio", { name: `${bg} background` })).toHaveAttribute("aria-checked", "true");
    await expect(layer(page)).toHaveAttribute("data-background", bg.toLowerCase());
    const r = await rendererOf(page);
    if (r !== "css") { const f = await frames(page); await expect.poll(() => frames(page)).toBeGreaterThan(f); }
    await page.waitForTimeout(800);
    if (r !== "css") { const px = await strayPixels(page, id); expect(px.n).toBeGreaterThan(1000); if (px.bad) stray.push(`${bg}: ${px.bad}/${px.n}, e.g. ${px.worst}`); }
    if (shots) await page.screenshot({ path: `${shots}/${bg.toLowerCase()}.png` });
  }
  expect(stray, "every scene draws only mixtures of bg and its palette").toEqual([]);
  // choosing another theme by hand leaves the scene unselected (the pair is no longer both on)
  await page.getByRole("radio", { name: "Nord theme" }).click();
  await expect(page.getByRole("radio", { name: "Cyber scene" })).toHaveAttribute("aria-checked", "false");
  expect(await csp()).toEqual([]);
  noErrors(errors);
});
