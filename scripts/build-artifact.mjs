#!/usr/bin/env node
/**
 * Builds the generated parts of apps/claude-artifact/index.html (single-file artifact):
 *  1. OF-DEVICES: packages/core's device parsers + hostScan, bundled by esbuild into an IIFE (`window.OFDev`).
 *  2. OF-PALETTES: the 10 theme-factory palettes as light/dark token sets, derived in OKLCH, every text pair ≥ 4.5:1.
 *  4. OF-COMPUTER: the web app's Computer use testing recipes (apps/web/src/lib/computer/recipes.ts) as `window.OFComputer`, and
 *     the unkernel version apps/web ships, so the artifact loads that exact SDK from cdn.jsdelivr.net when a machine is booted.
 *  3. OF-IMPORTMAP + OF-BG3D: the web app's background list, scrim maths (apps/web/src/lib/backgrounds.ts), glass presets and their
 *     proven opacity floor (apps/web/src/lib/glass.ts) and 3D scene engine
 *     (apps/web/src/components/fx/bg3d/engine.ts). `window.OFBg` holds the list and maths; `OFBg.engine()` loads three.js through
 *     the import map (cdn.jsdelivr.net, the exact version apps/web depends on) and only then runs the engine, so nothing 3D loads
 *     until a 3D background is chosen.
 * It also writes the portable single-file build (apps/claude-artifact/dist/omniforge-portable.html, or `--out <file>`): the same page
 * as a standalone document for file:// or any web server, with a web app manifest and icons inline. It never contains a key:
 * keys are typed into the page and kept in that browser's localStorage.
 * `--check` rebuilds in memory and fails if index.html is stale, any contrast pair fails, or the portable build fails its checks.
 * `--portable-only [--out <file>]` writes only the portable file (index.html untouched).
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import zlib from "node:zlib";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HTML = path.join(ROOT, "apps/claude-artifact/index.html");
const ENTRY = path.join(ROOT, "apps/claude-artifact/devices-entry.ts");
const WEB = path.join(ROOT, "apps/web");
export const PORTABLE_OUT = path.join(ROOT, "apps/claude-artifact/dist/omniforge-portable.html");
class BuildError extends Error {}
const fail = (m) => { throw new BuildError(`build-artifact: ${m}`); };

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


/* ---------------- esbuild (apps/web's copy) ---------------- */
const webRequire = createRequire(path.join(WEB, "package.json"));
function esbuild() {
  try { return webRequire("esbuild"); } catch { return fail("esbuild not found under apps/web (run pnpm install)"); }
}
const common = { bundle: true, minify: true, target: "es2022", legalComments: "none", charset: "utf8", write: false, logLevel: "silent" };
const noScriptClose = (js, what) => { if (/<\/script/i.test(js)) fail(`${what} bundle contains </script`); return js.trim(); };

async function devicesBlock() {
  const r = await esbuild().build({ ...common, entryPoints: [ENTRY], format: "iife", globalName: "OFDev" });
  return noScriptClose(r.outputFiles[0].text, "devices");
}

