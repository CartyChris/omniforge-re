/**
 * Glass: translucent, blurred panels (cards, the rail, the top bar, the composer, dialogs, popovers and menus) that let the app
 * background show through. Off (the default) is the solid look. Everything is CSS custom properties on <html> (see index.css,
 * "Glass"); this module works them out.
 *
 * Readability: a glass panel's colour is its tint composited over whatever is behind it, so text on it could lose contrast. Like
 * `safeReveal` for the background scrim, `opacityFloor` works out analytically the lowest panel opacity at which every text colour on a
 * panel still meets its CONTRAST minimum over anything that can be behind it, and the strength slider never goes below that:
 *   - in-flow panels (cards, rail, top bar, composer) sit on the app background, which only draws mixtures of the theme's bg and its
 *     draw palette seen through the scrim (at most `safeReveal`), or on the theme's own surfaces or another panel. The check samples
 *     that whole set (a barycentric grid over the mixtures, which includes each vertex), as the backdrop filter's saturate() would
 *     change it (modelled both in sRGB and in linear light, clamped), under the tint, then with the white sheen / refraction / grain
 *     layers drawn over it at their strongest and with none of them;
 *   - floating layers (dialogs, popovers, menus) can sit over anything (page text, a preview of any website), so their check uses the
 *     two extremes any pixel can be: black and white. Luminance grows with every channel, so those bound every other colour.
 */
import { CONTRAST, mixHex, parseColor, relLuminance, type Mode } from "./themes";
import { drawPalette, hullSamples, safeReveal } from "./backgrounds";

export type GlassPreset = "off" | "frosted" | "liquid" | "clear" | "tinted" | "smoked";
type Rgb = [number, number, number];

export interface GlassPresetDef {
  id: GlassPreset; label: string; hint: string;
  /** panel opacity at full strength, before the readability floor raises it */ alphaAtMax: number;
  /** backdrop blur (px) at full strength; strength 0 keeps 40% of it */ blur: number;
  /** backdrop saturate() */ saturate: number;
  /** strongest white of the top sheen and of the diagonal refraction band (dark / light themes) */ sheen: Record<Mode, number>; refract: Record<Mode, number>;
  /** 1px specular rim (no text sits on it, so it is not part of the readability model) */ edge: Record<Mode, number>;
  /** white grain opacity */ noise: number;
  /** the tint wish: `mix` of `toward` into the theme's surface (lowered when it would cost too much opacity; see solve) */ tint: (v: Record<string, string>, mode: Mode) => { toward: string; mix: number };
}

const surfaceOnly = () => ({ toward: "#000000", mix: 0 });
export const GLASS_PRESETS: GlassPresetDef[] = [
  { id: "off", label: "Off", hint: "Solid panels (the classic look)", alphaAtMax: 1, blur: 0, saturate: 1, sheen: { dark: 0, light: 0 }, refract: { dark: 0, light: 0 }, edge: { dark: 0, light: 0 }, noise: 0, tint: surfaceOnly },
  { id: "frosted", label: "Frosted", hint: "Soft frosted glass with a fine grain", alphaAtMax: 0.55, blur: 22, saturate: 1.5, sheen: { dark: 0.05, light: 0.4 }, refract: { dark: 0, light: 0 }, edge: { dark: 0.12, light: 0.7 }, noise: 0.035, tint: surfaceOnly },
  { id: "liquid", label: "Liquid", hint: "Deep blur, a bright specular rim and a refraction sheen", alphaAtMax: 0.42, blur: 32, saturate: 1.9, sheen: { dark: 0.07, light: 0.45 }, refract: { dark: 0.035, light: 0.2 }, edge: { dark: 0.28, light: 0.95 }, noise: 0.02, tint: surfaceOnly },
  { id: "clear", label: "Clear", hint: "A light blur, mostly see-through", alphaAtMax: 0.22, blur: 9, saturate: 1.25, sheen: { dark: 0.03, light: 0.25 }, refract: { dark: 0, light: 0 }, edge: { dark: 0.1, light: 0.6 }, noise: 0, tint: surfaceOnly },
  { id: "tinted", label: "Tinted", hint: "Glass tinted with your accent colour", alphaAtMax: 0.5, blur: 22, saturate: 1.6, sheen: { dark: 0.04, light: 0.3 }, refract: { dark: 0, light: 0 }, edge: { dark: 0.14, light: 0.65 }, noise: 0.03,
    tint: (v, mode) => ({ toward: v.accent ?? "#8b7bff", mix: mode === "dark" ? 0.26 : 0.16 }) },
  { id: "smoked", label: "Smoked", hint: "Dark smoked glass", alphaAtMax: 0.5, blur: 26, saturate: 1.1, sheen: { dark: 0.03, light: 0.15 }, refract: { dark: 0, light: 0 }, edge: { dark: 0.08, light: 0.45 }, noise: 0.04,
    tint: (_v, mode) => ({ toward: "#000000", mix: mode === "dark" ? 0.55 : 0.12 }) },
];
export const DEFAULT_GLASS_STRENGTH = 70;
export const glassPreset = (id: string | undefined | null): GlassPresetDef => GLASS_PRESETS.find((p) => p.id === id) ?? GLASS_PRESETS[0]!;

