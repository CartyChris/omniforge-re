#!/usr/bin/env node
/**
 * Pins every file the Launch section can download: address, size and SHA-256, written to packages/core/src/launch/engines.generated.ts.
 * The app refuses a file whose hash differs, so a changed or tampered CDN copy never runs. Nothing here is bundled with the app.
 *   node scripts/launch-engines.mjs          download everything once and rewrite the file
 *   node scripts/launch-engines.mjs --check  download again and fail on any difference
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { inflateRawSync } from "node:zlib";

const OUT = new URL("../packages/core/src/launch/engines.generated.ts", import.meta.url);
const NPM = (pkg, file) => `https://cdn.jsdelivr.net/npm/${pkg}/${file}`;
const V86 = "0.5.530", V86_COMMIT = "02983caf881d0f6b45552d112bf71487185ec33f", MIKEOS = "685306a87ddf1a41c069ec7670d24c7d2023ff20";
const EJS = "4.2.3", RAE = "v1.22.2-1", BOXED = "https://github.com/danoon2/Boxedwine/releases/download/26.1.1/Boxedwine-26R2-Web.zip";

const EJS_CORES = "81 a5200 beetle_vb cap32 crocods desmume2015 fbalpha2012_cps1 fbalpha2012_cps2 fbneo fceumm fuse gambatte gearcoleco genesis_plus_gx handy mame2003_plus mednafen_ngp mednafen_pce mednafen_pcfx mednafen_wswan melonds mgba mupen64plus_next nestopia opera parallel_n64 pcsx_rearmed picodrive prboom prosystem puae smsplus snes9x stella2014 vice_x64 vice_x128 vice_xpet vice_xplus4 vice_xvic virtualjaguar yabause".split(" ");
const RAE_CORES = "2048 anarch arduous bk chailove craft dice ecwolf freechaf galaksija gme gong gw jaxe jumpnbump lowresnx lutro minivmac mrboom mu nxengine o2em pocketcdg quasi88 retro8 squirreljme theodore tic80 tyrquake uw8 uzem vaporspec vecx vitaquake2 wasm4 x1 xrick".split(" ");

/** name -> url. A name starting with "?" may be missing upstream (the core is then left out). */
const files = {
  "v86/libv86.js": NPM(`v86@${V86}`, "build/libv86.js"), "v86/v86.wasm": NPM(`v86@${V86}`, "build/v86.wasm"),
  "v86/seabios.bin": `https://cdn.jsdelivr.net/gh/copy/v86@${V86_COMMIT}/bios/seabios.bin`, "v86/vgabios.bin": `https://cdn.jsdelivr.net/gh/copy/v86@${V86_COMMIT}/bios/vgabios.bin`,
  "ruffle/ruffle.js": NPM("@ruffle-rs/ruffle@0.8.0", "ruffle.js"), "ruffle/ruffle_web_bg.QDRSAAAZ.wasm": NPM("@ruffle-rs/ruffle@0.8.0", "ruffle_web_bg.QDRSAAAZ.wasm"),
  ...Object.fromEntries(["emulators.js", "wdosbox.js", "wdosbox.wasm", "wdosbox-x.js", "wdosbox-x.wasm", "wlibzip.js", "wlibzip.wasm"].map((f) => [`dos/${f}`, NPM("emulators@8.5.3", `dist/${f}`)])),
  ...Object.fromEntries(["loader.js", "version.json", "emulator.css", "compression/extract7z.js", "compression/extractzip.js", "compression/libunrar.js", "compression/libunrar.wasm", ...["emulator", "nipplejs", "shaders", "storage", "gamepad", "GameManager", "socket.io.min", "compression"].map((f) => `src/${f}.js`)].map((f) => [`ejs/${f}`, NPM(`@emulatorjs/emulatorjs@${EJS}`, `data/${f}`)])),
  ...Object.fromEntries(EJS_CORES.flatMap((c) => [[`?ejs/cores/${c}-legacy-wasm.data`, NPM(`@emulatorjs/core-${c}@${EJS}`, `${c}-legacy-wasm.data`)], [`?ejs/cores/reports/${c}.json`, NPM(`@emulatorjs/core-${c}@${EJS}`, `reports/${c}.json`)]])),
  "nostalgist/nostalgist.umd.js": NPM("nostalgist@0.23.0", "dist/nostalgist.umd.js"),
  ...Object.fromEntries(RAE_CORES.map((c) => [`?rae/${c}.zip`, `https://cdn.jsdelivr.net/gh/arianrhodsandlot/retroarch-emscripten-build@${RAE}/retroarch/${c}_libretro.zip`])),
  "media/mikeos.flp": `https://raw.githubusercontent.com/mig-hub/mikeOS/${MIKEOS}/disk_images/mikeos.flp`,
};

