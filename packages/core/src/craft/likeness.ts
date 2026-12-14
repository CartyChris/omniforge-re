/**
 * Craft loop, part 1: how alike is a rebuild to the original page?
 *
 * Both pages are reduced to the same fingerprint (visible words, headings, the order of their main sections, navigation
 * labels, colours and fonts their CSS uses, controls and media), and compared part by part. Each part says what is missing,
 * so the next build round can be told exactly what to fix. The idea follows Craft Anything's website check (text, structure
 * and design-value likeness); this is an independent implementation over HTML and CSS.
 *
 * Limits, stated in every result: it reads markup and stylesheets, not pixels. A build whose page is drawn by JavaScript
 * at run time (an empty <div id="root">) needs its rendered HTML passed in to be compared fairly.
 */
import * as cheerio from "cheerio";

export interface PageFingerprint {
  title: string;
  /** visible words (lower case) with counts */
  words: Record<string, number>;
  headings: string[];
  /** main sections in document order, e.g. ["header", "nav", "h1", "section", "form", "footer"] */
  skeleton: string[];
  nav: string[];
  /** most used colours, as #rrggbb, most used first */
  colours: string[];
  /** font families named by the CSS (generic families left out), most used first */
  fonts: string[];
  controls: { buttons: number; inputs: number; forms: number; links: number };
  media: { images: number; video: number; canvas: number; svg: number };
}

export interface LikenessPart { id: "text" | "headings" | "structure" | "nav" | "colours" | "fonts" | "controls" | "media"; label: string; score: number; weight: number; note: string }
export interface Likeness {
  /** 0–100 */
  score: number;
  parts: LikenessPart[];
  missing: { headings: string[]; words: string[]; nav: string[]; sections: string[]; colours: string[]; fonts: string[] };
  limits: string[];
}

const SKELETON = "header, nav, main, section, article, aside, footer, form, h1, h2, table, video, canvas, iframe, dialog";
const GENERIC_FONTS = new Set(["serif", "sans-serif", "monospace", "cursive", "fantasy", "system-ui", "ui-sans-serif", "ui-serif", "ui-monospace", "ui-rounded", "emoji", "math", "fangsong", "-apple-system", "blinkmacsystemfont", "inherit", "initial", "unset", "revert", "var"]);
const STOP = new Set("the a an and or of for to in on at by with from is are be as it this that your you our we us".split(" "));
const tidy = (s: string) => s.replace(/\s+/g, " ").trim();
const norm = (s: string) => tidy(s).toLowerCase();
/** compare text case-insensitively, keep its wording for instructions */
const sameText = (x: string, y: string) => looseText(norm(x), norm(y));

function hex2(n: number) { return Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0"); }
/** #rgb, #rrggbb, #rrggbbaa, rgb()/rgba() → #rrggbb (transparent and invalid values → null). */
export function normColour(c: string): string | null {
  const s = c.trim().toLowerCase();
  let m = /^#([0-9a-f]{3,4})$/.exec(s);
  if (m) { const [r, g, b, a] = m[1]!.split(""); if (a === "0") return null; return `#${r}${r}${g}${g}${b}${b}`; }
  m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/.exec(s);
  if (m) return m[2] === "00" ? null : `#${m[1]}`;
  m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)$/.exec(s);
  if (m) { if (m[4] !== undefined && parseFloat(m[4]) === 0) return null; return `#${hex2(+m[1]!)}${hex2(+m[2]!)}${hex2(+m[3]!)}`; }
  return null;
}
const rgb = (h: string) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)] as const;
/** Colours this close (RGB distance) count as the same: a rebuild rarely hits the exact hex. */
export const closeColour = (a: string, b: string, tol = 28) => { const x = rgb(a), y = rgb(b); return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]) <= tol; };

