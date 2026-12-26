/**
 * App backgrounds: plain (the default, today's look), two CSS ones and seventeen animated 3D ones (three.js, loaded only when chosen).
 * Every background sits behind the app under a scrim of the theme's own background colour. The scrim is what keeps text readable:
 * `safeReveal` works out how much of the background may show through before any text colour on the page background would fall
 * below its CONTRAST minimum, and the intensity slider only ranges within that.
 */
import { CONTRAST, contrastRatio, hexToHsl, hslToHex, parseColor, relLuminance } from "./themes";

export type BackgroundKind = "none" | "gradient" | "grid" | "aurora" | "particles" | "starfield" | "waves" | "galaxy" | "clouds" | "beach" | "mountains" | "cyber"
  | "nebula" | "rain" | "underwater" | "dunes" | "snow" | "helix" | "lanterns" | "tunnel";
export type ThreeKind = Exclude<BackgroundKind, "none" | "gradient" | "grid">;
export type RendererKind = "webgpu" | "webgl" | "css";

export const BACKGROUNDS: { id: BackgroundKind; label: string; three: boolean; hint: string }[] = [
  { id: "none", label: "None", three: false, hint: "The theme's plain background" },
  { id: "gradient", label: "Gradient", three: false, hint: "Soft glows in the theme's colours (CSS)" },
  { id: "grid", label: "Grid", three: false, hint: "A faint line grid (CSS)" },
  { id: "aurora", label: "Aurora", three: true, hint: "Drifting light curtains (3D)" },
  { id: "particles", label: "Particles", three: true, hint: "A slow cloud of floating particles (3D)" },
  { id: "starfield", label: "Starfield", three: true, hint: "Flying through stars (3D)" },
  { id: "waves", label: "Waves", three: true, hint: "A rolling shader-lit surface (3D)" },
  { id: "galaxy", label: "Galaxy", three: true, hint: "A turning spiral galaxy and a ringed planet (3D)" },
  { id: "clouds", label: "Clouds", three: true, hint: "Puffy clouds drifting past at different depths (3D)" },
  { id: "beach", label: "Beach", three: true, hint: "A rolling sea, foam washing up the sand, a low sun (3D)" },
  { id: "mountains", label: "Mountains", three: true, hint: "Layered ridgelines in haze under a moon, slowly panning (3D)" },
  { id: "cyber", label: "Cyber", three: true, hint: "A neon grid rushing toward you, a striped sun and a skyline (3D)" },
  { id: "nebula", label: "Nebula", three: true, hint: "Soft clouds of glowing gas swirling round a turning core (3D)" },
  { id: "rain", label: "Rain", three: true, hint: "Rain falling through layers of mist, ripples on a wet street, blurred lights (3D)" },
  { id: "underwater", label: "Underwater", three: true, hint: "Light shafts and caustics, rising bubbles, swaying kelp and a school of fish (3D)" },
  { id: "dunes", label: "Dunes", three: true, hint: "Rolling sand ridges under a big low sun, grains blowing in the wind (3D)" },
  { id: "snow", label: "Snow", three: true, hint: "Snowflakes falling at every depth over wooded hills under a moon (3D)" },
  { id: "helix", label: "Helix", three: true, hint: "Turning DNA double helices at three depths (3D)" },
  { id: "lanterns", label: "Lanterns", three: true, hint: "Paper lanterns rising from a still lake, mirrored in the water (3D)" },
  { id: "tunnel", label: "Tunnel", three: true, hint: "Gliding down a bending tunnel of floating panels (3D)" },
];
export const isThreeKind = (k: string | undefined): k is ThreeKind => BACKGROUNDS.some((b) => b.id === k && b.three);
export const backgroundKind = (k: string | undefined): BackgroundKind => (BACKGROUNDS.some((b) => b.id === k) ? (k as BackgroundKind) : "none");

export const DEFAULT_BG_INTENSITY = 60;
/** Never let more than this share of a background through the scrim (the scrim's alpha is therefore always at least 1 − REVEAL_MAX). */
export const REVEAL_MAX = 0.5;
/** The theme variables backgrounds draw with, besides `bg` (which is also the canvas clear colour and the scrim colour). */
export const BG_PALETTE_VARS = ["accent", "teal", "info"] as const;
/** Translucent chrome (the rail and top bar are bg-surface/60) shows the background through 40% of the time. */
const CHROME_SURFACE_SHARE = 0.6;
const SAFETY = 0.05;

