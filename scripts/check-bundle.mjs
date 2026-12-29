#!/usr/bin/env node
/**
 * Fails when a built bundle contains markers of code we are not licensed to ship, or when what the browser must load before the
 * first page (the entry script and everything it imports statically) is over its size budget.
 * Usage: node scripts/check-bundle.mjs [dir ...]   (default: apps/web/dist)
 */
import fs from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";

export const FORBIDDEN = [
  { marker: "nodebox-runtime.codesandbox.io", why: "@codesandbox/nodebox (Sustainable Use License: internal-business / non-commercial use only)" },
];

export function scan(dir) {
  const hits = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(m?js|css|html|json|map)$/.test(e.name)) { const t = fs.readFileSync(p, "utf8"); for (const f of FORBIDDEN) if (t.includes(f.marker)) hits.push({ file: p, ...f }); } } };
  if (fs.existsSync(dir)) walk(dir);
  return hits;
}

/**
 * Bytes before compression (kB = 1000, as Vite prints them). Over budget usually means that a module every page loads now imports a
 * parser or a page's code: move the light part to a file of its own, or load the heavy one where it is used.
 */
export const BUDGET = { entry: 900_000, startup: 1_250_000 };

/** `import{a}from"./x.js"` and `import"./x.js"`, never `import("./x.js")`. */
const STATIC_IMPORT = /(?<![\w$.])import\s*(?:[\w$*{][^"'()]*?from\s*)?["'](\.{0,2}\/[^"']+?\.m?js)["']/g;

/** The entry script index.html names, and every script loaded with it. Throws when that cannot be read: an unmeasured size must not pass. */
export function startup(dir) {
  const page = path.join(dir, "index.html"); if (!fs.existsSync(page)) throw new Error(`${page} does not exist`);
  const tags = (fs.readFileSync(page, "utf8").match(/<(?:script|link)\b[^>]*>/gi) ?? []).map((t) => (a) => new RegExp(`\\s${a}\\s*=\\s*["']([^"']*)["']`, "i").exec(t)?.[1]);
  const local = (url, from) => path.join(dir, new URL(url, `http://dist/${path.relative(dir, from).split(path.sep).join("/")}`).pathname);
  const entries = tags.filter((t) => t("type") === "module" && t("src")).map((t) => local(t("src"), page));
  if (!entries.length) throw new Error(`${page} names no module script`);
  const seen = new Map(); const queue = [...entries, ...tags.filter((t) => t("rel") === "modulepreload" && t("href")).map((t) => local(t("href"), page))];
  while (queue.length) {
    const file = queue.shift(); if (seen.has(file)) continue;
    if (!fs.existsSync(file)) throw new Error(`${page} loads ${file}, which does not exist`);
    const code = fs.readFileSync(file); seen.set(file, { file, bytes: code.length, gzip: gzipSync(code).length });
    // import lines inside the app's own strings (code it generates) name files that are not here
    for (const m of code.toString("utf8").matchAll(STATIC_IMPORT)) { const f = local(m[1], file); if (fs.existsSync(f)) queue.push(f); }
  }
  const files = [...seen.values()]; const sum = (xs, k) => xs.reduce((n, x) => n + x[k], 0); const own = files.filter((f) => entries.includes(f.file));
  return { files, entry: { bytes: sum(own, "bytes"), gzip: sum(own, "gzip") }, total: { bytes: sum(files, "bytes"), gzip: sum(files, "gzip") } };
}

const kB = (n) => `${(n / 1000).toLocaleString("en", { maximumFractionDigits: 0 })} kB`;
export function overBudget(s, budget = BUDGET) {
  return [["the entry script", s.entry.bytes, budget.entry], ["the entry script with its static imports", s.total.bytes, budget.startup]].filter(([, n, max]) => n > max).map(([what, n, max]) => `${what} is ${kB(n)}, over the budget of ${kB(max)}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const dirs = process.argv.slice(2).length ? process.argv.slice(2) : ["apps/web/dist"];
  const missing = dirs.filter((d) => !fs.existsSync(d));
  if (missing.length) { const m = `bundle check: ${missing.join(", ")} does not exist — build first`; console.error(m); if (process.env.GITHUB_ACTIONS) console.log(`::error title=bundle check::${m}`); process.exit(2); }
  const hits = dirs.flatMap(scan);
  for (const h of hits) { const m = `${h.file}: contains "${h.marker}" — ${h.why}`; console.error(`✗ ${m}`); if (process.env.GITHUB_ACTIONS) console.log(`::error title=bundle check::${m}`); }
  const over = dirs.flatMap((d) => {
    try {
      const s = startup(d);
      for (const f of s.files) console.log(`  ${kB(f.bytes).padStart(9)} (gzip ${kB(f.gzip)})  ${path.relative(d, f.file)}`);
      console.log(`startup size: entry ${kB(s.entry.bytes)} (gzip ${kB(s.entry.gzip)}, budget ${kB(BUDGET.entry)}), with static imports ${kB(s.total.bytes)} (gzip ${kB(s.total.gzip)}, budget ${kB(BUDGET.startup)})`);
      return overBudget(s).map((m) => `${d}: ${m}`);
    } catch (e) { return [`startup size not measured: ${e.message}`]; }
  });
  for (const m of over) { console.error(`✗ ${m}`); if (process.env.GITHUB_ACTIONS) console.log(`::error title=bundle check::${m}`); }
  if (hits.length || over.length) process.exit(1);
  console.log(`bundle check: ${dirs.join(", ")} clean`);
}
