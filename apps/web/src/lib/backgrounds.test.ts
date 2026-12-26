import { afterEach, describe, expect, it } from "vitest";
import { BACKGROUNDS, REVEAL_MAX, backgroundKind, drawPalette, isThreeKind, revealFor, safeReveal } from "./backgrounds";
import { ACCENTS, CONTRAST, CUSTOM_ACCENT, SCENE_PAIRS, SCENE_THEMES, THEMES, contrastRatio, mixHex, themeVars } from "./themes";

afterEach(() => new Promise((r) => setTimeout(r))); // long loops: let the test runner report between them

/** Independent re-check of a reveal on a finer (5%) grid of everything a background may draw. */
function worstAt(vars: Record<string, string>, r: number, tol = 0): string[] {
  const cols = [vars.bg!, ...drawPalette(vars)]; const out: string[] = [];
  const pts: string[] = [];
  const n = 20; for (let i = 0; i <= n; i++) for (let j = 0; j <= n - i; j++) for (let k = 0; k <= n - i - j; k++) {
    const w = [n - i - j - k, i, j, k].map((x) => x / n); let c = cols[0]!; let tot = w[0]!;
    for (let m = 1; m < cols.length; m++) { tot += w[m]!; if (tot > 0) c = mixHex(c, cols[m]!, w[m]! / tot); }
    pts.push(c);
  }
  for (const p of pts) {
    const e = mixHex(vars.bg!, p, r);
    for (const c of CONTRAST.filter((x) => x.bg === "bg" && x.min >= 4.5)) { const cr = contrastRatio(vars[c.fg]!, e); if (cr < c.min - tol) out.push(`${c.fg} over ${e}: ${cr.toFixed(2)} < ${c.min}`); }
    // the translucent rail and top bar (surface at 60%) over the same pixel
    const chrome = mixHex(e, vars.surface!, 0.6);
    for (const c of CONTRAST.filter((x) => x.bg === "surface" && x.min >= 4.5 && x.fg !== "accent-fg")) { const cr = contrastRatio(vars[c.fg]!, chrome); if (cr < c.min - tol) out.push(`${c.fg} over chrome ${chrome}: ${cr.toFixed(2)} < ${c.min}`); }
  }
  return out;
}

describe("backgrounds", () => {
  it("offers none (default), two CSS and seventeen 3D backgrounds", () => {
    const three = ["aurora", "particles", "starfield", "waves", "galaxy", "clouds", "beach", "mountains", "cyber", "nebula", "rain", "underwater", "dunes", "snow", "helix", "lanterns", "tunnel"];
    expect(BACKGROUNDS.map((b) => b.id)).toEqual(["none", "gradient", "grid", ...three]);
    expect(BACKGROUNDS.filter((b) => b.three).map((b) => b.id)).toEqual(three);
    expect(new Set(BACKGROUNDS.map((b) => b.label)).size).toBe(BACKGROUNDS.length);
    expect(isThreeKind("cyber")).toBe(true); expect(backgroundKind("mountains")).toBe("mountains");
    expect(backgroundKind(undefined)).toBe("none"); expect(backgroundKind("nonsense")).toBe("none"); expect(backgroundKind("waves")).toBe("waves");
    expect(isThreeKind("grid")).toBe(false); expect(isThreeKind("aurora")).toBe(true);
  });

  it("every scene preset pairs a scene theme with a 3D background, one each, and every 3D background past the first four has one", () => {
    for (const s of SCENE_PAIRS) {
      expect(THEMES.some((t) => t.id === s.theme), s.theme).toBe(true);
      expect(isThreeKind(s.background), s.background).toBe(true);
    }
    expect(new Set(SCENE_PAIRS.map((s) => s.theme)).size).toBe(SCENE_PAIRS.length);
    expect(new Set(SCENE_PAIRS.map((s) => s.background)).size).toBe(SCENE_PAIRS.length);
    expect(new Set(SCENE_PAIRS.map((s) => s.label)).size).toBe(SCENE_PAIRS.length);
    for (const t of SCENE_THEMES) expect(SCENE_PAIRS.some((s) => s.theme === t.id), t.id).toBe(true);
    const unpaired = BACKGROUNDS.filter((b) => b.three && !SCENE_PAIRS.some((s) => s.background === b.id)).map((b) => b.id);
    expect(unpaired).toEqual(["particles", "starfield", "waves"]); // the original abstract ones work with any theme
  });

  it("the scrim keeps text on the page background at its CONTRAST minimum for every theme × accent", () => {
    const fails: string[] = [];
    for (const t of THEMES) for (const a of [null, ...ACCENTS.map((x) => x.id), CUSTOM_ACCENT]) {
      const { vars } = themeVars(t.id, a, { customAccent: "#ff3366", tint: a === CUSTOM_ACCENT ? "#00ff88" : null });
      const r = safeReveal(vars);
      expect(r).toBeGreaterThanOrEqual(0); expect(r).toBeLessThanOrEqual(REVEAL_MAX);
      fails.push(...worstAt(vars, r).map((f) => `${t.id}/${a ?? "default"} @${r}: ${f}`));
    }
    expect(fails).toEqual([]);
  }, 60_000);

  it("the reveal is the largest that passes (one step more would fail, unless capped)", () => {
    for (const t of THEMES) {
      const { vars } = themeVars(t.id, null); const r = safeReveal(vars);
      // safeReveal keeps 0.05 of headroom, so one more step must fail at that headroom (0.06 allows for 8-bit rounding)
      if (r < REVEAL_MAX) expect(worstAt(vars, r + 0.01, -0.06).length, `${t.id} at ${r} + 0.01`).toBeGreaterThan(0);
    }
  });

  it("every theme's own default lets some background show (the backgrounds are not invisible by accident)", () => {
    for (const t of THEMES) expect(safeReveal(themeVars(t.id, null).vars), t.id).toBeGreaterThanOrEqual(0.05);
  });

  it("the check can fail: a theme with no contrast headroom gets no reveal", () => {
    const { vars } = themeVars("dark", null);
    let g = 0; while (contrastRatio(`#${g.toString(16).padStart(2, "0").repeat(3)}`, vars.bg!) < 4.5) g++;
    const tight = { ...vars, faint: `#${g.toString(16).padStart(2, "0").repeat(3)}` }; // the darkest grey that reaches 4.5:1 on bg: nothing to spare
    expect(contrastRatio(tight.faint, vars.bg!)).toBeLessThan(4.6);
    expect(safeReveal(tight)).toBeLessThan(0.03);
  });

  it("intensity scales the reveal linearly within the safe limit", () => {
    expect(revealFor(0, 0.3)).toBe(0); expect(revealFor(100, 0.3)).toBeCloseTo(0.3); expect(revealFor(50, 0.3)).toBeCloseTo(0.15); expect(revealFor(250, 0.3)).toBeCloseTo(0.3);
  });
});