/**
 * The largest reveal (0 … REVEAL_MAX, in 1% steps) at which every text colour that sits on the page background still meets its
 * CONTRAST minimum over whatever the background could draw. A background only draws mixtures of bg and the palette colours, so the
 * check samples that whole set (a 10% grid over the mixtures, which includes each pure colour) composited at the reveal over bg,
 * and also seen through the translucent chrome. Scans upward and stops at the first failure.
 */
export function safeReveal(v: Record<string, string>): number {
  const bg = v.bg ? parseColor(v.bg) : null; if (!bg) return 0;
  const surface = v.surface ? parseColor(v.surface) : null;
  const samples = hullSamples([bg, ...drawPalette(v).map((c) => parseColor(c)!)]);
  const texts = (on: "bg" | "surface") => CONTRAST.filter((c) => c.bg === on && c.min >= 4.5 && c.fg !== "accent-fg").flatMap((c) => { const rgb = parseColor(v[c.fg] ?? ""); return rgb ? [{ l: relLuminance(rgb), min: c.min }] : []; });
  const onBg = texts("bg"), onSurface = texts("surface");
  // + SAFETY: rendered pixels are rounded to 8 bits and a background can draw any mixture, not just the sampled ones
  const meets = (ts: { l: number; min: number }[], l: number) => ts.every((t) => (Math.max(t.l, l) + 0.05) / (Math.min(t.l, l) + 0.05) >= t.min + SAFETY);
  const passes = (r: number) => samples.every((p) => {
    const e = mixRgb(bg, p, r);
    if (!meets(onBg, relLuminance(e))) return false;
    return !surface || meets(onSurface, relLuminance(mixRgb(e, surface, CHROME_SURFACE_SHARE)));
  });
  let ok = 0;
  for (let i = 1; i <= Math.round(REVEAL_MAX * 100); i++) { const r = i / 100; if (!passes(r)) break; ok = r; }
  return ok;
}
type Rgb = [number, number, number];
const mixRgb = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/**
 * The colours backgrounds draw with: the hues of accent, teal and info, strongly saturated and re-lit so that all three have the same
 * relative luminance, a fixed step away from the page background's. Text contrast depends only on luminance, so colour that differs
 * from bg mostly in hue and saturation shows clearly while costing little contrast, and equal luminance stops one hue (teal and
 * green are far brighter than blue at the same HSL lightness) from using up the whole budget.
 */
export function drawPalette(v: Record<string, string>): string[] {
  const bgRgb = (v.bg && parseColor(v.bg)) || ([0, 0, 0] as Rgb);
  const yBg = relLuminance(bgRgb); const dark = yBg < 0.18;
  const target = dark ? yBg + DRAW_STEP.dark : Math.max(0.05, yBg - DRAW_STEP.light);
  return BG_PALETTE_VARS.map((k) => v[k]).filter((c): c is string => !!c && !!parseColor(c)).map((c) => {
    const [h, s0] = hexToHsl(c); const s = Math.max(s0, 0.7);
    let lo = 0, hi = 1; // luminance grows with HSL lightness at fixed hue and saturation
    for (let i = 0; i < 24; i++) { const mid = (lo + hi) / 2; if (relLuminance(parseColor(hslToHex(h, s, mid))!) < target) lo = mid; else hi = mid; }
    return hslToHex(h, s, (lo + hi) / 2);
  });
}
/** How far (in relative luminance) the drawing colours sit from bg: lighter on dark themes, darker on light ones. */
export const DRAW_STEP = { dark: 0.06, light: 0.2 } as const;

/** Points of the convex hull of `colors` (sRGB 0–255) on a 1/n barycentric grid; includes every vertex. */
export function hullSamples(colors: Rgb[], n = 10): Rgb[] {
  const out: Rgb[] = [];
  const rec = (i: number, left: number, w: number[]) => {
    if (i === colors.length - 1) { const ws = [...w, left]; out.push([0, 1, 2].map((ch) => ws.reduce((s, wj, j) => s + wj * colors[j]![ch]!, 0) / n) as Rgb); return; }
    for (let k = 0; k <= left; k++) rec(i + 1, left - k, [...w, k]);
  };
  if (colors.length) rec(0, n, []);
  return out;
}

/** Share of the background that shows through the scrim for an intensity of 0…100. */
export const revealFor = (intensity: number, safe: number) => Math.max(0, Math.min(1, intensity / 100)) * safe;

/* ---- which renderer the app background is using (shown in Settings; set by the background layer) ---- */
let current: RendererKind | null = null;
const listeners = new Set<() => void>();
export const bgRenderer = {
  get: () => current,
  set(r: RendererKind | null) { if (r !== current) { current = r; listeners.forEach((l) => l()); } },
  subscribe(l: () => void) { listeners.add(l); return () => { listeners.delete(l); }; },
};
