#!/usr/bin/env node
/**
 * Build step for the Computer use page: puts the Alpine image of the pinned unkernel release into public/unkernel/
 * (gitignored), so the web deploy and the desktop app serve it from their own origin (GitHub release assets send no CORS
 * headers, so a browser cannot read them directly). The file is checked against the release's size and SHA-256 and the
 * build fails loudly on any mismatch; a verified file already present is kept (no download).
 *
 * It also copies unkernel's licence files and third-party notices next to the image, so they ship with the app.
 *
 * Usage: node scripts/fetch-unkernel-distro.mjs            (from apps/web; `build:ui` runs it)
 *        UNKERNEL_DISTRO_DIR=… to download into another folder (tests).
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { DISTROS, RELEASE_BASE, UNKERNEL_SOURCE, UNKERNEL_VERSION } from "./unkernel-distros.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = process.env.UNKERNEL_DISTRO_DIR ? path.resolve(process.env.UNKERNEL_DISTRO_DIR) : path.resolve(here, "../public/unkernel");

export const sha256File = (file) => new Promise((resolve, reject) => {
  const h = crypto.createHash("sha256");
  fs.createReadStream(file).on("data", (c) => h.update(c)).on("error", reject).on("end", () => resolve(h.digest("hex")));
});

/** null when `file` is the expected image, else what is wrong with it. */
export async function verify(file, want) {
  if (!fs.existsSync(file)) return "missing";
  const size = fs.statSync(file).size;
  if (size !== want.size) return `size ${size}, expected ${want.size}`;
  const sum = await sha256File(file);
  return sum === want.sha256 ? null : `sha256 ${sum}, expected ${want.sha256}`;
}

async function download(url, to) {
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok || !res.body) throw new Error(`GET ${url}: HTTP ${res.status}`);
  const tmp = `${to}.part`;
  const out = fs.createWriteStream(tmp);
  const reader = res.body.getReader();
  try {
    for (;;) { const { value, done } = await reader.read(); if (done) break; if (!out.write(value)) await new Promise((r) => out.once("drain", r)); }
  } finally { await new Promise((r) => out.end(r)); }
  fs.renameSync(tmp, to);
}

function copyNotices() {
  const require = createRequire(import.meta.url);
  const pkgDir = path.dirname(require.resolve("unkernel/package.json"));
  const version = JSON.parse(fs.readFileSync(path.join(pkgDir, "package.json"), "utf8")).version;
  if (version !== UNKERNEL_VERSION) throw new Error(`node_modules has unkernel ${version}, but the pinned release is ${UNKERNEL_VERSION}: update scripts/unkernel-distros.mjs (sizes and hashes from the new release's distros.json) together with the dependency`);
  for (const [from, to] of [["LICENSE", "LICENSE-GPL-2.0.txt"], ["LICENSE-MIT", "LICENSE-MIT.txt"], ["THIRD-PARTY.md", "THIRD-PARTY.md"]]) fs.copyFileSync(path.join(pkgDir, from), path.join(outDir, to));
  fs.writeFileSync(path.join(outDir, "NOTICE.txt"), [
    "OmniForge RE: Computer use (unkernel)",
    "",
    `unkernel ${UNKERNEL_VERSION} (npm package "unkernel"), licence "MIT AND GPL-2.0-only":`,
    "  - the JavaScript SDK is MIT (LICENSE-MIT.txt);",
    "  - unkernel.wasm holds a Linux kernel (Linux 7.3.8 with unkernel's patches) and a base system (BusyBox, GPL-2.0,",
    "    and unkernel's own tools): GPL-2.0 (LICENSE-GPL-2.0.txt). It runs as a separate program inside the page.",
    "  - virgl.wasm and kwvk-naga.wasm (guest GL and Vulkan, loaded only when used) are listed in THIRD-PARTY.md.",
    `Corresponding source for this exact version: ${UNKERNEL_SOURCE}`,
    "",
    `alpine.erofs (${DISTROS.alpine.image}, sha256 ${DISTROS.alpine.sha256}) is the Alpine Linux image of that release:`,
    `${RELEASE_BASE}/${DISTROS.alpine.file}. Its packages keep their own licences (Alpine: https://alpinelinux.org/,`,
    "package sources at https://gitlab.alpinelinux.org/alpine/aports).",
    "",
  ].join("\n"));
}

async function main() {
  fs.mkdirSync(outDir, { recursive: true });
  const want = DISTROS.alpine;
  const file = path.join(outDir, want.file);
  const before = await verify(file, want);
  if (before === null) console.log(`✓ ${want.file} present and verified (${want.size} bytes, sha256 ${want.sha256.slice(0, 12)}…)`);
  else {
    if (before !== "missing") console.warn(`! ${want.file} in ${outDir} is not the pinned image (${before}); downloading it again`);
    const url = `${RELEASE_BASE}/${want.file}`;
    console.log(`▶ downloading ${url}`);
    await download(url, file);
    const after = await verify(file, want);
    if (after !== null) { fs.rmSync(file, { force: true }); throw new Error(`${want.file} from ${url} does not match the pinned release: ${after}. Refusing to ship it.`); }
    console.log(`✓ ${want.file} downloaded and verified (${want.size} bytes, sha256 ${want.sha256})`);
  }
  copyNotices();
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => { console.error(`✗ fetch-unkernel-distro: ${e.message}`); process.exit(1); });
}