/** Headroom kept above each minimum (rendered pixels are rounded to 8 bits and the backdrop can be any mixture, not just the sampled ones). */
export const GLASS_SAFETY = 0.05;
/** Text colours that sit on panels, with their minimum on a surface (CONTRAST). accent-fg sits on the accent, not on the panel. */
export function panelTexts(v: Record<string, string>): { name: string; color: string; min: number }[] {
  const seen = new Map<string, number>();
  for (const c of CONTRAST) if ((c.bg === "surface" || c.bg === "elevated") && c.fg !== "accent-fg" && v[c.fg]) seen.set(c.fg, Math.max(seen.get(c.fg) ?? 0, c.min));
  return [...seen].map(([name, min]) => ({ name, color: v[name]!, min }));
}

/* ---- the model ---- */
const lin = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
/** sRGB → linear by a table with linear interpolation (2048 steps; interpolating a convex curve keeps it convex, which opacityFloor relies on) */
const LIN = Float64Array.from({ length: 2049 }, (_, i) => lin((i * 255) / 2048));
const toLin = (v: number) => { const x = (Math.min(255, Math.max(0, v)) * 2048) / 255; const i = Math.min(2047, x | 0); return LIN[i]! + (LIN[i + 1]! - LIN[i]!) * (x - i); };
const fromLin = (v: number) => 255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
const clamp255 = (v: number) => Math.min(255, Math.max(0, v));
/** relative luminance of an sRGB colour (0–255 channels, fractional allowed) */
const lum = (r: number, g: number, b: number) => 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b);
/** CSS saturate() (the feColorMatrix saturate matrix), applied to sRGB values or in linear light, then clamped. */
export function saturateRgb([r, g, b]: Rgb, s: number, linear = false): Rgb {
  const m = (x: number, y: number, z: number): Rgb => [
    (0.213 + 0.787 * s) * x + (0.715 - 0.715 * s) * y + (0.072 - 0.072 * s) * z,
    (0.213 - 0.213 * s) * x + (0.715 + 0.285 * s) * y + (0.072 - 0.072 * s) * z,
    (0.213 - 0.213 * s) * x + (0.715 - 0.715 * s) * y + (0.072 + 0.928 * s) * z];
  if (!linear) return m(r, g, b).map(clamp255) as Rgb;
  return m(lin(r), lin(g), lin(b)).map((v) => fromLin(Math.min(1, Math.max(0, v)))) as Rgb;
}

/**
 * Everything that can sit behind an in-flow panel (sRGB 0–255): mixtures of the scrimmed background (its bg and draw palette at the
 * largest reveal the scrim allows), the theme's surface and the tint (a panel inside a panel), each also as the backdrop filter's
 * saturate(`sat`) gives it, in sRGB and in linear light.
 */
