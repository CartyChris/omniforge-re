import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_GLASS_STRENGTH, FLOAT_BACKDROP, GLASS_PRESETS, GLASS_SAFETY, glassPreset, glassVars, inflowBackdrop, noiseDataUri, opacityFloor, panelTexts, targetAlpha } from "./glass";
import { drawPalette, hullSamples, safeReveal } from "./backgrounds";
import { ACCENTS, CONTRAST, THEMES, parseColor, themeVars } from "./themes";

// these are long loops: give the test runner a turn between them, or it reports a timeout of its own on a slow machine
afterEach(() => new Promise((r) => setTimeout(r)));

type Rgb = [number, number, number];
/* ---- an independent re-check: its own luminance, its own saturate matrix, a finer grid, and 8-bit rounding like a rendered pixel ---- */
const curve = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
const LIN = Array.from({ length: 256 }, (_, i) => curve(i)); // most colours checked are whole 8-bit values
const lin = (v: number) => LIN[v] ?? curve(v);
const Y = (c: Rgb) => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
const ratio = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
const q = (c: number[]) => c.map((x) => Math.round(Math.min(255, Math.max(0, x)))) as Rgb;
const unlin = (v: number) => 255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
/** saturate() per the Filter Effects spec matrix, on sRGB values and in linear light */
function sat(c: Rgb, s: number): Rgb[] {
  const M = [[0.213 + 0.787 * s, 0.715 - 0.715 * s, 0.072 - 0.072 * s], [0.213 - 0.213 * s, 0.715 + 0.285 * s, 0.072 - 0.072 * s], [0.213 - 0.213 * s, 0.715 - 0.715 * s, 0.072 + 0.928 * s]];
  const ap = (x: number[]) => M.map((row) => row[0]! * x[0]! + row[1]! * x[1]! + row[2]! * x[2]!);
  return [c, q(ap(c)), q(ap(c.map(lin)).map((v) => unlin(Math.min(1, Math.max(0, v)))))];
}
/** Everything behind an in-flow panel, on a finer grid than the solver's: bg, the scrimmed draw palette, surface, tint, then saturate(). */
function backdrop(v: Record<string, string>, tint: string, s: number, n = 10): Rgb[] {
  const bg = parseColor(v.bg!)!; const r = safeReveal(v);
  const seen = drawPalette(v).map((c) => parseColor(c)!).map((p) => q([0, 1, 2].map((i) => bg[i]! + (p[i]! - bg[i]!) * r)));
  return hullSamples([bg, ...seen, parseColor(v.surface!)!, parseColor(tint)!], n).map(q).flatMap((c) => sat(c, s));
}
/** Every text on the panel against every panel colour the backdrop gives at opacity a, under each combination of the white layers. */
function failures(v: Record<string, string>, g: ReturnType<typeof glassVars>, a: number, back: Rgb[], label: string): string[] {
  const t = parseColor(g.tint)!;
  const whites = [0, g.sheen + g.refract, g.noise, g.sheen + g.refract + g.noise].filter((w, i, all) => all.indexOf(w) === i);
  const texts = panelTexts(v).map((x) => ({ ...x, y: Y(parseColor(x.color)!) }));
  const out: string[] = [];
  for (const x of back) {
    const c = q([0, 1, 2].map((i) => t[i]! * a + x[i]! * (1 - a)));
    for (const w of whites) {
      const p = q(c.map((ch) => ch + (255 - ch) * w)); const yp = Y(p);
      for (const tx of texts) if (ratio(tx.y, yp) < tx.min) out.push(`${label} @${a}: ${tx.name} ${tx.color} on rgb(${p.join(",")}) = ${ratio(tx.y, yp).toFixed(2)} < ${tx.min}`);
    }
  }
  return out;
}

