#!/usr/bin/env node
/**
 * Builds the generated parts of apps/claude-artifact/index.html (single-file artifact):
 *  1. OF-DEVICES: packages/core's device parsers + hostScan, bundled by esbuild into an IIFE (`window.OFDev`).
 *  2. OF-PALETTES: the 10 theme-factory palettes as light/dark token sets, derived in OKLCH, every text pair ≥ 4.5:1.
 * `--check` rebuilds in memory and fails if the file is stale or any contrast pair fails.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HTML = path.join(ROOT, "apps/claude-artifact/index.html");
const ENTRY = path.join(ROOT, "apps/claude-artifact/devices-entry.ts");
const ESBUILD = path.join(ROOT, "apps/web/node_modules/.bin/esbuild");
const check = process.argv.includes("--check");
const fail = (m) => { console.error(`build-artifact: ${m}`); process.exit(1); };

/* ---------------- colour maths (sRGB ↔ OKLab/OKLCH, WCAG contrast) ---------------- */
const hex2rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const delin = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
function rgb2oklch([r, g, b]) {
  [r, g, b] = [r, g, b].map(lin);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b), m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b), s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return [L, Math.hypot(A, B), ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360];
}
function oklch2rgb([L, C, H]) {
  const A = C * Math.cos((H * Math.PI) / 180), B = C * Math.sin((H * Math.PI) / 180);
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3, m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3, s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
}
const inGamut = (rgb) => rgb.every((c) => c >= -1e-4 && c <= 1 + 1e-4);
/** OKLCH → hex, reducing chroma until it fits sRGB. */
function hex([L, C, H]) {
  let c = C, rgb = oklch2rgb([L, c, H]);
  while (!inGamut(rgb) && c > 0) { c = Math.max(0, c - 0.002); rgb = oklch2rgb([L, c, H]); }
  return "#" + rgb.map((x) => Math.round(Math.min(1, Math.max(0, delin(Math.min(1, Math.max(0, x))))) * 255).toString(16).padStart(2, "0")).join("");
}
const lum = (h) => { const [r, g, b] = hex2rgb(h).map(lin); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
export const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
/** Move L (darker in light mode, lighter in dark mode) until `fg` reaches `min` against every background. */
function reach(lch, bgs, min, dir) {
  let [L, C, H] = lch;
  for (let i = 0; i < 200 && bgs.some((b) => contrast(hex([L, C, H]), b) < min); i++) L = Math.min(0.99, Math.max(0.01, L + dir * 0.005));
  return hex([L, C, H]);
}

/* ---------------- the theme-factory palettes (primary accent + base colour, from each theme file) ---------------- */
export const PALETTES = [
  { id: "ocean", name: "Ocean Depths", accent: "#2d8b8b", base: "#1a2332", swatch: ["#1a2332", "#2d8b8b", "#a8dadc", "#f1faee"] },
  { id: "sunset", name: "Sunset Boulevard", accent: "#e76f51", base: "#264653", swatch: ["#e76f51", "#f4a261", "#e9c46a", "#264653"] },
  { id: "forest", name: "Forest Canopy", accent: "#2d4a2b", accentDark: "#a4ac86", base: "#2d4a2b", swatch: ["#2d4a2b", "#7d8471", "#a4ac86", "#faf9f6"] },
  { id: "minimal", name: "Modern Minimalist", accent: "#36454f", accentDark: "#d3d3d3", base: "#36454f", swatch: ["#36454f", "#708090", "#d3d3d3", "#ffffff"] },
  { id: "golden", name: "Golden Hour", accent: "#f4a900", base: "#4a403a", swatch: ["#f4a900", "#c1666b", "#d4b896", "#4a403a"] },
  { id: "arctic", name: "Arctic Frost", accent: "#4a6fa5", base: "#d4e4f7", swatch: ["#d4e4f7", "#4a6fa5", "#c0c0c0", "#fafafa"] },
  { id: "rose", name: "Desert Rose", accent: "#b87d6d", base: "#5d2e46", swatch: ["#d4a5a5", "#b87d6d", "#e8d5c4", "#5d2e46"] },
  { id: "tech", name: "Tech Innovation", accent: "#0066ff", accentDark: "#00ffff", base: "#1e1e1e", swatch: ["#0066ff", "#00ffff", "#1e1e1e", "#ffffff"] },
  { id: "botanical", name: "Botanical Garden", accent: "#4a7c59", accentDark: "#f9a620", base: "#4a7c59", swatch: ["#4a7c59", "#f9a620", "#b7472a", "#f5f3ed"] },
  { id: "galaxy", name: "Midnight Galaxy", accent: "#4a4e8f", accentDark: "#a490c2", base: "#2b1e3e", swatch: ["#2b1e3e", "#4a4e8f", "#a490c2", "#e6e6fa"] },
];

/** Derive the full token set for one palette; returns { css, pairs } where pairs are the contrast checks. */
export function derive(p) {
  const [, bc, bh] = rgb2oklch(hex2rgb(p.base));
  const tint = Math.min(0.03, bc * 0.5 + 0.006); // gentle tint of the neutrals toward the theme's base hue
  const light = { bg: hex([0.975, tint * 0.6, bh]), surface: hex([0.997, tint * 0.25, bh]), elev: hex([0.952, tint * 0.8, bh]), line: hex([0.895, tint, bh]), ink: hex([0.2, tint, bh]), muted: hex([0.47, tint * 1.2, bh]) };
  const dark = { bg: hex([0.155, tint * 1.1, bh]), surface: hex([0.195, tint * 1.1, bh]), elev: hex([0.235, tint * 1.1, bh]), line: hex([0.31, tint * 1.1, bh]), ink: hex([0.93, tint * 0.5, bh]), muted: hex([0.73, tint * 0.8, bh]) };
  const aL = rgb2oklch(hex2rgb(p.accent)), aD = rgb2oklch(hex2rgb(p.accentDark ?? p.accent));
  light.acc = reach(aL, [light.bg, light.surface, light.elev], 4.6, -1);
  dark.acc = reach(aD, [dark.bg, dark.surface, dark.elev], 4.6, +1);
  light.accfg = contrast(light.acc, "#ffffff") >= 4.6 ? "#ffffff" : hex([0.16, 0.02, aL[2]]);
  dark.accfg = contrast(dark.acc, hex([0.14, 0.02, aD[2]])) >= 4.6 ? hex([0.14, 0.02, aD[2]]) : "#ffffff";
  light.muted = reach(rgb2oklch(hex2rgb(light.muted)), [light.bg, light.surface, light.elev], 4.6, -1);
  dark.muted = reach(rgb2oklch(hex2rgb(dark.muted)), [dark.bg, dark.surface, dark.elev], 4.6, +1);
  // status colours keep their hue but must still read on the tinted surfaces
  for (const [k, l, d] of [["teal", "#0b7268", "#4fe0c8"], ["bad", "#c0262d", "#ff8f8f"], ["warn", "#8a5300", "#ffcf5c"]]) {
    light[k] = reach(rgb2oklch(hex2rgb(l)), [light.bg, light.surface, light.elev], 4.6, -1);
    dark[k] = reach(rgb2oklch(hex2rgb(d)), [dark.bg, dark.surface, dark.elev], 4.6, +1);
  }
  const rgbA = (h, a) => `rgb(${hex2rgb(h).map((x) => Math.round(x * 255)).join(" ")}/${a})`;
  light.soft = rgbA(light.acc, 0.09); dark.soft = rgbA(dark.acc, 0.16);
  const keys = ["bg", "surface", "elev", "line", "ink", "muted", "acc", "accfg", "soft", "teal", "bad", "warn"];
  const css = `:root[data-pal=${p.id}]{${keys.map((k) => `--${k}:light-dark(${light[k]},${dark[k]})`).join(";")}}`;
  const pairs = [];
  for (const [mode, t] of [["light", light], ["dark", dark]]) {
    for (const fg of ["ink", "muted", "acc", "teal", "bad", "warn"]) for (const bg of ["bg", "surface", "elev"]) pairs.push({ id: p.id, mode, fg, bg, ratio: contrast(t[fg], t[bg]) });
    pairs.push({ id: p.id, mode, fg: "accfg", bg: "acc", ratio: contrast(t.accfg, t.acc) });
  }
  return { css, pairs, light, dark };
}

function palettesBlock() {
  const out = PALETTES.map(derive);
  const bad = out.flatMap((o) => o.pairs).filter((x) => x.ratio < 4.5);
  if (bad.length) fail(`contrast below 4.5:1 →\n${bad.map((b) => `  ${b.id} ${b.mode} ${b.fg} on ${b.bg}: ${b.ratio.toFixed(2)}`).join("\n")}`);
  const meta = PALETTES.map(({ id, name, swatch }) => ({ id, name, swatch }));
  return `${out.map((o) => o.css).join("\n")}\n/*OF-PALETTE-META ${JSON.stringify(meta)} */`;
}

function devicesBlock() {
  if (!fs.existsSync(ESBUILD)) fail(`esbuild not found at ${ESBUILD} (run pnpm install)`);
  const js = execFileSync(ESBUILD, [ENTRY, "--bundle", "--format=iife", "--global-name=OFDev", "--minify", "--target=es2022", "--legal-comments=none", "--charset=utf8"], { encoding: "utf8", maxBuffer: 32 << 20 });
  if (/<\/script/i.test(js)) fail("bundle contains </script");
  return js.trim();
}

const between = (src, begin, end, body) => {
  const i = src.indexOf(begin), j = src.indexOf(end);
  if (i < 0 || j < i) fail(`markers ${begin} … ${end} missing in index.html`);
  return src.slice(0, i + begin.length) + "\n" + body + "\n" + src.slice(j);
};

if (import.meta.url === `file://${process.argv[1]}`) {
  const src = fs.readFileSync(HTML, "utf8");
  let next = between(src, "/*OF-PALETTES-BEGIN*/", "/*OF-PALETTES-END*/", palettesBlock());
  next = between(next, "/*OF-DEVICES-BEGIN*/", "/*OF-DEVICES-END*/", devicesBlock());
  if (check) {
    if (next !== src) fail("apps/claude-artifact/index.html is stale: run node scripts/build-artifact.mjs");
    console.log(`build-artifact: up to date (${(Buffer.byteLength(src) / 1024).toFixed(1)} KB; ${PALETTES.length} palettes pass 4.5:1)`);
  } else {
    fs.writeFileSync(HTML, next);
    console.log(`build-artifact: wrote ${path.relative(ROOT, HTML)} (${(Buffer.byteLength(next) / 1024).toFixed(1)} KB)`);
  }
}