export function inflowBackdrop(v: Record<string, string>, tint: string, sat = 1, n = 8): Rgb[] {
  const bg = parseColor(v.bg ?? "")!; const r = safeReveal(v);
  const seen = drawPalette(v).map((c) => parseColor(c)!).map((p) => [0, 1, 2].map((i) => bg[i]! + (p[i]! - bg[i]!) * r) as Rgb);
  const pts = hullSamples([bg, ...seen, parseColor(v.surface ?? v.bg!)!, parseColor(tint)!], n);
  return sat === 1 ? pts : [...pts, ...pts.map((x) => saturateRgb(x, sat)), ...pts.map((x) => saturateRgb(x, sat, true))];
}
/** The floating layers' backdrop bound: any pixel lies between black and white in every channel. */
export const FLOAT_BACKDROP: Rgb[] = [[0, 0, 0], [255, 255, 255]];

/** The layers drawn over the tint at their strongest: white (sheen, refraction band and grain) and black (none of the presets draws black; kept general). */
export interface Overlay { white: number; black: number }
const overlayFor = (p: GlassPresetDef, mode: Mode, sheen = 1, grain = 1): Overlay => ({ white: (p.sheen[mode] + p.refract[mode]) * sheen + p.noise * grain, black: 0 });
/** The panel colour for each way the overlays can land on a pixel: none, the white ones, the grain, both. */
function variants(o: Overlay): ((c: Rgb) => Rgb)[] {
  const w = (c: Rgb): Rgb => [c[0] + (255 - c[0]) * o.white, c[1] + (255 - c[1]) * o.white, c[2] + (255 - c[2]) * o.white];
  const k = 1 - o.black; const b = (c: Rgb): Rgb => [c[0] * k, c[1] * k, c[2] * k];
  return [(c) => c, ...(o.white > 0 ? [w] : []), ...(o.black > 0 ? [b] : []), ...(o.white > 0 && o.black > 0 ? [(c: Rgb) => b(w(c))] : [])];
}

/**
 * The lowest panel opacity (0…1, rounded up to 1%) at which every text keeps its minimum + `margin` over every backdrop pixel: every
 * opacity from the floor up to opaque passes. Returns Infinity when even an opaque panel fails.
 *
 * Exact for each pixel rather than a scan: along the line from backdrop x (opacity 0) to the tint (opacity 1) every channel is affine
 * and the sRGB→linear curve is convex, so the panel's luminance L(a) is a convex function of the opacity. A text lighter than the
 * opaque panel needs L ≤ A: a sublevel set of a convex function is an interval, and it holds at a = 1, so it holds everywhere if it
 * holds at 0 and otherwise from a boundary up (found by bisection). A text darker than the panel needs L ≥ B: L is increasing from
 * its minimum on, so it fails at most on an interval around the minimum (found by ternary search), ending at a boundary (bisection).
 */
export function opacityFloor(backdrop: Rgb[], tint: string, texts: { color: string; min: number }[], overlay: Overlay, margin = GLASS_SAFETY): number {
  const t = parseColor(tint)!; let worst = 0;
  for (const f of variants(overlay)) {
    const lt = lum(...f(t));
    let A = Infinity, B = -Infinity;
    for (const x of texts) { const l = relLuminance(parseColor(x.color)!), m = x.min + margin; if (l >= lt) A = Math.min(A, (l + 0.05) / m - 0.05); else B = Math.max(B, m * (l + 0.05) - 0.05); }
    if (lt > A || lt < B) return Infinity;
    for (const x of backdrop) {
      const L = (a: number) => lum(...f([t[0] * a + x[0] * (1 - a), t[1] * a + x[1] * (1 - a), t[2] * a + x[2] * (1 - a)]));
      const bisect = (lo: number, hi: number, ok: (a: number) => boolean) => { for (let i = 0; i < 16; i++) { const m = (lo + hi) / 2; if (ok(m)) hi = m; else lo = m; } return hi; };
      if (A < Infinity && L(0) > A) worst = Math.max(worst, bisect(0, 1, (a) => L(a) <= A));
      if (B > -Infinity) {
        let m = 0;
        if (L(0.001) < L(0)) { let lo = 0, hi = 1; for (let i = 0; i < 28; i++) { const a = lo + (hi - lo) / 3, b = hi - (hi - lo) / 3; if (L(a) < L(b)) hi = b; else lo = a; } m = (lo + hi) / 2; }
        if (L(m) < B) worst = Math.max(worst, bisect(m, 1, (a) => L(a) >= B));
      }
      if (worst >= 1) return 1;
    }
  }
  return Math.min(1, Math.ceil(worst * 100 - 1e-6) / 100);
}