/* ---------------- 3D backgrounds: the web app's own sources ---------------- */
/** Exact versions apps/web depends on (the import map and the portable runtimes must match what the web app ships). */
function webDep(name) {
  const v = JSON.parse(fs.readFileSync(path.join(WEB, "package.json"), "utf8")).dependencies?.[name];
  if (!/^\d+\.\d+\.\d+$/.test(v ?? "")) fail(`apps/web must pin an exact ${name} version (found ${v})`);
  return v;
}
/** three's entry files for "three", "three/webgpu" and "three/tsl", read from its package.json exports (no .min.js is published). */
export function threeImports() {
  const version = webDep("three");
  const dir = path.join(WEB, "node_modules/three"); // three's exports hide ./package.json, so read it from apps/web's install directly
  if (!fs.existsSync(path.join(dir, "package.json"))) fail("three is not installed under apps/web (run pnpm install)");
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
  if (pkg.version !== version) fail(`installed three is ${pkg.version} but apps/web pins ${version} (run pnpm install)`);
  const file = (e) => (typeof e === "string" ? e : e?.import ?? e?.default);
  const map = { three: file(pkg.exports?.["."]), "three/webgpu": file(pkg.exports?.["./webgpu"]), "three/tsl": file(pkg.exports?.["./tsl"]) };
  for (const [k, f] of Object.entries(map)) if (!f || !fs.existsSync(path.join(dir, f))) fail(`three@${version} has no file for ${k}`);
  const cdn = `https://cdn.jsdelivr.net/npm/three@${version}/`;
  return { version, dir, cdn, imports: Object.fromEntries(Object.entries(map).map(([k, f]) => [k, cdn + f.replace(/^\.\//, "")])) };
}
function importMapBlock() {
  return `<script type="importmap">${JSON.stringify({ imports: threeImports().imports })}</script>`;
}
const WEB_SRC = path.join(WEB, "src");
/** themes.ts imports lib/storage (IndexedDB at module load) only for applyTheme, which the artifact never calls: give it a no-op stand-in. */
const storageStub = {
  name: "of-storage-stub",
  setup(b) {
    b.onResolve({ filter: /(^|\/)storage(\.ts)?$/ }, (a) => (a.importer.startsWith(WEB_SRC) ? { path: "storage", namespace: "of-stub" } : undefined));
    b.onLoad({ filter: /.*/, namespace: "of-stub" }, () => ({ contents: "export const ls={get:(k,d)=>d,set:()=>false,raw:()=>null,setRaw:()=>false};", loader: "js" }));
  },
};
/** `three` comes from the import map at run time: inside OFBg.engine() it is the module object `__ofThree`. three/webgpu and three/tsl stay dynamic imports. */
const threeFromScope = {
  name: "of-three-scope",
  setup(b) {
    b.onResolve({ filter: /^three$/ }, () => ({ path: "three", namespace: "of-three" }));
    b.onResolve({ filter: /^three\// }, (a) => ({ path: a.path, external: true }));
    b.onLoad({ filter: /.*/, namespace: "of-three" }, () => ({ contents: "module.exports=__ofThree;", loader: "js" }));
  },
};
async function bg3dBlock() {
  const tsconfig = path.join(WEB, "tsconfig.json");
  const lib = path.join(WEB_SRC, "lib/backgrounds.ts"), glass = path.join(WEB_SRC, "lib/glass.ts"), engine = path.join(WEB_SRC, "components/fx/bg3d/engine.ts");
  const eb = esbuild();
  const list = await eb.build({ ...common, tsconfig, format: "iife", globalName: "OFBg", plugins: [storageStub],
    stdin: { contents: `export { BACKGROUNDS, DEFAULT_BG_INTENSITY, REVEAL_MAX, drawPalette, safeReveal, revealFor, isThreeKind } from ${JSON.stringify(lib)};\nexport { GLASS_PRESETS, DEFAULT_GLASS_STRENGTH, glassVars, glassBlocked } from ${JSON.stringify(glass)};`, resolveDir: ROOT, loader: "ts" } });
  const eng = await eb.build({ ...common, tsconfig, format: "iife", globalName: "OFBgEngine", plugins: [storageStub, threeFromScope],
    stdin: { contents: `export { startBackground } from ${JSON.stringify(engine)};`, resolveDir: ROOT, loader: "ts" } });
  const a = noScriptClose(list.outputFiles[0].text, "background list"), e = noScriptClose(eng.outputFiles[0].text, "3D engine");
  if (/\bimport\s*\(\s*["'](?!three\/(webgpu|tsl)["'])/.test(e) || /\bimport\s*\(/.test(a)) fail("the background bundles may only import three/webgpu and three/tsl at run time");
  return `${a}\nOFBg.THREE=${JSON.stringify(threeImports().version)};\nOFBg.engine=async()=>{const __ofThree=await import("three");\n${e}\nreturn OFBgEngine};`;
}

/* ---------------- Computer use: the web app's testing recipes + the pinned unkernel release ---------------- */
/** unkernel's browser SDK on cdn.jsdelivr.net, at exactly the version apps/web ships (its build-time pin, scripts/unkernel-distros.mjs). */
export async function unkernelPin() {
  const { UNKERNEL_VERSION, UNKERNEL_SOURCE } = await import(pathToFileURL(path.join(WEB, "scripts/unkernel-distros.mjs")).href);
  const dep = JSON.parse(fs.readFileSync(path.join(WEB, "package.json"), "utf8")).dependencies?.unkernel;
  if (dep !== UNKERNEL_VERSION) fail(`apps/web depends on unkernel ${dep}, but scripts/unkernel-distros.mjs pins ${UNKERNEL_VERSION}`);
  return { version: UNKERNEL_VERSION, source: UNKERNEL_SOURCE, sdk: `https://cdn.jsdelivr.net/npm/unkernel@${UNKERNEL_VERSION}/dist/web.mjs` };
}
async function computerBlock() {
  const recipes = path.join(WEB_SRC, "lib/computer/recipes.ts");
  const r = await esbuild().build({ ...common, tsconfig: path.join(WEB, "tsconfig.json"), format: "iife", globalName: "OFComputer",
    stdin: { contents: `export { RECIPES, runRecipe, reportMarkdown, reportJson } from ${JSON.stringify(recipes)};`, resolveDir: ROOT, loader: "ts" } });
  const js = noScriptClose(r.outputFiles[0].text, "computer use");
  if (/\bimport\s*\(/.test(js)) fail("the recipes bundle must not import anything at run time");
  const pin = await unkernelPin();
  return `${js}\nOFComputer.UNKERNEL=${JSON.stringify(pin)};`;
}

/** The Launch tab: the web app's own launch code, and the isolated frame with its policy as a <meta> (a srcdoc frame has no headers of its own). */
async function launchBlock() {
  const { LAUNCH_POLICY } = await import("../apps/web/scripts/csp.mjs"); const policy = LAUNCH_POLICY.replace(/^sandbox [^;]*; /, ""); if (!policy.startsWith("default-src 'none'")) fail("the launch policy must start from nothing"); // <meta> cannot carry sandbox; the iframe attribute does
  const html = fs.readFileSync(path.join(WEB, "public/launch-frame.html"), "utf8"); if (!html.includes("<head>")) fail("launch-frame.html has no <head>");
  const frame = html.replace("<head>", () => `<head><meta http-equiv="Content-Security-Policy" content="${policy}">`);
  const stub = { name: "stub", setup(b) { // the library module also has a React hook and the web app's storage notice: neither exists here
    // only core's launch modules: its index would bring every analyser along (1 MB)
    b.onResolve({ filter: /^@omniforge\/core$/ }, () => ({ path: "core", namespace: "launch" }));
    b.onLoad({ filter: /.*/, namespace: "launch" }, () => { const dir = path.join(ROOT, "packages/core/src/launch"); return { resolveDir: dir, loader: "js", contents: fs.readdirSync(dir).filter((f) => f.endsWith(".ts")).map((f) => `export * from "./${f}";`).join("\n") }; });
    b.onResolve({ filter: /^(react|@\/lib\/storage)$/ }, (a) => ({ path: a.path, namespace: "stub" }));
    b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({ contents: "export const useEffect=()=>{},useState=(v)=>[v,()=>{}],reportStorageProblem=()=>{};", loader: "js" })); } };
  const r = await esbuild().build({ ...common, tsconfig: path.join(WEB, "tsconfig.json"), format: "iife", globalName: "OFLaunch", entryPoints: [path.join(ROOT, "apps/claude-artifact/launch-entry.ts")], plugins: [...(common.plugins ?? []), stub] });
  if (r.outputFiles[0].text.length > 200_000) fail(`the launch code is ${r.outputFiles[0].text.length} bytes: something large was imported by accident`);
  return noScriptClose(`var OF_LAUNCH_FRAME=${JSON.stringify(frame).replaceAll("<", "\\u003c")};\n${r.outputFiles[0].text}`, "launch");
}

const between = (src, begin, end, body) => {
  const i = src.indexOf(begin), j = src.indexOf(end);
  if (i < 0 || j < i) fail(`markers ${begin} … ${end} missing in index.html`);
  return src.slice(0, i + begin.length) + "\n" + body + "\n" + src.slice(j);
};

/** index.html with every generated block rebuilt from its sources. */
export async function buildIndex(src = fs.readFileSync(HTML, "utf8")) {
  let next = between(src, "/*OF-PALETTES-BEGIN*/", "/*OF-PALETTES-END*/", palettesBlock());
  next = between(next, "/*OF-DEVICES-BEGIN*/", "/*OF-DEVICES-END*/", await devicesBlock());
  next = between(next, "<!--OF-IMPORTMAP-BEGIN-->", "<!--OF-IMPORTMAP-END-->", importMapBlock());
  next = between(next, "/*OF-BG3D-BEGIN*/", "/*OF-BG3D-END*/", await bg3dBlock());
  next = between(next, "/*OF-COMPUTER-BEGIN*/", "/*OF-COMPUTER-END*/", await computerBlock());
  next = between(next, "/*OF-LAUNCH-BEGIN*/", "/*OF-LAUNCH-END*/", await launchBlock());
  return next;
}

/* ---------------- portable single file ---------------- */
/** A small opaque PNG of the OmniForge mark (dark tile, faint outer hexagon, violet inner hexagon), drawn with 4×4 supersampling. */
export function iconPng(size) {
  const outer = [[16, 2], [28, 9], [28, 23], [16, 30], [4, 23], [4, 9]], inner = [[16, 9], [22, 12.5], [22, 19.5], [16, 23], [10, 19.5], [10, 12.5]];
  const inside = (pts, x, y) => { let c = false; for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) { const [xi, yi] = pts[i], [xj, yj] = pts[j]; if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c; } return c; };
  const segDist = (x, y, [ax, ay], [bx, by]) => { const dx = bx - ax, dy = by - ay; const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy))); return Math.hypot(x - ax - t * dx, y - ay - t * dy); };
  const edge = (x, y) => Math.min(...outer.map((p, i) => segDist(x, y, p, outer[(i + 1) % outer.length])));
  const BG = [15, 18, 25], RIM = [232, 234, 240], ACC = [139, 123, 255], SS = 4, PAD = 0.72; // the mark fills 72% (inside the maskable safe zone)
  const rows = [];
  for (let py = 0; py < size; py++) {
    const row = Buffer.alloc(1 + size * 3); // filter byte 0, then RGB
    for (let px = 0; px < size; px++) {
      const acc = [0, 0, 0];
      for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) {
        const x = ((px + (sx + 0.5) / SS) / size - 0.5) * 32 / PAD + 16, y = ((py + (sy + 0.5) / SS) / size - 0.5) * 32 / PAD + 16;
        let c = BG;
        if (edge(x, y) <= 1) c = BG.map((v, i) => v + (RIM[i] - v) * 0.55);
        if (inside(inner, x, y)) c = ACC;
        for (let i = 0; i < 3; i++) acc[i] += c[i];
      }
      for (let i = 0; i < 3; i++) row[1 + px * 3 + i] = Math.round(acc[i] / (SS * SS));
    }
    rows.push(row);
  }
  const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 2; // 8-bit RGB
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(Buffer.concat(rows), { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}
/** API keys look like these; the portable file must contain none (keys are only ever typed into the page). */
export const KEY_PATTERNS = [/sk-ant-[A-Za-z0-9_-]{20,}/, /\bsk-(?:proj-|or-v1-)?[A-Za-z0-9_-]{20,}/, /AIza[0-9A-Za-z_-]{30,}/];
const SUCRASE = "3.35.0"; // TypeScript in the Run tab (the artifact ships its own copy under rt/; the portable file loads this one)

/** The standalone document: doctype, PWA metadata and icons inline, CDN runtimes for the Run tab. Same page and code otherwise. */
export function portableFrom(index) {
  const png = (n) => `data:image/png;base64,${iconPng(n).toString("base64")}`;
  const manifest = { name: "OmniForge RE", short_name: "OmniForge", description: "Reverse-engineering workbench in one file. Bring your own model key.", display: "standalone", background_color: "#0f1219", theme_color: "#0f1219", icons: [{ src: png(192), sizes: "192x192", type: "image/png", purpose: "any" }, { src: png(512), sizes: "512x512", type: "image/png", purpose: "any maskable" }] };
  const rt = { pyodide: `https://cdn.jsdelivr.net/npm/pyodide@${webDep("pyodide")}/`, pyStdlib: "python_stdlib.zip", sqljs: `https://cdn.jsdelivr.net/npm/sql.js@${webDep("sql.js")}/dist/`, sucraseEsm: `https://cdn.jsdelivr.net/npm/sucrase@${SUCRASE}/+esm`, unkernel: "" };
  const head = [
    `<meta name="theme-color" content="#0f1219">`,
    `<meta name="mobile-web-app-capable" content="yes">`,
    `<meta name="apple-mobile-web-app-capable" content="yes">`,
    `<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">`,
    `<meta name="apple-mobile-web-app-title" content="OmniForge">`,
    `<link rel="icon" type="image/png" href="${png(64)}">`,
    `<link rel="apple-touch-icon" sizes="180x180" href="${png(180)}">`,
    `<link rel="manifest" href="data:application/manifest+json,${encodeURIComponent(JSON.stringify(manifest))}">`,
    `<script>window.OF_PORTABLE=true;window.OF_RT=${JSON.stringify(rt)};</script>`,
  ].join("\n");
  const title = "<title>OmniForge RE Claude</title>";
  if (!index.includes(title)) fail("index.html lost its <title>");
  const out = `<!doctype html>\n<html lang="en">\n${index.replace(title, `<title>OmniForge RE (portable)</title>\n${head}`)}`;
  const charsetAt = out.search(/<meta charset="utf-8">/i);
  if (charsetAt < 0 || charsetAt > 1000) fail("the portable file must declare UTF-8 in its first 1024 bytes");
  for (const re of KEY_PATTERNS) if (re.test(out)) fail(`the portable file contains something that looks like an API key (${re})`);
  return out;
}

export async function buildPortable() { return portableFrom(await buildIndex()); }

const kb = (s) => `${(Buffer.byteLength(s) / 1024).toFixed(1)} KB`;
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const check = process.argv.includes("--check");
    const oi = process.argv.indexOf("--out"); const out = oi > 0 ? path.resolve(process.argv[oi + 1] ?? fail("--out needs a file")) : PORTABLE_OUT;
    const src = fs.readFileSync(HTML, "utf8");
    const next = await buildIndex(src);
    const portable = portableFrom(next);
    if (process.argv.includes("--portable-only")) { // tests and the web build: write only the portable file, never index.html
      fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, portable);
      console.log(`build-artifact: wrote ${path.relative(ROOT, out) || out} (${kb(portable)})`);
    } else if (check) {
      if (next !== src) fail("apps/claude-artifact/index.html is stale: run node scripts/build-artifact.mjs");
      console.log(`build-artifact: up to date (${kb(src)}; ${PALETTES.length} palettes pass 4.5:1; three@${threeImports().version}; portable build ${kb(portable)}, no key-like strings)`);
    } else {
      fs.writeFileSync(HTML, next);
      fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, portable);
      console.log(`build-artifact: wrote ${path.relative(ROOT, HTML)} (${kb(next)}) and ${path.relative(ROOT, out)} (${kb(portable)})`);
    }
  } catch (e) {
    console.error(e instanceof BuildError ? e.message : e); process.exit(1);
  }
}
