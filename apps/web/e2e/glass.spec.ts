import { expect, test, type Locator, type Page } from "@playwright/test";
import { GLASS_PRESETS, glassVars, panelTexts } from "../src/lib/glass";
import { contrastRatio, parseColor, themeVars } from "../src/lib/themes";
import { CSP_ORIGIN, bgRendererOf, noErrors, prepare, watchCsp } from "./helpers";

/**
 * Glass panels (lib/glass.ts, index.css "Glass"). The readability guarantee is checked on rendered pixels: with a 3D background
 * at full intensity behind the app, each style is chosen in Settings, the text inside a panel is hidden (its own background, blur,
 * sheen and grain stay), the panel is screenshotted, and every sampled pixel is measured against the text colours that sit on it.
 */
const TEXT_VARS = ["fg", "muted", "faint", "accent", "ok", "warn", "bad", "info", "teal", "surface"];
const rootVars = (page: Page) => page.evaluate((names) => { const cs = getComputedStyle(document.documentElement); return Object.fromEntries(names.map((n) => [n, cs.getPropertyValue(`--${n}`).trim()])); }, TEXT_VARS);

/** The panel's own rendered colours: its children hidden, a screenshot of its inside (clear of the rim and the rounded corners), decoded in the page. */
async function panelPixels(page: Page, panel: Locator, inset = 16): Promise<[number, number, number][]> {
  // the part of the panel actually on screen: inside the viewport and, for a panel in a scrolled container, inside that container
  const view = await panel.evaluate((el) => { const vp = { l: 0, t: 0, r: innerWidth, b: innerHeight }; for (let p = el.parentElement; p; p = p.parentElement) { const o = getComputedStyle(p).overflowY; if (o === "auto" || o === "scroll" || o === "hidden") { const r = p.getBoundingClientRect(); vp.l = Math.max(vp.l, r.left); vp.t = Math.max(vp.t, r.top); vp.r = Math.min(vp.r, r.right); vp.b = Math.min(vp.b, r.bottom); } } const r = el.getBoundingClientRect(); return { l: Math.max(vp.l, r.left), t: Math.max(vp.t, r.top), r: Math.min(vp.r, r.right), b: Math.min(vp.b, r.bottom) }; });
  const clip = { x: view.l + inset, y: view.t + inset, width: view.r - view.l - 2 * inset, height: view.b - view.t - 2 * inset };
  expect(clip.width * clip.height, "panel is on screen").toBeGreaterThan(2000);
  await panel.evaluate((el) => { el.setAttribute("data-measure", ""); const s = document.createElement("style"); s.id = "measure-style"; s.textContent = "[data-measure] * { visibility: hidden !important; }"; document.head.append(s); });
  await page.waitForTimeout(150);
  const png = (await page.screenshot({ clip })).toString("base64");
  await panel.evaluate((el) => { el.removeAttribute("data-measure"); document.getElementById("measure-style")?.remove(); });
  return page.evaluate(async (png) => {
    const img = new Image(); img.src = `data:image/png;base64,${png}`; await img.decode();
    const c = document.createElement("canvas"); c.width = img.width; c.height = img.height; const g = c.getContext("2d")!; g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data; const out: [number, number, number][] = [];
    for (let i = 0; i < d.length; i += 4 * 5) out.push([d[i]!, d[i + 1]!, d[i + 2]!]);
    return out;
  }, png);
}
const hex = ([r, g, b]: [number, number, number]) => `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;

/** Worst contrast of each text colour over the panel's pixels, failures against its CONTRAST minimum, and how much the panel varies. */
function measure(vars: Record<string, string>, px: [number, number, number][]) {
  const texts = panelTexts(vars); const fails: string[] = []; const worst: Record<string, number> = {};
  const uniq = [...new Set(px.map(hex))];
  for (const t of texts) {
    let w = Infinity, at = "";
    for (const p of uniq) { const r = contrastRatio(t.color, p); if (r < w) { w = r; at = p; } }
    worst[t.name] = Math.round(w * 100) / 100;
    if (w < t.min) fails.push(`${t.name} ${t.color} on ${at} = ${w.toFixed(2)} < ${t.min}`);
  }
  const s = parseColor(vars.surface!)!;
  const spread = px.reduce((m, p) => Math.max(m, Math.abs(p[0] - s[0]), Math.abs(p[1] - s[1]), Math.abs(p[2] - s[2])), 0);
  return { fails, worst, distinct: uniq.length, spread };
}

// full strength: the most see-through each style gets. On Midnight Galaxy, Liquid's own opacity is below what the theme's text needs,
// so the floor is what is drawn there (the clamp at work, in the browser).
for (const [themeId, bg, label] of [["deep-space", "galaxy", "Deep Space"], ["cloud-nine", "clouds", "Cloud Nine"], ["midnight-galaxy", "aurora", "Midnight Galaxy"]] as const) {
  test(`every glass style over the ${bg} background keeps panel text at its contrast minimum, measured on rendered pixels (${label})`, async ({ page }, info) => {
    test.setTimeout(240_000);
    const errors = await prepare(page, { themeId, background: bg, bgIntensity: 100, bgMotion: false, sidebarExpanded: true, glassStrength: 100 }); const csp = await watchCsp(page);
    await page.emulateMedia({ reducedMotion: "reduce" }); // a still background frame, so the screenshots of one style compare
    await page.goto(`${CSP_ORIGIN}/#/settings`);
    const r = await bgRendererOf(page); info.annotations.push({ type: "renderer", description: r });
    const card = page.locator("main .glass").filter({ has: page.getByTestId("glass-settings") });
    const panels: [string, Locator][] = [["card", card], ["rail", page.locator("aside.glass")], ["top bar", page.locator("header.glass")]];
    const fails: string[] = []; const report: string[] = []; const clamped: string[] = [];
    for (const p of GLASS_PRESETS) {
      await page.getByRole("radio", { name: `${p.label} glass` }).click();
      await expect(page.getByRole("radio", { name: `${p.label} glass` })).toHaveAttribute("aria-checked", "true");
      if (p.id === "off") await expect(page.locator("html")).not.toHaveAttribute("data-glass"); else await expect(page.locator("html")).toHaveAttribute("data-glass", p.id);
      await card.scrollIntoViewIfNeeded(); await page.getByTestId("glass-settings").scrollIntoViewIfNeeded();
      await page.waitForTimeout(400);
      const vars = await rootVars(page);
      // what the app applied is what the model proved
      const want = glassVars(themeVars(themeId, null).vars, themeVars(themeId, null).mode, p.id, 100);
      if (p.id !== "off") {
        if (want.target < want.floor - 0.001) { clamped.push(p.id); await expect(page.getByTestId("glass-raised")).toContainText(`at least ${Math.round(want.floor * 100)}%`); }
        else await expect(page.getByTestId("glass-raised")).toHaveCount(0);
        expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--glass-alpha").trim())).toBe(want.vars["glass-alpha"]);
        expect(await card.evaluate((el) => getComputedStyle(el).backdropFilter)).toContain("blur(");
      } else expect(await card.evaluate((el) => getComputedStyle(el).backdropFilter)).toBe("none");
      await page.screenshot({ path: info.outputPath(`${themeId}-${p.id}.png`) });
      // the text really is drawn in these colours
      expect(await page.getByTestId("glass-settings").locator("p.text-muted").first().evaluate((el) => getComputedStyle(el).color)).toBe(`rgb(${parseColor(vars.muted!)!.join(", ")})`);
      for (const [name, panel] of panels) {
        const m = measure(vars, await panelPixels(page, panel));
        fails.push(...m.fails.map((f) => `${p.id} ${name}: ${f}`));
        report.push(`${p.id.padEnd(8)} ${name.padEnd(8)} distinct ${String(m.distinct).padStart(5)} spread ${String(m.spread).padStart(3)}  ${Object.entries(m.worst).map(([k, v]) => `${k} ${v}`).join(" ")}`);
        // it is glass: the background shows through (the panel is not one flat colour); Off is the solid surface (the rail and top bar were already 60%)
        if (p.id !== "off" && name !== "top bar") expect(m.distinct, `${p.id} ${name} shows the background through`).toBeGreaterThan(8); // the top bar's strip can sit over one flat patch of sky
        if (p.id === "off" && name === "card") expect(m.spread, "Off: the card is the solid surface").toBeLessThanOrEqual(2);
      }
    }
    await info.attach("contrast", { body: report.join("\n"), contentType: "text/plain" });
    console.log(`${label}:\n${report.join("\n")}`);
    if (themeId === "midnight-galaxy") expect(clamped, "Liquid is held at the floor here").toContain("liquid");
    expect(fails).toEqual([]);
    expect(await csp()).toEqual([]);
    noErrors(errors);
  });
}