export interface GlassResult {
  preset: GlassPreset; on: boolean; mode: Mode;
  /** the tint colour (hex) and its share of the preset's tint actually used */ tint: string; tintMix: number;
  /** opacity the strength asks for, the text-safe floors, and the opacities used (in-flow panels, floating layers) */ target: number; floor: number; floatFloor: number; alpha: number; floatAlpha: number;
  blur: number; saturate: number; sheen: number; refract: number; edge: number; noise: number;
  /** share of the preset's sheen + refraction, and of its grain, actually drawn (lowered on themes with little contrast to spare) */ sheenScale: number; grainScale: number;
  vars: Record<string, string>;
}

/** Opacity the strength asks for (strength 0 = nearly solid, 100 = the preset's most see-through). */
export const targetAlpha = (p: GlassPresetDef, strength: number) => 1 - (Math.max(0, Math.min(100, strength)) / 100) * (1 - p.alphaAtMax);

type Solved = Omit<GlassResult, "target" | "alpha" | "floatAlpha" | "blur" | "vars">;
const cache = new Map<string, Solved>();
/**
 * The tint, layers and floors for a theme and preset (independent of strength, cached). Contrast is a budget that the backdrop, the
 * tint and the layers drawn over it share: first the strongest sheen, then the strongest grain, that cost at most a little opacity
 * over none, then the largest share of the preset's tint that keeps the floor near the untinted one (or within the preset's own opacity).
 */
function solve(v: Record<string, string>, mode: Mode, p: GlassPresetDef): Solved {
  const key = `${p.id}|${mode}|${["bg", "surface", "fg", "muted", "faint", "accent", "teal", "info", "ok", "warn", "bad"].map((k) => v[k]).join(",")}`;
  const hit = cache.get(key); if (hit) return hit;
  const texts = panelTexts(v); const surface = v.surface!;
  let out: Solved;
  if (p.id === "off") out = { preset: p.id, on: false, mode, tint: surface, tintMix: 0, floor: 1, floatFloor: 1, saturate: 1, sheen: 0, refract: 0, edge: 0, noise: 0, sheenScale: 0, grainScale: 0 };
  else {
    const backdrops = new Map<string, Rgb[]>();
    const floorOf = (tint: string, sh: number, gr: number) => { if (!backdrops.has(tint)) backdrops.set(tint, inflowBackdrop(v, tint, p.saturate)); return opacityFloor(backdrops.get(tint)!, tint, texts, overlayFor(p, mode, sh, gr)); };
    const pick = (steps: number[], f: (x: number) => number, slack: number) => { const fs = steps.map(f); const best = Math.min(...fs); const i = fs.findIndex((x) => x <= best + slack); return { x: steps[i]!, f: fs[i]! }; };
    const hasSheen = p.sheen[mode] + p.refract[mode] > 0, hasGrain = p.noise > 0;
    const sh = hasSheen ? pick([1, 0.5, 0.25, 0], (x) => floorOf(surface, x, 0), 0.1).x : 0;
    const g = hasGrain ? pick([1, 0.5, 0], (x) => floorOf(surface, sh, x), 0.05) : { x: 0, f: floorOf(surface, sh, 0) };
    const wish = p.tint(v, mode); let tint = surface, tintMix = 0, floor = g.f;
    if (wish.mix > 0) for (const k of [1, 0.75, 0.5, 0.25]) {
      const c = mixHex(surface, wish.toward, wish.mix * k); const f = floorOf(c, sh, g.x);
      if (f <= Math.max(floor + 0.15, p.alphaAtMax)) { tint = c; tintMix = Math.round(wish.mix * k * 100) / 100; floor = f; break; }
    }
    const floatFloor = opacityFloor(FLOAT_BACKDROP, tint, texts, overlayFor(p, mode, sh, g.x));
    out = { preset: p.id, on: true, mode, tint, tintMix, floor: Math.min(1, floor), floatFloor: Math.min(1, floatFloor), saturate: p.saturate, sheen: p.sheen[mode] * sh, refract: p.refract[mode] * sh, edge: p.edge[mode], noise: p.noise * g.x, sheenScale: sh, grainScale: g.x };
  }
  if (cache.size > 200) cache.clear();
  cache.set(key, out); return out;
}