const sha = (b) => createHash("sha256").update(b).digest("hex");
async function get(url) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url);
      if (r.status === 403 || r.status === 404) return null;
      if (!r.ok) throw new Error(`${r.status}`);
      return Buffer.from(await r.arrayBuffer());
    } catch (e) { if (i === 3) throw new Error(`${url}: ${e.message}`); await new Promise((f) => setTimeout(f, 800 * 2 ** i)); }
  }
}

/** Boxedwine is one 118 MB release archive. Only the entries the app needs are fetched, by byte range, so pin where each one is. */
function boxedwine(zip) {
  const want = { "st-jit/boxedwine.js": 1, "st-jit/boxedwine.wasm": 1, "st-jit/boxedwine-shell.js": 1, "st-jit/fsfs.js": 1, "st-jit/boxedwine.css": 1, "data/TinyCore15Wine11.0-web.zip": 1 };
  const out = {}; let p = zip.lastIndexOf(Buffer.from("PK\x05\x06")); const n = zip.readUInt16LE(p + 10); p = zip.readUInt32LE(p + 16);
  for (let i = 0; i < n; i++) {
    const method = zip.readUInt16LE(p + 10), csize = zip.readUInt32LE(p + 20), size = zip.readUInt32LE(p + 24), nl = zip.readUInt16LE(p + 28), xl = zip.readUInt16LE(p + 30), cl = zip.readUInt16LE(p + 32), at = zip.readUInt32LE(p + 42);
    const name = zip.toString("utf8", p + 46, p + 46 + nl).replace(/^[^/]+\/www\//, ""); p += 46 + nl + xl + cl;
    if (!want[name]) continue;
    const start = at + 30 + zip.readUInt16LE(at + 26) + zip.readUInt16LE(at + 28); const raw = zip.subarray(start, start + csize); const data = method === 8 ? inflateRawSync(raw) : raw;
    if (data.length !== size) throw new Error(`${name}: bad size`);
    out[`wine/${name.split("/").pop()}`] = { size, sha256: sha(data), range: [start, csize], deflate: method === 8 };
  }
  if (Object.keys(out).length !== Object.keys(want).length) throw new Error("Boxedwine: an expected file is missing");
  return { url: BOXED, size: zip.length, sha256: sha(zip), files: out };
}

const entries = Object.entries(files); const pinned = {}; const missing = [];
await Promise.all(Array.from({ length: 12 }, async () => {
  for (let e; (e = entries.shift()); ) {
    const [key, url] = e; const name = key.replace(/^\?/, ""); const b = await get(url);
    if (!b) { if (key[0] !== "?") throw new Error(`${url}: missing`); missing.push(name); continue; }
    pinned[name] = { url, size: b.length, sha256: sha(b) };
  }
}));
// EmulatorJS loads the WebGL 1 ("legacy") build of a core unless the core's own report asks for WebGL 2: pin that build as well for those
for (const name of Object.keys(pinned).filter((n) => n.startsWith("ejs/cores/reports/"))) {
  const c = name.slice(18, -5); const report = JSON.parse((await get(pinned[name].url)).toString()); if (!report.options?.defaultWebGL2) continue;
  const url = NPM(`@emulatorjs/core-${c}@${EJS}`, `${c}-wasm.data`); const b = await get(url); if (b) pinned[`ejs/cores/${c}-wasm.data`] = { url, size: b.length, sha256: sha(b) };
}
const wine = boxedwine(process.env.BOXEDWINE_ZIP ? readFileSync(process.env.BOXEDWINE_ZIP) : await get(BOXED));
const text = `// Written by scripts/launch-engines.mjs. Do not edit: run the script instead.
export interface PinnedFile { url: string; size: number; sha256: string }
export const ENGINE_FILES: Record<string, PinnedFile> = {
${Object.keys(pinned).sort().map((k) => `  ${JSON.stringify(k)}: ${JSON.stringify(pinned[k]).replace(/"(url|size|sha256)":/g, "$1: ").replace(/,(size|sha256)/g, ", $1")},`).join("\n")}
};
/** Boxedwine's release archive. \`range\` is [first byte, stored length] of each entry inside it. */
export const BOXEDWINE = ${JSON.stringify(wine, null, 2).replace(/"(\w+)":/g, "$1:").replace(/\[\s+(\d+),\s+(\d+)\s+\]/g, "[$1, $2]")} as const;
`;
if (missing.length) console.log(`Not available upstream, left out: ${missing.join(", ")}`);
if (process.argv.includes("--check")) {
  if (readFileSync(OUT, "utf8") !== text) { console.error("engines.generated.ts differs from what is published. Look at why before running this script to update it."); process.exit(1); }
  console.log(`${Object.keys(pinned).length} engine files match their pinned hashes`);
} else { writeFileSync(OUT, text); console.log(`${Object.keys(pinned).length} files pinned`); }