test("the glass style and strength persist across a reload and in a new tab", async ({ page }) => {
  const errors = await prepare(page);
  await page.goto("/#/settings");
  await expect(page.locator("html")).not.toHaveAttribute("data-glass"); // Off is the default
  await page.getByRole("radio", { name: "Frosted glass" }).click();
  const slider = page.getByRole("slider", { name: "Glass strength" });
  await slider.focus(); await page.keyboard.press("Home"); for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowRight");
  await expect(slider).toHaveValue("20");
  const tv = themeVars("dark", null); const want = glassVars(tv.vars, tv.mode, "frosted", 20).vars;
  const applied = () => page.evaluate(() => ({ glass: document.documentElement.getAttribute("data-glass"), alpha: getComputedStyle(document.documentElement).getPropertyValue("--glass-alpha").trim(), blur: getComputedStyle(document.documentElement).getPropertyValue("--glass-blur").trim() }));
  expect(await applied()).toEqual({ glass: "frosted", alpha: want["glass-alpha"], blur: want["glass-blur"] });

  // reload: a new tab in the same profile (the test's settings seeding is on `page` only, so it would undo the choice there), then a real reload
  const tab = await page.context().newPage();
  const appliedIn = (p: Page) => p.evaluate(() => ({ glass: document.documentElement.getAttribute("data-glass"), alpha: getComputedStyle(document.documentElement).getPropertyValue("--glass-alpha").trim(), blur: getComputedStyle(document.documentElement).getPropertyValue("--glass-blur").trim() }));
  for (const step of ["open", "reload"]) {
    if (step === "open") await tab.goto("/#/settings"); else await tab.reload();
    await expect(tab.getByRole("radio", { name: "Frosted glass" }), step).toHaveAttribute("aria-checked", "true");
    await expect(tab.getByRole("slider", { name: "Glass strength" }), step).toHaveValue("20");
    expect(await appliedIn(tab), step).toEqual({ glass: "frosted", alpha: want["glass-alpha"], blur: want["glass-blur"] });
  }
  await tab.goto("/#/chat"); await tab.locator("main h1").first().waitFor(); // another route
  expect(await tab.evaluate(() => document.documentElement.getAttribute("data-glass"))).toBe("frosted");
  await tab.close();

  // switching theme re-derives the glass for it (its floor is worked out from the theme's colours)
  await page.getByRole("radio", { name: "OmniForge Light theme" }).click();
  const lt = themeVars("light", null);
  await expect.poll(async () => (await applied()).alpha).toBe(glassVars(lt.vars, lt.mode, "frosted", 20).vars["glass-alpha"]);
  await page.getByRole("radio", { name: "Off glass" }).click();
  await expect(page.locator("html")).not.toHaveAttribute("data-glass");
  noErrors(errors);
});