describe("glass", () => {
  it("offers Off (the default) and five styles", () => {
    expect(GLASS_PRESETS.map((p) => p.id)).toEqual(["off", "frosted", "liquid", "clear", "tinted", "smoked"]);
    expect(glassPreset(undefined).id).toBe("off"); expect(glassPreset("nonsense").id).toBe("off"); expect(glassPreset("liquid").label).toBe("Liquid");
    const { vars, mode } = themeVars("dark", null);
    const off = glassVars(vars, mode, undefined);
    expect(off.on).toBe(false); expect(off.alpha).toBe(1);
  });

  it("panels hold body text at its CONTRAST minimum over anything the background can draw: every theme × style at full strength (and lower)", () => {
    const fails: string[] = []; let checked = 0;
    for (const t of THEMES) {
      const { vars, mode } = themeVars(t.id, null);
      for (const p of GLASS_PRESETS.filter((x) => x.id !== "off")) {
        const g = glassVars(vars, mode, p.id, 100);
        expect(g.alpha).toBeGreaterThanOrEqual(g.floor); expect(g.alpha).toBeLessThanOrEqual(1);
        const back = backdrop(vars, g.tint, g.saturate);
        for (const s of [100, 50]) { const a = glassVars(vars, mode, p.id, s).alpha; fails.push(...failures(vars, g, a, back, `${t.id}/${p.id}/${s}`)); checked++; }
      }
    }
    expect(checked).toBe(THEMES.length * 5 * 2);
    expect(fails.slice(0, 20)).toEqual([]);
  }, 120_000);

  it("the accent-tinted style keeps the guarantee with every accent", () => {
    const fails: string[] = [];
    for (const t of THEMES) for (const a of ACCENTS) {
      const { vars, mode } = themeVars(t.id, a.id); const g = glassVars(vars, mode, "tinted", 100);
      fails.push(...failures(vars, g, g.alpha, backdrop(vars, g.tint, g.saturate, 7), `${t.id}/${a.id}/tinted`));
    }
    expect(fails.slice(0, 20)).toEqual([]);
  }, 120_000);

  it("menus and dialogs hold it over any colour at all (they can open over page text or a website preview)", () => {
    const any: Rgb[] = [];
    for (let i = 0; i < 8; i++) any.push([i & 1 ? 255 : 0, i & 2 ? 255 : 0, i & 4 ? 255 : 0]);
    for (let i = 0; i < 64; i++) any.push([(i * 97) % 256, (i * 57 + 31) % 256, (i * 151 + 7) % 256]);
    const fails: string[] = [];
    for (const t of THEMES) {
      const { vars, mode } = themeVars(t.id, null);
      for (const p of GLASS_PRESETS.filter((x) => x.id !== "off")) { const g = glassVars(vars, mode, p.id, 100); fails.push(...failures(vars, g, g.floatAlpha, any, `${t.id}/${p.id}/float`)); }
    }
    expect(fails.slice(0, 20)).toEqual([]);
  });

  it("the clamp does real work: somewhere the style's own opacity would fail, and the floor is the lowest that passes", () => {
    const raised: string[] = [], clamped: string[] = [];
    for (const t of THEMES) {
      const { vars, mode } = themeVars(t.id, null);
      for (const p of GLASS_PRESETS.filter((x) => x.id !== "off")) {
        const g = glassVars(vars, mode, p.id, 100);
        if (g.target >= g.floor) continue;
        raised.push(`${t.id}/${p.id}`);
        const back = backdrop(vars, g.tint, g.saturate);
        // the unclamped opacity fails the independent check (so without the floor, text would really lose contrast)…
        if (failures(vars, g, g.target, back, "").length) clamped.push(`${t.id}/${p.id}`);
        // …and a little below the floor already fails the solver's own model (it is the lowest, not just a safe guess)
        expect(opacityFloor(inflowBackdrop(vars, g.tint, g.saturate), g.tint, panelTexts(vars), { white: g.sheen + g.refract + g.noise, black: 0 }), `${t.id}/${p.id}`).toBe(g.floor);
      }
    }
    expect(raised.length).toBeGreaterThan(5);
    expect(clamped.length, raised.join(" ")).toBeGreaterThan(0);
  }, 120_000);

  it("the analytic floor matches a brute-force scan of every opacity", () => {
    for (const id of ["dark", "light", "deep-space", "cloud-nine", "paper", "neon-grid"]) {
      const { vars, mode } = themeVars(id, null);
      for (const p of ["frosted", "liquid", "clear", "smoked"]) {
        const g = glassVars(vars, mode, p, 100); const texts = panelTexts(vars); const w = g.sheen + g.refract + g.noise;
        const back = inflowBackdrop(vars, g.tint, g.saturate, 5); const t = parseColor(g.tint)!;
        const ts = texts.map((x) => ({ y: Y(parseColor(x.color)!), min: x.min + GLASS_SAFETY }));
        const passes = (a: number) => back.every((x) => [0, w].every((ww) => { const c = [0, 1, 2].map((i) => { const m = t[i]! * a + x[i]! * (1 - a); return m + (255 - m) * ww; }) as Rgb; const yc = Y(c); return ts.every((tx) => ratio(tx.y, yc) >= tx.min); }));
        let brute = 1.01; for (let i = 100; i >= 0; i--) { const a = i / 100; if (!passes(a)) break; brute = a; } // down from opaque, stop at the first failure
        const fast = opacityFloor(back, g.tint, texts, { white: w, black: 0 });
        expect(Math.abs(fast - brute), `${id}/${p}: ${fast} vs ${brute}`).toBeLessThanOrEqual(0.011);
      }
    }
  }, 120_000);

  it("the check can fail: a text with no contrast to spare forces opaque panels", () => {
    const { vars, mode } = themeVars("dark", null);
    const texts = [{ name: "faint", color: vars.faint!, min: 4.5 }];
    expect(opacityFloor(FLOAT_BACKDROP, vars.surface!, texts, { white: 0, black: 0 })).toBeGreaterThan(0.8);
    // a grey that only just meets 4.5:1 on the surface: any see-through at all fails
    let gr = 0; const hex = (n: number) => `#${n.toString(16).padStart(2, "0").repeat(3)}`;
    while (ratio(Y(parseColor(hex(gr))!), Y(parseColor(vars.surface!)!)) < 4.56) gr++;
    expect(opacityFloor(inflowBackdrop(vars, vars.surface!, 1), vars.surface!, [{ color: hex(gr), min: 4.5 }], { white: 0, black: 0 })).toBeGreaterThan(0.8);
    expect(glassVars(vars, mode, "clear", 100).alpha).toBeGreaterThanOrEqual(glassVars(vars, mode, "clear", 100).floor);
  });

  it("strength makes panels more see-through and blurrier, never below the floor; the CSS variables carry the values", () => {
    for (const id of ["dark", "light", "alpine"]) {
      const { vars, mode } = themeVars(id, null);
      for (const p of GLASS_PRESETS.filter((x) => x.id !== "off")) {
        let prev = 2, prevBlur = -1;
        for (let s = 0; s <= 100; s += 10) {
          const g = glassVars(vars, mode, p.id, s);
          expect(g.alpha).toBeLessThanOrEqual(prev + 1e-9); expect(g.blur).toBeGreaterThanOrEqual(prevBlur);
          const want = Math.max(targetAlpha(p, s), g.floor); expect(g.alpha).toBeGreaterThanOrEqual(want - 1e-9); expect(g.alpha - want).toBeLessThan(0.01); expect(g.floatAlpha).toBeGreaterThanOrEqual(g.floatFloor);
          expect(Number(g.vars["glass-alpha"])).toBe(g.alpha); expect(Number(g.vars["glass-float-alpha"])).toBe(g.floatAlpha); // never rounded down
          expect(g.vars["glass-blur"]).toBe(`${g.blur}px`); expect(g.vars["glass-rgb"]).toMatch(/^\d+ \d+ \d+$/);
          prev = g.alpha; prevBlur = g.blur;
        }
      }
    }
    expect(DEFAULT_GLASS_STRENGTH).toBeGreaterThan(0);
  });

  it("each style looks like itself: Clear is the most see-through, Liquid the blurriest, Tinted takes the accent, Smoked is darker", () => {
    const { vars, mode } = themeVars("deep-space", null);
    const at = (id: string) => glassVars(vars, mode, id, 100);
    expect(at("clear").alpha).toBeLessThan(at("frosted").alpha);
    expect(Math.max(...GLASS_PRESETS.map((p) => at(p.id).blur))).toBe(at("liquid").blur);
    expect(at("liquid").vars["glass-edge"]).not.toBe("0.00");
    let tinted = 0;
    for (const t of THEMES) { const tv = themeVars(t.id, null); if (glassVars(tv.vars, tv.mode, "tinted").tintMix > 0) tinted++; }
    expect(tinted).toBeGreaterThan(THEMES.length * 0.7);
    const y = (h: string) => Y(parseColor(h)!);
    expect(y(at("smoked").tint)).toBeLessThan(y(vars.surface!));
    for (const t of THEMES.filter((x) => x.mode === "dark")) { const tv = themeVars(t.id, null); expect(y(glassVars(tv.vars, tv.mode, "smoked").tint), t.id).toBeLessThan(y(tv.vars.surface!)); }
  });

  it("the grain is a small inline SVG (no network) at the computed opacity", () => {
    const u = noiseDataUri(0.035);
    expect(u.startsWith('url("data:image/svg+xml,')).toBe(true);
    const svg = decodeURIComponent(u.slice('url("data:image/svg+xml,'.length, -2));
    expect(svg).toContain("feTurbulence"); expect(svg).toContain("0.035 0 0 0 0"); expect(svg).not.toMatch(/https?:\/\/(?!www\.w3\.org)/);
    expect(u.length).toBeLessThan(800);
  });

  it("the texts checked are the ones CONTRAST guarantees on a surface", () => {
    const { vars } = themeVars("dark", null);
    const names = panelTexts(vars).map((t) => t.name).sort();
    expect(names).toEqual([...new Set(CONTRAST.filter((c) => (c.bg === "surface" || c.bg === "elevated") && c.fg !== "accent-fg").map((c) => c.fg))].sort());
    expect(panelTexts(vars).find((t) => t.name === "fg")!.min).toBe(7);
    expect(panelTexts(vars).find((t) => t.name === "muted")!.min).toBe(4.5);
  });
});
