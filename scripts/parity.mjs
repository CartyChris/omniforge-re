#!/usr/bin/env node
/**
 * Feature parity between the three versions. The macOS app runs the web build, so the check is web nav ↔ Claude artifact:
 *  - every web section (apps/web/src/nav.ts) has an entry in docs/parity.json, pointing at an artifact tab or saying why not;
 *  - every tab the artifact has is listed and referenced by at least one section;
 *  - every referenced tab exists in apps/claude-artifact/index.html (entries marked optional may point at a tab not yet built);
 *  - the one-file edition (omniforge-full.html) is still packed from the web build itself, which is why it needs no list of its own;
 *  - the artifact offers every background the web app offers (by id), once the artifact's list is generated from the web's.
 * Exits 1 with a list of gaps.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const nav = [...read("apps/web/src/nav.ts").matchAll(/\{\s*id:\s*"([^"]+)",\s*to:/g)].map((m) => m[1]);
const html = read("apps/claude-artifact/index.html");
const tabs = [...html.matchAll(/role="tab"\s+id="(t-[^"]+)"/g)].map((m) => m[1]);
const spec = JSON.parse(read("docs/parity.json"));
const gaps = [];
if (!nav.length) gaps.push("could not read any section from apps/web/src/nav.ts");
if (!tabs.length) gaps.push("could not read any tab from apps/claude-artifact/index.html");
for (const id of nav) {
  const e = spec.sections[id];
  if (!e) { gaps.push(`web section "${id}" has no entry in docs/parity.json`); continue; }
  if (e.artifact === null) { if (!e.why) gaps.push(`"${id}" is web-only but gives no reason`); continue; }
  if (e.artifact === "settings-panel") continue;
  if (!tabs.includes(e.artifact) && !e.optional) gaps.push(`"${id}" points at artifact tab "${e.artifact}", which does not exist`);
}
for (const id of Object.keys(spec.sections)) if (!nav.includes(id)) gaps.push(`docs/parity.json lists "${id}", which is not a web section any more`);
const referenced = new Set(Object.values(spec.sections).map((e) => e.artifact));
for (const t of tabs) {
  if (!spec.artifactTabs.includes(t)) gaps.push(`artifact tab "${t}" is not listed in docs/parity.json artifactTabs`);
  if (!referenced.has(t)) gaps.push(`artifact tab "${t}" is not mapped from any web section`);
}
for (const t of spec.artifactTabs) if (!tabs.includes(t)) gaps.push(`docs/parity.json lists artifact tab "${t}", which does not exist`);
// backgrounds: web ids vs the ids the artifact's background picker offers
const webBg = [...read("apps/web/src/lib/backgrounds.ts").matchAll(/\{\s*id:\s*"([a-z0-9-]+)",\s*label:/g)].map((m) => m[1]);
const sel = html.match(/<select id="bgSel"[^>]*>([\s\S]*?)<\/select>/);
const artBg = sel ? [...sel[1].matchAll(/value="([^"]*)"/g)].map((m) => m[1] || "none") : null;
const generatedBg = /OF-BG3D/.test(html);
if (generatedBg) { /* the artifact builds its list from the web's BACKGROUNDS (scripts/build-artifact.mjs --check guards staleness) */ }
else if (artBg) { const missing = webBg.filter((b) => !artBg.includes(b)); if (missing.length) gaps.push(`artifact background picker lacks: ${missing.join(", ")}`); }
if (!spec.oneFile?.note) gaps.push("docs/parity.json says nothing about the one-file edition");
else if (!read("apps/web/scripts/one-file.mjs").includes(`"${spec.oneFile.file}"`) || !/closeBundle[\s\S]*packDist\(dir,/.test(read("apps/web/vite.config.ts"))) gaps.push(`${spec.oneFile.file} is not packed from the web build any more, so its sections need checking`);
const mapped = nav.filter((id) => spec.sections[id]?.artifact).length;
if (gaps.length) { console.error(`parity: ${gaps.length} gap(s)\n - ${gaps.join("\n - ")}`); process.exit(1); }
console.log(`parity: ${nav.length} web sections (${mapped} in the artifact, ${nav.length - mapped} web/desktop-only with reasons), ${tabs.length} artifact tabs, all sections in ${spec.oneFile.file}, ${webBg.length} backgrounds — no gaps`);