test("reduced transparency and more contrast draw solid panels (with an honest note); reduced motion stops the sheen", async ({ page }) => {
  const errors = await prepare(page, { glass: "liquid", glassStrength: 100, background: "gradient", bgIntensity: 100 });
  await page.goto("/#/settings");
  const card = page.locator("main .glass").filter({ has: page.getByTestId("glass-settings") });
  const style = (l: Locator) => l.evaluate((el) => { const cs = getComputedStyle(el); return { bg: cs.backgroundColor, filter: cs.backdropFilter, image: cs.backgroundImage }; });
  const surface = `rgb(${parseColor(themeVars("dark", null).vars.surface!)!.join(", ")})`;
  const glassy = async () => {
    const c = await style(card);
    expect(c.filter).toContain("blur("); expect(c.bg).toMatch(/^rgba\(.+, 0\.\d+\)$/); expect(c.image).toContain("linear-gradient");
    expect((await style(page.locator("header.glass"))).filter).toContain("blur(");
    await expect(page.getByTestId("glass-system-note")).toHaveCount(0);
  };
  const solid = async (note: RegExp) => {
    const c = await style(card);
    expect(c).toEqual({ bg: surface, filter: "none", image: "none" });
    expect(await style(page.locator("header.glass"))).toEqual({ bg: surface, filter: "none", image: "none" });
    expect(await style(page.locator("aside.glass"))).toEqual({ bg: surface, filter: "none", image: "none" });
    await expect(page.getByTestId("glass-system-note")).toContainText(note);
    // a dialog too
    await page.keyboard.press("Control+k");
    const palette = page.locator(".glass-float").filter({ has: page.getByPlaceholder(/Type a URL/) });
    expect((await style(palette)).filter).toBe("none"); expect((await style(palette)).bg).toMatch(/^rgb\(/);
    await page.keyboard.press("Escape");
  };
  await glassy();

  // prefers-reduced-transparency (Playwright has no option for it: Chromium's DevTools protocol emulates the media feature)
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-transparency", value: "reduce" }] });
  expect(await page.evaluate(() => matchMedia("(prefers-reduced-transparency: reduce)").matches)).toBe(true);
  await solid(/reduced transparency/);
  await cdp.send("Emulation.setEmulatedMedia", { features: [] });
  await glassy();

  // prefers-contrast: more
  await page.emulateMedia({ contrast: "more" });
  await solid(/more contrast/);
  await page.emulateMedia({ contrast: "no-preference" });
  await glassy();

  // the sheen sweeps across an interactive panel on hover, but not under reduced motion
  const preview = page.getByTestId("glass-preview");
  await preview.scrollIntoViewIfNeeded();
  const pos = () => preview.evaluate((el) => getComputedStyle(el).backgroundPosition);
  await expect.poll(pos).not.toContain("100%"); // at rest (once any transition from the solid state has settled)
  await preview.hover(); await expect.poll(pos).toContain("100% 100%");
  await page.mouse.move(0, 0);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await preview.hover(); await page.waitForTimeout(300);
  expect(await pos()).not.toContain("100%");
  expect(await preview.evaluate((el) => getComputedStyle(el).transitionProperty)).not.toContain("background-position");
  noErrors(errors);
});
