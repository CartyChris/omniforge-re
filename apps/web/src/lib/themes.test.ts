import { describe, expect, it } from "vitest";
import { ACCENTS, CONTRAST, CUSTOM_ACCENT, THEMES, TINT_MAX, contrastFailures, hexToHsl, themeVars, type Var } from "./themes";

/** WCAG 2.x contrast, written out again here so the test does not trust the implementation it checks. */
function wcag(a: string, b: string): number {
  const rgb = (h: string) => { const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(h.trim()); if (!m) throw new Error(`not a #rrggbb colour: ${h}`); return [m[1], m[2], m[3]].map((x) => parseInt(x!, 16) / 255); };
  const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4); // 0.04045 (sRGB spec) vs 0.03928 (WCAG text): identical for 8-bit values
  const L = (h: string) => { const [r, g, b] = rgb(h).map(lin) as [number, number, number]; return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const [x, y] = [L(a), L(b)]; return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
const shortfalls = (vars: Record<string, string>, label: string) => CONTRAST.flatMap((c) => { const r = wcag(vars[c.fg]!, vars[c.bg]!); return r >= c.min ? [] : [`${label}: ${c.fg} on ${c.bg} = ${r.toFixed(2)} < ${c.min}`]; });

const VARS: Var[] = ["bg", "surface", "elevated", "overlay", "line", "line-strong", "fg", "muted", "faint", "teal", "ok", "warn", "bad", "info"];
const NEW = ["ocean-depths", "sunset-boulevard", "forest-canopy", "modern-minimalist", "golden-hour", "arctic-frost", "desert-rose", "tech-innovation", "botanical-garden", "midnight-galaxy",
  // scene themes, one per 3D background
  "deep-space", "cloud-nine", "coastline", "alpine", "neon-grid", "nebula-bloom", "rainy-night", "abyss", "sahara", "polar-night", "biolume"];
// a hue wheel at several lightnesses, plus greys and the extremes: the colours a picker can produce
const PICKS = [...["#ff0000", "#ff8000", "#ffff00", "#80ff00", "#00ff00", "#00ff80", "#00ffff", "#0080ff", "#0000ff", "#8000ff", "#ff00ff", "#ff0080"],
  ...["#400000", "#004040", "#000040", "#ffc0c0", "#c0ffff", "#c0c0ff", "#808000", "#008080"], "#000000", "#ffffff", "#777777", "#bbbbbb", "#333333"];

describe("theme palettes", () => {
  it("adds the ten theme-factory palettes and eleven scene themes, each complete and well-formed", () => {
    for (const id of NEW) {
      const t = THEMES.find((x) => x.id === id); expect(t, id).toBeDefined();
      expect(["dark", "light"]).toContain(t!.mode);
      expect(ACCENTS.map((a) => a.id), `${id} default accent`).toContain(t!.accent);
      for (const v of VARS) expect(t!.vars[v], `${id}.${v}`).toMatch(/^#[0-9a-f]{6}$/);
      if (t!.own) { expect(t!.own.accent).toMatch(/^#[0-9a-f]{6}$/); expect(["#000000", "#ffffff"]).toContain(t!.own.fg); }
    }
    expect(new Set(THEMES.map((t) => t.id)).size).toBe(THEMES.length);
    expect(new Set(THEMES.map((t) => t.label)).size).toBe(THEMES.length);
  });

  it("keeps every existing theme and accent", () => {
    for (const id of ["dark", "light", "midnight", "nord", "dracula", "solarized-dark", "forest", "high-contrast-dark", "solarized-light", "paper", "high-contrast-light"]) expect(THEMES.some((t) => t.id === id), id).toBe(true);
    expect(ACCENTS.map((a) => a.id)).toEqual(["violet", "blue", "cyan", "teal", "green", "amber", "orange", "red", "pink", "mono"]);
  });

  it("every theme × accent (and each theme's own default) meets every CONTRAST minimum", () => {
    const fails: string[] = []; let n = 0;
    for (const t of THEMES) for (const a of [null, ...ACCENTS.map((x) => x.id)]) { fails.push(...shortfalls(themeVars(t.id, a).vars, `${t.id}/${a ?? "default"}`)); n++; }
    expect(n).toBe(THEMES.length * (ACCENTS.length + 1));
    expect(fails).toEqual([]);
  });

  it("the check can fail: a palette with a too-faint colour is reported, by the test's own WCAG maths and by contrastFailures", () => {
    const { vars } = themeVars("ocean-depths", null);
    const broken = { ...vars, faint: "#3a4a60" };
    expect(shortfalls(broken, "broken").length).toBeGreaterThan(0);
    expect(contrastFailures(broken).length).toBeGreaterThan(0);
    expect(wcag("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(wcag("#777777", "#ffffff")).toBeLessThan(4.5); // the classic just-fails grey
  });
});

describe("custom accent", () => {
  it("any picked colour ends up meeting CONTRAST on every theme; accent-fg is black or white", () => {
    const fails: string[] = [];
    for (const t of THEMES) for (const c of PICKS) {
      const r = themeVars(t.id, CUSTOM_ACCENT, { customAccent: c });
      fails.push(...shortfalls(r.vars, `${t.id}/custom ${c}`));
      expect(["#000000", "#ffffff"]).toContain(r.vars["accent-fg"]);
      if (r.accentAdjusted) { expect(r.accentAdjusted.from).toBe(c); expect(r.accentAdjusted.to).toBe(r.vars.accent); }
      else expect(r.vars.accent).toBe(c);
    }
    expect(fails).toEqual([]);
  });

  it("leaves a colour that already passes alone, and keeps the hue of one it has to move", () => {
    expect(themeVars("dark", CUSTOM_ACCENT, { customAccent: "#ffcf5c" }).accentAdjusted).toBeUndefined();
    const r = themeVars("light", CUSTOM_ACCENT, { customAccent: "#ffff00" }); // yellow on near-white must darken
    expect(r.accentAdjusted).toBeDefined();
    expect(Math.abs(hexToHsl(r.vars.accent!)[0] - 60)).toBeLessThan(3);
    expect(wcag(r.vars.accent!, r.vars.bg!)).toBeGreaterThanOrEqual(4.5);
    const d = themeVars("dark", CUSTOM_ACCENT, { customAccent: "#000080" }); // navy on near-black must lighten
    expect(d.accentAdjusted).toBeDefined(); expect(wcag(d.vars.accent!, d.vars.surface!)).toBeGreaterThanOrEqual(4.5);
  });

  it("an invalid stored value falls back to a safe colour", () => {
    const r = themeVars("dark", CUSTOM_ACCENT, { customAccent: "javascript:alert(1)" });
    expect(r.vars.accent).toMatch(/^#[0-9a-f]{6}$/); expect(shortfalls(r.vars, "fallback")).toEqual([]);
  });
});

describe("background tint", () => {
  it("tints every theme (with preset, own and custom accents) without breaking CONTRAST", () => {
    const fails: string[] = [];
    for (const t of THEMES) for (const tint of ["#ff0000", "#00ff00", "#0000ff", "#ffff00", "#ff00ff", "#ffffff", "#000000", "#8b7bff"]) for (const a of [null, "amber", "violet", CUSTOM_ACCENT]) {
      const r = themeVars(t.id, a, { tint, customAccent: "#00a0ff" });
      fails.push(...shortfalls(r.vars, `${t.id}/${a ?? "default"}/tint ${tint}`));
      expect(r.tintStrength).toBeGreaterThanOrEqual(0); expect(r.tintStrength).toBeLessThanOrEqual(TINT_MAX);
    }
    expect(fails).toEqual([]);
  });

  it("actually changes the surfaces, and only them", () => {
    const plain = themeVars("dark", null).vars; const tinted = themeVars("dark", null, { tint: "#ff0000" });
    expect(tinted.tintStrength).toBeGreaterThan(0);
    expect(tinted.vars.bg).not.toBe(plain.bg); expect(tinted.vars.surface).not.toBe(plain.surface);
    for (const k of ["fg", "muted", "faint", "accent", "ok", "bad"]) expect(tinted.vars[k], k).toBe(plain[k]);
    expect(themeVars("dark", null, { tint: null }).vars).toEqual(plain); // no tint = today's exact colours
  });
});

describe("theme fonts", () => {
  it("palettes that name a font get a stack with system fallbacks; the original themes keep the app font", () => {
    expect(themeVars("ocean-depths", null).vars["font-sans"]).toMatch(/^"DejaVu Sans".*sans-serif$/);
    expect(themeVars("botanical-garden", null).vars["font-heading"]).toMatch(/^"DejaVu Serif".*serif$/);
    expect(themeVars("dark", null).vars["font-sans"]).toBeUndefined();
    for (const t of THEMES) for (const f of Object.values(t.fonts ?? {})) expect(f, t.id).toMatch(/(sans-serif|serif)$/);
  });
});