/** A tile of white grain: fractal noise whose alpha is at most `opacity` (the noise value, 0…1, times it). */
export function noiseDataUri(opacity: number): string {
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='140' height='140'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='.85' numOctaves='3' stitchTiles='stitch'/><feColorMatrix values='0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 ${opacity.toFixed(3)} 0 0 0 0'/></filter><rect width='100%' height='100%' filter='url(#n)'/></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

/**
 * The glass for a theme (its resolved variables, as `themeVars` returns them), a preset and a strength (0–100): the opacities used
 * (never below the floors) and the CSS custom properties that draw it.
 */
export function glassVars(v: Record<string, string>, mode: Mode, presetId: string | undefined | null, strength = DEFAULT_GLASS_STRENGTH): GlassResult {
  const p = glassPreset(presetId); const s = solve(v, mode, p);
  const target = targetAlpha(p, strength);
  // rounded up to whole percent (the CSS value), never down below what was proved
  const up = (x: number) => Math.min(1, Math.ceil(x * 100 - 1e-9) / 100);
  const alpha = up(Math.max(target, s.floor)), floatAlpha = up(Math.max(target, s.floatFloor));
  const blur = Math.round(p.blur * (0.4 + 0.6 * Math.max(0, Math.min(100, strength)) / 100));
  const [r, g, b] = parseColor(s.tint)!;
  const vars: Record<string, string> = {
    "glass-rgb": `${r} ${g} ${b}`, "glass-alpha": alpha.toFixed(2), "glass-float-alpha": floatAlpha.toFixed(2),
    "glass-blur": `${blur}px`, "glass-sat": String(p.saturate),
    "glass-sheen": s.sheen.toFixed(3), "glass-refract": s.refract.toFixed(3), "glass-edge": s.edge.toFixed(2),
    "glass-rim": (mode === "dark" ? Math.min(0.22, s.edge * 0.6 + 0.04) : Math.min(0.85, s.edge * 0.8)).toFixed(2),
    "glass-shadow": mode === "dark" ? "0.45" : "0.12",
    "glass-noise": s.noise > 0 ? noiseDataUri(s.noise) : "none",
  };
  return { ...s, target, alpha, floatAlpha, blur, vars };
}

/* ---- applying it ---- */
export type GlassReason = "transparency" | "contrast" | "forced-colors" | "unsupported";
/** Why the system turns glass off here (null = it shows). The stylesheet does the same with media queries and @supports. */
export function glassBlocked(): GlassReason | null {
  if (typeof window === "undefined") return null;
  const mq = (q: string) => typeof matchMedia === "function" && matchMedia(q).matches;
  if (mq("(prefers-reduced-transparency: reduce)")) return "transparency";
  if (mq("(prefers-contrast: more)")) return "contrast";
  if (mq("(forced-colors: active)")) return "forced-colors";
  const sup = typeof CSS !== "undefined" && typeof CSS.supports === "function" && (CSS.supports("backdrop-filter", "blur(1px)") || CSS.supports("-webkit-backdrop-filter", "blur(1px)"));
  return sup ? null : "unsupported";
}
const KEYS = ["glass-rgb", "glass-alpha", "glass-float-alpha", "glass-blur", "glass-sat", "glass-sheen", "glass-refract", "glass-edge", "glass-rim", "glass-shadow", "glass-noise"];
/** Write the glass for the current theme onto <html>: `data-glass` (absent when off) and the --glass-* properties. */
export function applyGlass(themeVarsOut: { mode: Mode; vars: Record<string, string> }, presetId: string | undefined | null, strength?: number): GlassResult {
  const g = glassVars(themeVarsOut.vars, themeVarsOut.mode, presetId, strength ?? DEFAULT_GLASS_STRENGTH);
  if (typeof document === "undefined") return g;
  const el = document.documentElement;
  if (!g.on) { el.removeAttribute("data-glass"); for (const k of KEYS) el.style.removeProperty(`--${k}`); return g; }
  el.setAttribute("data-glass", g.preset);
  for (const [k, val] of Object.entries(g.vars)) el.style.setProperty(`--${k}`, val);
  return g;
}