function cssValues(css: string): { colours: Map<string, number>; fonts: Map<string, number> } {
  const colours = new Map<string, number>(); const fonts = new Map<string, number>();
  const body = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const m of body.matchAll(/#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)/g)) { const c = normColour(m[0]); if (c) colours.set(c, (colours.get(c) ?? 0) + 1); }
  const families: string[] = [];
  for (const m of body.matchAll(/font-family\s*:\s*([^;}{]+)/gi)) families.push(m[1]!);
  // the `font:` shorthand: the families come after the size ("bold 16px/1.4 Inter, sans-serif")
  for (const m of body.matchAll(/(?:^|[;{\s])font\s*:\s*([^;}{]+)/gi)) { const tail = /[\d.]+(?:px|rem|em|pt|%|vw|vh)(?:\/\S+)?\s+(.+)$/i.exec(m[1]!.trim()); if (tail) families.push(tail[1]!); }
  for (const list of families) for (const part of list.split(",")) {
    const name = part.replace(/!important/i, "").trim().replace(/^['"]|['"]$/g, "").trim().toLowerCase();
    if (!name || GENERIC_FONTS.has(name) || name.startsWith("var(") || /^[\d.]/.test(name)) continue;
    fonts.set(name, (fonts.get(name) ?? 0) + 1);
  }
  return { colours, fonts };
}
const top = (m: Map<string, number>, n: number) => [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, n).map(([k]) => k);

/** The fingerprint of a page from its HTML and the CSS it uses (linked stylesheets passed separately). */
export function pageFingerprint(html: string, css: string[] = []): PageFingerprint {
  const $ = cheerio.load(html);
  const styleText = [...$("style").toArray().map((e) => $(e).text()), ...$("[style]").toArray().map((e) => `x{${$(e).attr("style") ?? ""}}`), ...css].join("\n");
  const { colours, fonts } = cssValues(styleText);
  const title = tidy($("title").first().text());
  $("script, style, noscript, template, svg title").remove();
  const words: Record<string, number> = {};
  // text nodes joined with spaces: element text must not run together ("Home" + "Welcome" is two words, not "homewelcome")
  const parts: string[] = [];
  const walk = (n: { type?: string; data?: string; children?: unknown[] }) => { if (n.type === "text" && n.data) parts.push(n.data); else for (const c of n.children ?? []) walk(c as typeof n); };
  walk((($("body")[0] ?? $.root()[0]) as unknown) as { children?: unknown[] });
  for (const e of $("img[alt], input[placeholder], [aria-label]").toArray()) parts.push($(e).attr("alt") ?? $(e).attr("placeholder") ?? $(e).attr("aria-label") ?? "");
  const text = parts.join(" ");
  for (const w of text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []) { if (w.length < 2 || STOP.has(w)) continue; words[w] = (words[w] ?? 0) + 1; }
  const headings = $("h1, h2, h3").toArray().map((e) => tidy($(e).text())).filter(Boolean).slice(0, 80);
  const skeleton: string[] = [];
  for (const e of $(SKELETON).toArray()) { const t = (e as { tagName?: string }).tagName?.toLowerCase() ?? ""; if (t && skeleton.at(-1) !== t) skeleton.push(t); }
  const seen = new Set<string>();
  const nav = $("nav a, header a, [role=navigation] a").toArray().map((e) => tidy($(e).text())).filter((t) => t && t.length <= 40 && !seen.has(norm(t)) && !!seen.add(norm(t))).slice(0, 40);
  return {
    title, words, headings, skeleton: skeleton.slice(0, 120), nav,
    colours: top(colours, 12), fonts: top(fonts, 6),
    controls: { buttons: $("button, [role=button], input[type=submit], input[type=button]").length, inputs: $("input:not([type=hidden]):not([type=submit]):not([type=button]), textarea, select").length, forms: $("form").length, links: $("a[href]").length },
    media: { images: $("img, picture").length, video: $("video").length, canvas: $("canvas").length, svg: $("svg").length },
  };
}

function lcs(a: readonly string[], b: readonly string[]): number {
  const dp = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  return dp[0]![0]!;
}
const countRatio = (a: number, b: number) => (a === 0 && b === 0 ? 1 : 1 - Math.abs(a - b) / Math.max(a, b));
const recall = (want: string[], have: string[], same: (x: string, y: string) => boolean = (x, y) => x === y) => {
  const missing = want.filter((w) => !have.some((h) => same(w, h)));
  return { score: want.length ? (want.length - missing.length) / want.length : 1, missing };
};
/** the same text, or one containing the other when they are close in length ("Order online" ~ "Order online now", not "Bakery") */
const looseText = (x: string, y: string) => x === y || (x.length > 6 && (y.includes(x) ? x.length >= y.length * 0.6 : x.includes(y) && y.length >= x.length * 0.6));

/** Compare a rebuild with the original. Parts the original has nothing of (no navigation, no fonts named) are left out. */
export function likeness(original: PageFingerprint, built: PageFingerprint): Likeness {
  const parts: LikenessPart[] = [];
  const add = (p: LikenessPart) => parts.push({ ...p, score: Math.round(p.score * 1000) / 10 });

  // text: Dice over word counts
  let shared = 0; let ta = 0; let tb = 0;
  for (const [w, n] of Object.entries(original.words)) { ta += n; shared += Math.min(n, built.words[w] ?? 0); }
  for (const n of Object.values(built.words)) tb += n;
  const missingWords = Object.entries(original.words).filter(([w]) => !built.words[w] && w.length >= 4).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 25).map(([w]) => w);
  if (ta) add({ id: "text", label: "Words", score: (2 * shared) / (ta + tb), weight: 0.25, note: missingWords.length ? `missing words include ${missingWords.slice(0, 8).join(", ")}` : "the same words" });

  const h = recall(original.headings, built.headings, sameText);
  if (original.headings.length) add({ id: "headings", label: "Headings", score: h.score, weight: 0.15, note: h.missing.length ? `${h.missing.length} of ${original.headings.length} headings missing` : "every heading is there" });

  const l = lcs(original.skeleton, built.skeleton);
  const missingSections = original.skeleton.filter((s) => !built.skeleton.includes(s));
  if (original.skeleton.length) add({ id: "structure", label: "Section order", score: (2 * l) / (original.skeleton.length + built.skeleton.length), weight: 0.2, note: `original: ${original.skeleton.slice(0, 14).join(" → ")}; build: ${built.skeleton.slice(0, 14).join(" → ") || "(none)"}` });

  const n = recall(original.nav, built.nav, sameText);
  if (original.nav.length) add({ id: "nav", label: "Navigation", score: n.score, weight: 0.1, note: n.missing.length ? `missing links: ${n.missing.slice(0, 8).join(", ")}` : "every navigation link is there" });

  const c = recall(original.colours.slice(0, 8), built.colours, (x, y) => closeColour(x, y));
  if (original.colours.length) add({ id: "colours", label: "Colours", score: c.score, weight: 0.1, note: c.missing.length ? `unused original colours: ${c.missing.join(", ")}` : "the original's main colours are used" });

  const f = recall(original.fonts.slice(0, 3), built.fonts);
  if (original.fonts.length) add({ id: "fonts", label: "Fonts", score: f.score, weight: 0.05, note: f.missing.length ? `fonts not used: ${f.missing.join(", ")}` : "the same fonts" });

  const oc = original.controls; const bc = built.controls;
  add({ id: "controls", label: "Controls", score: (countRatio(oc.buttons, bc.buttons) + countRatio(oc.inputs, bc.inputs) + countRatio(oc.forms, bc.forms) + countRatio(oc.links, bc.links)) / 4, weight: 0.1, note: `buttons ${bc.buttons}/${oc.buttons}, inputs ${bc.inputs}/${oc.inputs}, forms ${bc.forms}/${oc.forms}, links ${bc.links}/${oc.links} (build/original)` });
  const om = original.media; const bm = built.media;
  add({ id: "media", label: "Media", score: (countRatio(om.images, bm.images) + countRatio(om.video, bm.video) + countRatio(om.canvas, bm.canvas) + countRatio(om.svg, bm.svg)) / 4, weight: 0.05, note: `images ${bm.images}/${om.images}, video ${bm.video}/${om.video}, canvas ${bm.canvas}/${om.canvas}, svg ${bm.svg}/${om.svg}` });

  const total = parts.reduce((s, p) => s + p.weight, 0);
  const score = total ? Math.round((parts.reduce((s, p) => s + (p.score / 100) * p.weight, 0) / total) * 1000) / 10 : 0;
  const limits = ["Compared from HTML and CSS (words, headings, section order, navigation, colours, fonts, controls, media), not from screenshots."];
  if (Object.keys(built.words).length < 5 && built.skeleton.length < 2) limits.push("The build's HTML is nearly empty: if its page is drawn by JavaScript, compare its rendered HTML instead.");
  return { score, parts, missing: { headings: h.missing.slice(0, 30), words: missingWords, nav: n.missing, sections: [...new Set(missingSections)], colours: c.missing, fonts: f.missing }, limits };
}

/** What the builder should fix next, most important first (the worst parts by weighted loss). */
export function refineInstructions(round: number, l: Likeness): string {
  const worst = [...l.parts].sort((a, b) => (100 - b.score) * b.weight - (100 - a.score) * a.weight).filter((p) => p.score < 98);
  const lines = [`Check ${round}: compared with the original, the build is ${l.score.toFixed(0)}% alike (${l.parts.map((p) => `${p.label.toLowerCase()} ${p.score.toFixed(0)}%`).join(", ")}).`, "Fix these, biggest first, keep everything that already matches, and return the complete updated files:"];
  for (const p of worst.slice(0, 6)) {
    if (p.id === "headings" && l.missing.headings.length) lines.push(`- Add the missing headings, with this exact wording: ${l.missing.headings.slice(0, 15).map((x) => `"${x}"`).join(", ")}.`);
    else if (p.id === "text" && l.missing.words.length) lines.push(`- Include the original's content; these words are missing: ${l.missing.words.join(", ")}.`);
    else if (p.id === "structure") lines.push(`- Match the section order: ${p.note}.${l.missing.sections.length ? ` Missing section types: ${l.missing.sections.join(", ")}.` : ""}`);
    else if (p.id === "nav" && l.missing.nav.length) lines.push(`- Add these navigation links: ${l.missing.nav.join(", ")}.`);
    else if (p.id === "colours" && l.missing.colours.length) lines.push(`- Use the original's colours: ${l.missing.colours.join(", ")}.`);
    else if (p.id === "fonts" && l.missing.fonts.length) lines.push(`- Use the original's fonts: ${l.missing.fonts.join(", ")} (with sensible fallbacks).`);
    else if (p.id === "controls" || p.id === "media") lines.push(`- Match the ${p.label.toLowerCase()}: ${p.note}.`);
  }
  return lines.join("\n");
}

/** A compact description of the original for the first build (what Study found). */
export function studyBrief(o: PageFingerprint, url: string): string {
  const topWords = Object.entries(o.words).sort((a, b) => b[1] - a[1]).slice(0, 40).map(([w]) => w);
  return [
    `Original: ${url}${o.title ? ` — "${o.title}"` : ""}`,
    o.skeleton.length ? `Section order: ${o.skeleton.join(" → ")}` : "",
    o.headings.length ? `Headings (keep this wording): ${o.headings.slice(0, 30).map((x) => `"${x}"`).join(", ")}` : "",
    o.nav.length ? `Navigation links: ${o.nav.join(", ")}` : "",
    o.colours.length ? `Colours (most used first): ${o.colours.join(", ")}` : "",
    o.fonts.length ? `Fonts: ${o.fonts.join(", ")}` : "",
    `Controls: ${o.controls.buttons} buttons, ${o.controls.inputs} inputs, ${o.controls.forms} forms, ${o.controls.links} links. Media: ${o.media.images} images, ${o.media.video} videos, ${o.media.canvas} canvases, ${o.media.svg} SVGs.`,
    topWords.length ? `Most frequent words: ${topWords.join(", ")}` : "",
  ].filter(Boolean).join("\n");
}
