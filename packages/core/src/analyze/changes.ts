/**
 * What changed on one target since an earlier analysis: which investigations look at the same thing, and a ranked list of the
 * differences between two of them.
 *
 * The rule everywhere: a difference is only reported where BOTH runs looked. A page the later run never fetched is not "removed", an
 * endpoint found in a script the later run did not read is not "gone". What could not be compared is counted and said first (`limits`).
 * Investigations can come from an imported project file, so every field is read defensively and every list is capped.
 */
import type { Asset, Finding, Investigation, Page } from "../schema.js";
import { pageKey } from "../crawl/sitemap.js";
import { parseRepoRef } from "../repo/ref.js";
import { mdEsc } from "../report/report.js";
import { lineDiff } from "../trace/journal.js";
import { formatBytes } from "../util/index.js";
import { redactForStorage } from "../util/redact.js";
import { packageOf, permissionsRead, SDK_CATEGORY, type PackageSummary } from "./package/summary.js";

/* ------------------------------ the same target ------------------------------ */

const list = <T>(v: T[] | undefined, max = 5000): T[] => (Array.isArray(v) ? v.slice(0, max).filter((x) => !!x && typeof x === "object") : []);
const str = (v: unknown, max = 2000): string => (typeof v === "string" ? v.slice(0, max) : "");

const siteKey = (raw: string): string | undefined => {
  const value = raw.trim(); let u: URL;
  try { u = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`); } catch { return undefined; }
  if (!u.hostname) return undefined;
  u.searchParams.sort();
  try { u = new URL(pageKey(u.toString())); } catch { return undefined; }
  const port = u.port && !(u.port === "80" || u.port === "443") ? `:${u.port}` : "";
  return `site:${u.hostname.replace(/^www\./, "")}${port}${u.pathname.replace(/\/+$/, "")}${u.search}`;
};
/** Names that say nothing about which app it is: these must match exactly, version and all. */
const GENERIC = /^(?:app|source|sources|src|archive|download|project|files?|folder|main|master|dist|build|release|package|setup|installer|untitled|new folder)$/;
const fileKey = (raw: string): string | undefined => {
  const name = raw.trim().split(/[\\/]/).filter(Boolean).pop()?.slice(0, 200).toLowerCase();
  if (!name || /^\d+ files?$/.test(name)) return undefined; // a count of loose files identifies nothing
  const [, stem = name, ext = ""] = /^(.+?)((?:\.tar)?\.[a-z][a-z0-9]{0,9})?$/.exec(name) ?? [];
  const bare = stem.replace(/\s*\(\d{1,3}\)$/, "").replace(/[-_ .]?v?\d{1,9}(?:\.\d{1,9}){1,3}(?:[-_.]?(?:alpha|beta|rc|build)[-_.]?\d{0,9})?/, "").replace(/[-_ ]v\d{1,9}$/, "").replace(/-[0-9a-f]{40}$/, "").replace(/^[-_ .]+|[-_ .]+$/g, "");
  return `file:${!bare || GENERIC.test(bare) ? name : bare + ext}`;
};

/** A stable name for what an investigation looked at, or undefined when its targets identify nothing. */
export function targetKey(inv: Pick<Investigation, "targets">): string | undefined {
  const keys = list(inv?.targets, 200).map((t) => {
    const value = str(t.value); if (!value) return undefined;
    if (t.kind === "url" || t.kind === "urls") return siteKey(value);
    if (t.kind === "repo") { try { const r = parseRepoRef(value); return `repo:${r.host === "other" ? r.webUrl : r.host}/${r.owner}/${r.repo}${r.subdir ? `/${r.subdir}` : ""}`.toLowerCase(); } catch { return `repo:${value.trim().toLowerCase()}`; } }
    return fileKey(value);
  });
  return keys.length && keys.every(Boolean) ? [...new Set(keys)].sort().join(" ") : undefined;
}

/** Same site, repository (any branch) or file/package name (any version). */
export function sameTarget(a: Pick<Investigation, "targets">, b: Pick<Investigation, "targets">): boolean {
  const k = targetKey(a); return !!k && k === targetKey(b);
}

const byStart = (a: Investigation, b: Investigation) => str(a.startedAt).localeCompare(str(b.startedAt));

/** Every analysis of one target (an investigation, or a site address), oldest first. */
export function versionsOf(target: Investigation | string, investigations: readonly Investigation[]): Investigation[] {
  const k = typeof target === "string" ? siteKey(target) : targetKey(target);
  return k ? investigations.filter((i) => targetKey(i) === k).sort(byStart) : [];
}

/** Whether an analysis holds results worth comparing with: finished, or stopped with the content of some pages kept. */
const usable = (i: Investigation) => i.status === "done" || (i.status !== "running" && i.status !== "queued" && list(i.pages).some((p) => !!p.hash));

/** The analyses of the same target that started before this one and hold results, newest first. */
export function earlierVersions(inv: Investigation, investigations: readonly Investigation[]): Investigation[] {
  return versionsOf(inv, investigations).filter((i) => i.id !== inv.id && byStart(i, inv) < 0 && usable(i)).reverse();
}

/** For every analysis whose target was analysed more than once: which run it is, and whether an earlier one can be compared with it. */
export function numberRuns(investigations: readonly Investigation[]): Map<string, { run: number; of: number; compare: boolean }> {
  const byTarget = new Map<string, Investigation[]>(); const out = new Map<string, { run: number; of: number; compare: boolean }>();
  for (const i of investigations) { const k = targetKey(i); if (!k) continue; const at = byTarget.get(k); if (at) at.push(i); else byTarget.set(k, [i]); }
  for (const runs of byTarget.values()) if (runs.length > 1) { let compare = false; runs.sort(byStart).forEach((i, n) => { out.set(i.id, { run: n + 1, of: runs.length, compare }); compare ||= usable(i); }); }
  return out;
}

/** The same list with the runs of one target next to each other, at the place of the first of them. */
export function together(investigations: readonly Investigation[]): Investigation[] {
  const byTarget = new Map<string, Investigation[]>();
  for (const i of investigations) { const k = targetKey(i) ?? `one:${i.id}`; const at = byTarget.get(k); if (at) at.push(i); else byTarget.set(k, [i]); }
  return [...byTarget.values()].flat();
}

/* ------------------------------ the report ------------------------------ */

export const CHANGE_AREAS = ["permission", "app", "price", "advisory", "finding", "third-party", "endpoint", "page", "form", "navigation", "text", "meta", "technology", "dependency", "feature", "route", "design", "asset", "file"] as const;
export type ChangeArea = (typeof CHANGE_AREAS)[number];
export type ChangeLevel = "high" | "medium" | "low" | "info";
export interface ChangeLine { kind: "+" | "-" | " "; text: string }
export interface ChangeItem {
  area: ChangeArea;
  action: "added" | "removed" | "changed";
  /** 0-100: how much the change is likely to matter. The list is sorted by it. */
  weight: number;
  level: ChangeLevel;
  /** One sentence in plain words. */
  text: string;
  before?: string;
  after?: string;
  /** Changed lines, capped; `moreLines` counts the rest. */
  lines?: ChangeLine[];
  moreLines?: number;
  /** Paths of the pages it was seen on. */
  pages?: string[];
  /** Evidence ids in the earlier and in the later analysis. */
  evidence: { before: string[]; after: string[] };
}
export interface ChangeReport {
  /** False: two different targets, so the list holds differences rather than changes over time. */
  sameTarget: boolean;
  earlier: { id: string; name: string; startedAt: string };
  later: { id: string; name: string; startedAt: string };
  /** What makes the comparison incomplete, in plain words. Show these first. */
  limits: string[];
  summary: string;
  /** Heaviest first, at most 300. */
  items: ChangeItem[];
  total: number;
  dropped: number;
  findings: { gone: number; added: number; changed: number; still: { area: string; severity: string; title: string }[] };
  /** Pages only one run read, where the other gives no reason to think they were added or removed. */
  notCompared: { earlierOnly: string[]; laterOnly: string[] };
}
/** True of every comparison, so it is shown beside the list rather than among the limits of one. */
export const CHANGES_SCOPE_NOTE = "Response headers are not kept in an analysis, so a changed header shows up only through the findings about it.";

const MAX_ITEMS = 300, MAX_LINES = 40, MAX_TEXT_LINES = 1500;
/** Table cells the line diffs of one comparison may use together (about a second of work). */
const DIFF_BUDGET = 12_000_000;

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const names = (xs: string[], n = 6) => (xs.length > n ? `${xs.slice(0, n).join(", ")} and ${xs.length - n} more` : xs.join(", "));
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Shown text: secret-shaped values redacted before anything is cut (a cut key no longer looks like one), control and direction-changing characters removed. */
const show = (s: string, max = 500) => clip(redactForStorage("change.md", s).text.replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g, " "), max);

const PRICE = /(?:(?:US|CA|AU|NZ|HK|S)?\$|[€£¥₹₩₽₺₫₪฿₴₦]|\b(?:USD|EUR|GBP|CHF|JPY|INR|CAD|AUD|SEK|NOK|DKK|PLN)\b)\s?\d[\d.,]{0,15}|\d[\d.,]{0,15}\s?(?:[€£¥₹₽₺₫₪₴]|(?:USD|EUR|GBP|CHF|JPY|INR|CAD|AUD|SEK|NOK|DKK|PLN|kr|zł|Kč)(?!\w))/g;
const NUMBER = /(?<![\w.])\d[\d.,:/]{0,20}(?!\w)/g;
/** Split a line into plain text, prices and other numbers, for highlighting. */
export function numberSpans(line: string): { text: string; kind?: "price" | "number" }[] {
  const out: { text: string; kind?: "price" | "number" }[] = [];
  const push = (text: string, kind?: "price" | "number") => { if (text) out.push(kind ? { text, kind } : { text }); };
  const walk = (s: string, re: RegExp, kind: "price" | "number", rest: (t: string) => void) => {
    let at = 0;
    for (const m of s.matchAll(re)) { const v = m[0].replace(/[.,:/]+$/, ""); rest(s.slice(at, m.index)); push(v, kind); at = m.index + v.length; }
    rest(s.slice(at));
  };
  walk(line.slice(0, 4000), PRICE, "price", (t) => walk(t, NUMBER, "number", push));
  // the rest() of two neighbouring matches can leave two plain pieces side by side
  return out.reduce<typeof out>((r, x) => { const last = r.at(-1); if (last && !last.kind && !x.kind) last.text += x.text; else r.push(x); return r; }, []);
}
const pick = (s: string, kind: "price" | "number") => numberSpans(s).filter((x) => x.kind === kind).map((x) => x.text);

/* ------------------------------ one run, read defensively ------------------------------ */

type Src = { source: string; method?: string };
interface View {
  inv: Investigation; hosts: Set<string>;
  pages: Map<string, Page>; assets: Map<string, Asset>; assetNames: Map<string, Asset[]>;
  ev: Map<string, Src>; evBySource: Map<string, string[]>; rendered: Set<string>;
  /** Asset addresses by host, and addresses already turned into places. */
  byHost: Map<string, string[]>; placed: Map<string, string>;
  web: boolean; fetchAssets: boolean; deobfuscated: boolean; libraries: boolean;
  /** Read everything it could reach (set by `reach`, which needs both runs). */
  complete: boolean;
}

const url = (u: string): URL | undefined => { try { return new URL(u); } catch { return undefined; } };
const host = (u: URL) => u.host.replace(/^www\./, "");
/** Path (and query) of an address on the analysed site; other hosts keep their name. */
const place = (v: Pick<View, "hosts" | "placed">, raw: string, query = true): string => {
  const known = v.placed.get(`${query} ${raw}`); if (known !== undefined) return known;
  const u = url(pageKey(raw)); u?.searchParams.sort();
  const at = !u ? raw.slice(0, 500) : `${v.hosts.has(host(u)) ? "" : host(u)}${u.pathname.replace(/(.)\/+$/, "$1")}${query ? u.search : ""}`;
  if (v.placed.size < 200_000) v.placed.set(`${query} ${raw}`, at);
  return at;
};
const hashLike = (s: string) => /\d/.test(s) || (/[a-z]/.test(s) && (s.match(/[A-Z]/g)?.length ?? 0) > 2);
/** A file's path with its build hash replaced: main-0a1b2c3d.js and main-ffee0011.js are the same file in two builds. */
const unhashed = (path: string) => path.split("/").map((seg) => {
  if (/^[0-9a-zA-Z_-]{16,64}$/.test(seg) && /\d/.test(seg) && (/^[0-9a-f-]+$/.test(seg) || /[a-z]/.test(seg) && /[A-Z]/.test(seg))) return "*";
  const hex = seg.replace(/(^|[-._~])([0-9a-f]{6,64})(?=\.)/, (m, sep: string, h: string) => (/\d/.test(h) ? `${sep}*` : m));
  return hex !== seg ? hex : seg.replace(/([-.])([A-Za-z0-9_-]{8})(?=\.[a-z0-9]{1,5}(?:\.map)?$)/, (m, sep: string, h: string) => (hashLike(h) ? `${sep}*` : m));
}).join("/");

function view(inv: Investigation): View {
  const hosts = new Set<string>();
  for (const t of list(inv.targets, 200)) { const v = str(t.value); const u = t.kind === "url" || t.kind === "urls" ? url(/^https?:/i.test(v) ? v : `https://${v}`) : undefined; if (u) hosts.add(host(u)); }
  const v: View = { inv, hosts, pages: new Map(), assets: new Map(), assetNames: new Map(), ev: new Map(), evBySource: new Map(), rendered: new Set(), byHost: new Map(), placed: new Map(), web: false, fetchAssets: inv.config?.fetchAssets !== false, deobfuscated: list(inv.files, 50_000).some((f) => f.provenance === "reconstructed"), libraries: Array.isArray(inv.libraries), complete: true };
  for (const p of list(inv.pages)) { const u = str(p.url); if (!u) continue; const parsed = url(u); if (!hosts.size && parsed) hosts.add(host(parsed)); const k = place(v, u); if (!v.pages.has(k)) v.pages.set(k, p); }
  for (const a of list(inv.assets, 20_000)) {
    const u = str(a.url); if (!u) continue; v.assets.set(u, a);
    const h = url(u)?.hostname; if (h) { const at = v.byHost.get(h); if (!at) v.byHost.set(h, [u]); else if (at.length < 200) at.push(u); }
    const k = `${str(a.kind, 40)} ${unhashed(place(v, u, false))}`; const same = v.assetNames.get(k); if (same) same.push(a); else v.assetNames.set(k, [a]);
  }
  for (const e of list(inv.evidence, 20_000)) {
    const id = str(e.id, 200), source = str(e.source), method = str(e.method, 200); if (!id) continue;
    v.ev.set(id, { source, method });
    if (method === "headless-render") v.rendered.add(place(v, source));
    const at = v.evBySource.get(source); if (!at) v.evBySource.set(source, [id]); else if (at.length < 3) at.push(id);
  }
  v.web = v.pages.size > 0 || list(inv.targets, 200).some((t) => t.kind === "url" || t.kind === "urls");
  return v;
}

const ids = (xs: unknown): string[] => (Array.isArray(xs) ? xs : [xs]).map((x) => str(x, 200)).filter(Boolean).slice(0, 6);
const strings = (xs: unknown, max = 200): string[] => (Array.isArray(xs) ? xs.slice(0, max).filter((x): x is string => typeof x === "string") : []);
const sources = (v: View, evidence: unknown): Src[] => ids(evidence).flatMap((id) => v.ev.get(id) ?? []);

/** Findings about the crawl itself, not about the target. */
const ABOUT_THE_RUN = /^Crawl stopped at|request\(s\) failed$|skipped because robots\.txt|file\(s\) not analysed$/;

/* ------------------------------ how far each run looked ------------------------------ */

const REACH = [
  ["maxDepth", "link depth"], ["mode", "scope"], ["includeSubdomains", "subdomains"], ["followSitemaps", "sitemaps"], ["respectRobots", "robots.txt followed"],
] as const;

/** Decide for both runs whether they read all they could reach, and collect what to say about it. Returns the pages each left unread. */
function reach(a: View, b: View, limits: string[], t: { a: string; b: string }) {
  if (a.web !== b.web) { a.complete = b.complete = false; limits.push("One run read a website and the other read files, so only what both record is compared."); }
  const cfg = (v: View) => (v.inv.config ?? {}) as unknown as Record<string, unknown>;
  const differ: string[] = [];
  if (a.web && b.web) for (const [k, label] of REACH) {
    const x = cfg(a)[k], y = cfg(b)[k]; if (x === y || x === undefined || y === undefined) continue;
    const word = (z: unknown) => (z === true ? "on" : z === false ? "off" : clip(String(z), 20));
    differ.push(`${label} ${word(x)} then, ${word(y)} now`);
    if (k === "mode") a.complete = b.complete = false; else { const small = k === "respectRobots" ? !!x : Number(x) < Number(y); (small ? a : b).complete = false; }
  }
  const unread = new Map<View, Set<string>>();
  for (const [v, other, label] of [[a, b, t.a], [b, a, t.b]] as const) {
    if (v.inv.status !== "done") { v.complete = false; limits.push(`${cap(label)} did not finish, so it may have missed things.`); }
    const fs = list(v.inv.findings).filter((f) => ABOUT_THE_RUN.test(str(f.title)));
    if (fs.some((f) => str(f.title).startsWith("Crawl stopped at"))) { v.complete = false; limits.push(`${cap(label)} stopped at its page limit.`); }
    const trouble = fs.map((f) => str(f.detail, 20_000)).join("\n");
    const failed = Number(/^(\d{1,9}) (?:request|file)/.exec(str(fs.find((f) => /failed$|not analysed$/.test(str(f.title)))?.title))?.[1] ?? 0);
    // only the first eight are listed by name; more than that may hide anything
    if (failed > 8 && !list(other.inv.findings).some((f) => str(f.title) === `${failed} file(s) not analysed`)) { v.complete = false; limits.push(`${cap(label)} could not read ${failed} addresses or files.`); }
    const linked = new Set<string>(); const max = Number(cfg(v).maxDepth);
    const gone = (k: string) => { for (const l of strings(other.pages.get(k)?.links, 2000)) { const at = place(other, l); if (other.pages.has(at) && !v.pages.has(at)) linked.add(at); } };
    for (const [k, p] of v.pages) {
      for (const l of strings(p.links, 2000)) { const at = place(v, l); if (v.pages.has(at)) continue; if (other.pages.has(at)) linked.add(at); else if (v.complete && Number(p.depth) >= max && max > 0 && at.startsWith("/") && !/\.[a-z0-9]{2,5}$/i.test(at)) v.complete = false; }
      if (Number(p.status) >= 400) gone(k); // whatever only that page led to is out of reach
    }
    for (const [k, p] of other.pages) if (!v.pages.has(k) && trouble.includes(str(p.url)) && str(p.url)) linked.add(k);
    for (const k of linked) gone(k); // a Set visits what is added on the way: the pages behind an unread page
    unread.set(v, linked);
  }
  if (differ.length) limits.push(`The two runs used different settings: ${differ.join("; ")}.`);
  const left = (v: View, other: View) => [...other.pages].filter(([k, p]) => !v.pages.has(k) && Number(p.status) < 400 && (!v.complete || unread.get(v)!.has(k))).map(([k]) => k);
  const out = { earlierOnly: left(b, a), laterOnly: left(a, b) };
  for (const v of [a, b]) if (unread.get(v)!.size) v.complete = false;
  for (const [n, from, by] of [[out.earlierOnly.length, t.a, t.b], [out.laterOnly.length, t.b, t.a]] as const) if (n) limits.push(`${count(n, "page")} of ${from} ${n === 1 ? "was" : "were"} not read by ${by}, so nothing is said about ${n === 1 ? "it" : "them"}.`);
  return out;
}

/** Did `to` look where `from` found something? `every`: it must have looked in all those places (to call it gone); otherwise one is enough (to call it new). */
function looked(from: View, to: View, src: Src[], every: boolean): boolean {
  const one = (s: Src, depth: number): boolean => {
    if (s.method === "retire.js" && !to.libraries) return false;
    if (/\(deobfuscated\)$/.test(s.source) && !to.deobfuscated) return false;
    const at = s.source.replace(/ \((?:deobfuscated|inline)\)$/, "").replace(/#inline-\d+$/, ""); const key = place(from, at);
    if (from.pages.has(key)) { const p = to.pages.get(key); return !!p && !!p.hash && (!/^(?:network-observe|headless-render)$/.test(s.method ?? "") || to.rendered.has(key)); }
    const a = from.assets.get(at); if (!a) return to.complete;
    if (a.fetched && (!to.fetchAssets || to.assetNames.get(`${str(a.kind, 40)} ${unhashed(place(from, at, false))}`)?.every((x) => !x.fetched))) return false;
    const refs = strings(a.referencedBy, 50); if (!refs.length || depth > 3) return to.complete;
    const test = (r: string) => one({ source: r }, depth + 1);
    return every ? refs.every(test) : refs.some(test);
  };
  return !src.length ? to.complete : every ? src.every((s) => one(s, 0)) : src.some((s) => one(s, 0));
}

/* ------------------------------ page text ------------------------------ */

const plain = (s: string) => s.replace(/!\[([^\[\]]{0,300})\]\([^()\s]{0,1000}\)/g, "$1").replace(/(?<!\\)\[([^\[\]]{0,300})\]\([^()\s]{0,1000}\)/g, "$1").replace(/\\([\\`*[\]|])|[*`]/g, (_, c?: string) => c ?? "").replace(/\s+/g, " ").trim();
const LANDMARK = /^\[(nav|header|footer|aside|main)\]$/;
const LINK = /\[([^\[\]]{1,300})\]\(([^()\s]{0,1000})\)/g;

/** A page's stored copy as lines of plain text, and the links of its navigation. */
function readCopy(p: Page): { lines: string[]; nav: Map<string, string>; cut: boolean; full: boolean } | undefined {
  const text = str(p.text, 200_000); if (!text) return undefined;
  const raw = text.replace(/\n+… \[page text truncated\]\s*$/, "").split("\n"); const lines: string[] = [], nav = new Map<string, string>(); let inNav = false;
  for (const l0 of raw.slice(0, MAX_TEXT_LINES)) {
    const l = l0.slice(0, 2000).trim(); const mark = LANDMARK.exec(l);
    if (mark) { inNav = mark[1] === "nav"; continue; }
    if (inNav) {
      const bare = l.replace(/!\[[^\[\]]{0,300}\]\([^()\s]{0,1000}\)/g, "");
      if (!bare.replace(LINK, "").replace(/\[(?:button|input|select|textarea)[^\]]{0,300}\]|^\d{1,3}\.|[-|•·›»/\s]/g, "")) { for (const m of bare.matchAll(LINK)) { const label = plain(m[1]!); if (label && nav.size < 200) nav.set(label, m[2]!); } continue; }
      inNav = false;
    }
    const h = /^#{1,6} (.*)$/.exec(l); lines.push(h ? `Heading: ${plain(h[1]!)}` : plain(l));
  }
  return { lines, nav, cut: !!p.textTruncated || raw.length > MAX_TEXT_LINES, full: true };
}
const headingsOf = (p: Page) => list(p.headings, 200).flatMap((h) => [`Heading: ${str(h.text, 300)}`, ""]);

/** Consecutive changed lines; a line whose only difference is its numbers is split off with its counterpart. */
function hunks(diff: ChangeLine[], cut: boolean): ChangeLine[][] {
  const out: ChangeLine[][] = []; let run: ChangeLine[] = [];
  const mask = (s: string) => s.replace(/\d[\d.,:/]*/g, "#");
  const flush = () => {
    const rest = run.filter((l) => l.text);
    const plus = group(rest.filter((l) => l.kind === "+" && /\d/.test(l.text)), (l) => mask(l.text)); const paired = new Set<ChangeLine>();
    for (const minus of rest) { const other = minus.kind === "-" ? plus.get(mask(minus.text))?.shift() : undefined; if (other) { out.push([minus, other]); paired.add(minus).add(other); } }
    const left = rest.filter((l) => !paired.has(l)); if (left.length) out.push(left);
    run = [];
  };
  for (const l of diff) if (l.kind === " ") flush(); else run.push(l);
  if (!cut) flush(); // with a cut-off text, a difference that runs to the end says nothing
  return out;
}
const lineCount = (ls: ChangeLine[]) => {
  const add = ls.filter((l) => l.kind === "+").length, del = ls.filter((l) => l.kind === "-").length;
  return [add && `${count(add, "line")} added`, del && (add ? `${del} removed` : `${count(del, "line")} removed`)].filter(Boolean).join(", ");
};

/* ------------------------------ comparing ------------------------------ */

const SEV: Record<string, [added: number, gone: number]> = { critical: [97, 75], high: [92, 72], medium: [65, 55], low: [35, 28], unknown: [40, 25], info: [15, 10] };
const sev = (s: string) => SEV[s] ?? SEV.info!;
const SENSITIVE = /CAMERA|RECORD_AUDIO|LOCATION|CONTACTS|SMS|CALL_LOG|PHONE|STORAGE|CALENDAR|SENSORS|SYSTEM_ALERT|INSTALL_PACKAGES|ACCESSIBILITY|Camera|Microphone|Location|Contacts|Photo|Calendars|Health|Tracking|debugger|nativeMessaging|<all_urls>/;
const SOCIAL = /^(?:og|twitter):/;
const LABEL: Record<ChangeArea, [string, string]> = {
  permission: ["permission", "permissions"], app: ["app detail", "app details"], price: ["price", "prices"], advisory: ["advisory", "advisories"], finding: ["finding", "findings"], "third-party": ["third-party service", "third-party services"], endpoint: ["endpoint", "endpoints"], page: ["page", "pages"],
  form: ["form", "forms"], navigation: ["navigation change", "navigation changes"], text: ["text", "texts"], meta: ["title or description", "titles or descriptions"], technology: ["technology", "technologies"], dependency: ["dependency", "dependencies"], feature: ["feature", "features"], route: ["route", "routes"], design: ["design change", "design changes"], asset: ["asset change", "asset changes"], file: ["file change", "file changes"],
};
export const changeAreaLabel = (a: ChangeArea, n = 2) => LABEL[a][n === 1 ? 0 : 1];

const group = <T>(xs: T[], key: (x: T) => string): Map<string, T[]> => { const m = new Map<string, T[]>(); for (const x of xs) { const k = key(x); const at = m.get(k); if (at) at.push(x); else m.set(k, [x]); } return m; };
/** What an app package says of itself that is worth telling when it differs: how much it matters, by the parsers' fact keys. */
const APP_FACTS: Record<string, number> = { version: 58, versionCode: 14, build: 14, minSdk: 56, minOs: 56, minBrowser: 50, minEditor: 50, requiresPython: 50, javaVersion: 50, targetSdk: 46, targetFramework: 46, sdk: 30 };
const major = (v: string) => /\d+/.exec(v)?.[0];

/** What is different between two analyses, heaviest first. For one target the order of the arguments does not matter: the older run comes first. */
export function whatChanged(x: Investigation, y: Investigation): ChangeReport {
  const over = sameTarget(x, y); const [ia, ib] = over && byStart(x, y) > 0 ? [y, x] : [x, y];
  const a = view(ia), b = view(ib); const t = over ? { a: "the earlier run", b: "the later run" } : { a: "the first analysis", b: "the second analysis" };
  const items: (Omit<ChangeItem, "level" | "evidence"> & { eb?: string[]; ea?: string[] })[] = []; const limits: string[] = [];
  if (!over) limits.push("These are two different targets, so this lists differences between them, not changes over time.");
  const notCompared = reach(a, b, limits, t); let withheld = 0;
  const W = over ? "changed" : "differs", Ws = over ? "changed" : "differ";
  const said = (action: "added" | "removed", noun: string, name: string, gone = "gone") => (over ? (action === "added" ? `New ${noun}: ${name}` : `${cap(noun)} ${gone}: ${name}`) : `${cap(noun)} only in the ${action === "added" ? "second" : "first"}: ${name}`);

  /** Facts keyed by name in both runs: what only one of them has, where both looked. */
  const facts = <T>(area: ChangeArea, noun: string, xs: Map<string, T[]>, ys: Map<string, T[]>, o: { weight: [number, number] | ((f: T, added: boolean) => number); src: (v: View, f: T) => Src[]; ev: (v: View, f: T) => string[]; name?: (k: string, f: T) => string; gone?: string }) => {
    const w = (f: T, added: boolean) => (typeof o.weight === "function" ? o.weight(f, added) : o.weight[added ? 0 : 1]);
    for (const [k, fs] of ys) if (!xs.has(k)) { const f = fs[0]!; if (!looked(b, a, fs.flatMap((g) => o.src(b, g)), false)) { withheld++; continue; } items.push({ area, action: "added", weight: w(f, true), text: said("added", noun, o.name?.(k, f) ?? k), ea: o.ev(b, f) }); }
    for (const [k, fs] of xs) if (!ys.has(k)) { const f = fs[0]!; if (!looked(a, b, fs.flatMap((g) => o.src(a, g)), true)) { withheld++; continue; } items.push({ area, action: "removed", weight: w(f, false), text: said("removed", noun, o.name?.(k, f) ?? k, o.gone), eb: o.ev(a, f) }); }
  };

  /* the structure of an app package. Without one in both runs (older saved ones) their evidence is compared instead */
  const ka = packageOf(a.inv), kb = packageOf(b.inv); const apps = ka && kb && !a.web && !b.web ? new Map<View, PackageSummary>([[a, ka], [b, kb]]) : undefined; const app = (v: View) => apps!.get(v)!;

  /* pages, and what is on the pages both runs read */
  const onPages = new Map<string, { pages: string[]; eb: string[]; ea: string[]; make: (where: string, n: number) => Omit<ChangeItem, "level" | "evidence" | "pages"> }>();
  const fresh: string[] = [];
  for (const [k, p] of b.pages) if (!a.pages.has(k) && Number(p.status) < 400 && !notCompared.laterOnly.includes(k)) fresh.push(k);
  if (fresh.length > 10) items.push({ area: "page", action: "added", weight: 50, text: said("added", "pages", names(fresh)), pages: fresh, lines: fresh.map((text) => ({ kind: "+", text })) });
  else for (const k of fresh) items.push({ area: "page", action: "added", weight: 50, text: said("added", "page", k), pages: [k], ea: b.evBySource.get(str(b.pages.get(k)!.url)) });
  let mixedRender = 0, cutTexts = 0, budget = DIFF_BUDGET, tooLong = 0;
  const lineChanges = (p: string[], q: string[], context: number): ChangeLine[] | undefined => { const cost = p.length * q.length; if (cost > budget) { tooLong++; return undefined; } budget -= cost; return lineDiff(p.join("\n"), q.join("\n"), { context, maxLines: 1e6 }); };
  const texts: { k: string; hs: ChangeLine[][] }[] = [];
  for (const [k, p] of a.pages) {
    const q = b.pages.get(k); const was = Number(p.status), now = Number(q?.status); const eb = a.evBySource.get(str(p.url)) ?? [], ea = q ? b.evBySource.get(str(q.url)) ?? [] : [];
    if (!q) {
      if (was < 400 && !notCompared.earlierOnly.includes(k)) items.push({ area: "page", action: "removed", weight: 40, text: over ? `Nothing links to ${k} any more, so the later run did not reach it. It may still exist` : said("removed", "page", k), pages: [k], eb });
      continue;
    }
    if (was < 400 && (now === 404 || now === 410)) { items.push({ area: "page", action: "removed", weight: 66, text: over ? `Page gone: ${k} now answers ${now}` : `${k} answers ${now} in the second`, pages: [k], eb, ea }); continue; }
    if (was !== now && (was >= 400 || now >= 400)) items.push({ area: "page", action: "changed", weight: now >= 400 ? 75 : 45, text: over ? `${k} now answers ${now || "nothing"} (was ${was || "nothing"})` : `${k} answers ${was} in the first and ${now} in the second`, pages: [k], eb, ea });
    if (!p.hash || !q.hash || was >= 400 || now >= 400) continue;
    if (a.rendered.has(k) !== b.rendered.has(k)) { mixedRender++; continue; }
    const put = (key: string, make: (where: string, n: number) => Omit<ChangeItem, "level" | "evidence" | "pages">) => { const at = onPages.get(key) ?? { pages: [], eb: [], ea: [], make }; at.pages.push(k); if (at.eb.length < 6) at.eb.push(...eb); if (at.ea.length < 6) at.ea.push(...ea); onPages.set(key, at); };

    /* title and meta */
    const tp = str(p.title), tq = str(q.title);
    if (tp !== tq) put(`title ${tp} → ${tq}`, (w) => ({ area: "meta", action: "changed", weight: 46, text: `Page title ${W} ${w}`, before: tp, after: tq }));
    const mp = (p.meta && typeof p.meta === "object" ? p.meta : {}) as Record<string, unknown>, mq = (q.meta && typeof q.meta === "object" ? q.meta : {}) as Record<string, unknown>;
    const hide = (m: Record<string, unknown>) => /noindex/i.test(`${str(m.robots)} ${str(m.googlebot)}`);
    if (hide(mp) !== hide(mq)) put(`noindex ${hide(mq)}`, (w, n) => { const who = n === 1 ? w.replace(/^on /, "") : count(n, "page"), s = n === 1 ? "s" : ""; return { area: "meta", action: "changed", weight: 82, text: hide(mq) ? `${who} now ask${s} search engines not to list ${n === 1 ? "it" : "them"} (noindex)` : `${who} no longer ask${s} search engines to stay away (noindex)`, before: str(mp.robots), after: str(mq.robots) }; });
    for (const [m, label, weight] of [["description", "Page description", 32], ["content-security-policy", "Content security policy (in the page)", 60], ["link:canonical", "Canonical address", 30], ["generator", "Generator tag", 30]] as const) {
      const v = str(mp[m]), u = str(mq[m]); if (v !== u) put(`${m} ${v} → ${u}`, (w) => ({ area: "meta", action: !v ? "added" : !u ? "removed" : "changed", weight, text: `${label} ${!v ? "added" : !u ? "removed" : W} ${w}`, before: v || undefined, after: u || undefined }));
    }
    const social = [...new Set([...Object.keys(mp), ...Object.keys(mq)])].filter((m) => SOCIAL.test(m) && str(mp[m]) !== str(mq[m])).slice(0, 20);
    if (social.length) { const ls = social.flatMap((m): ChangeLine[] => [...(str(mp[m]) ? [{ kind: "-" as const, text: `${m}: ${str(mp[m])}` }] : []), ...(str(mq[m]) ? [{ kind: "+" as const, text: `${m}: ${str(mq[m])}` }] : [])]); put(`social ${JSON.stringify(ls)}`, (w) => ({ area: "meta", action: "changed", weight: 18, text: `Social preview ${W} ${w}: ${names(social.map((m) => clip(m, 60)))}`, lines: ls })); }

    /* forms */
    const forms = (v: View, pg: Page) => group(list(pg.forms, 50), (f) => `${str(f.method, 20).toUpperCase() || "GET"} ${place(v, str(f.action), false)}`);
    const fp = forms(a, p), fq = forms(b, q);
    type Field = Page["forms"][number]["fields"][number];
    const fname = (f: Field) => str(f.name, 120) || str(f.label, 120) || str(f.type, 40) || "a field without a name";
    const describe = (f: Field) => `${fname(f)} (${str(f.type, 40) || "text"}${f.required ? ", required" : ""})`;
    const secretField = (fs: Field[]) => fs.some((f) => /password|file/.test(str(f.type, 40)) || /card|cvc|cvv|iban|ssn/i.test(fname(f)));
    for (const [n, fs] of fq) if (!fp.has(n)) put(`form+ ${n}`, (w) => ({ area: "form", action: "added", weight: secretField(list(fs[0]!.fields)) ? 62 : 44, text: over ? `New form ${w}: ${n}` : `Form only in the second ${w}: ${n}`, lines: list(fs[0]!.fields, 60).map((f) => ({ kind: "+", text: describe(f) })) }));
    for (const [n, fs] of fp) {
      const gs = fq.get(n); if (!gs) { put(`form- ${n}`, (w) => ({ area: "form", action: "removed", weight: 42, text: over ? `Form gone ${w}: ${n}` : `Form only in the first ${w}: ${n}` })); continue; }
      const of = group(list(fs[0]!.fields, 200), fname), nf = group(list(gs[0]!.fields, 200), fname);
      const add = [...nf].filter(([f]) => !of.has(f)).map(([, f]) => f[0]!), del = [...of].filter(([f]) => !nf.has(f)).map(([f]) => f);
      const alter = [...nf].flatMap(([f, [g]]) => { const o = of.get(f)?.[0]; return !o ? [] : [...(str(o.type) !== str(g!.type) ? [`${f} is now ${str(g!.type, 40)} (was ${str(o.type, 40)})`] : []), ...(!!o.required !== !!g!.required ? [`${f} is ${over ? (g!.required ? "now required" : "no longer required") : g!.required ? "required only in the second" : "required only in the first"}`] : [])]; });
      const parts = [add.length && `added ${names(add.map(describe))}`, del.length && `removed ${names(del)}`, ...alter.slice(0, 8)].filter(Boolean);
      if (parts.length) put(`form ${n} ${parts.join("; ")}`, (w) => ({ area: "form", action: "changed", weight: secretField(add) ? 62 : 44, text: `Form ${W} ${w} (${n}): ${parts.join("; ")}` }));
    }

    /* copy and navigation */
    const cp = readCopy(p), cq = readCopy(q);
    if (cp && cq) {
      const add = [...cq.nav.keys()].filter((l) => !cp.nav.has(l)), del = [...cp.nav.keys()].filter((l) => !cq.nav.has(l)), moved = [...cq.nav].filter(([l, h]) => cp.nav.has(l) && place(a, cp.nav.get(l)!) !== place(b, h)).map(([l, h]) => `${l} ${over ? "now goes" : "goes"} to ${h}`);
      const parts = [add.length && `added ${names(add)}`, del.length && `removed ${names(del)}`, ...moved.slice(0, 6)].filter(Boolean);
      if (parts.length) put(`nav ${parts.join("; ")}`, (w) => ({ area: "navigation", action: "changed", weight: 45, text: `Navigation ${W} ${w}: ${parts.join("; ")}` }));
    }
    const [lp, lq] = cp && cq ? [cp.lines, cq.lines] : [headingsOf(p), headingsOf(q)]; if (lp.join("\n") === lq.join("\n")) continue;
    const cut = !!(cp?.cut || cq?.cut); if (cut) cutTexts++;
    const d = lineChanges(lp, lq, 1); if (d) texts.push({ k, hs: hunks(d, cut) });
    // what this page shares with others is told once, for all of them (below)
    if (d) for (const h of texts.at(-1)!.hs) {
      const del = h.filter((l) => l.kind === "-").map((l) => l.text), add = h.filter((l) => l.kind === "+").map((l) => l.text); const dp = del.flatMap((l) => pick(l, "price")), ap = add.flatMap((l) => pick(l, "price"));
      const only = (xs: string[], ys: string[]) => { const left = [...ys]; return xs.filter((v) => { const i = left.indexOf(v); if (i >= 0) left.splice(i, 1); return i < 0; }); };
      const od = only(dp, ap), oa = only(ap, dp); const before = del.join(" / ") || undefined, after = add.join(" / ") || undefined; const key = JSON.stringify(h);
      if (od.length || oa.length) put(`price ${key}`, (w) => ({ area: "price", action: !od.length ? "added" : !oa.length ? "removed" : "changed", weight: od.length && oa.length ? 80 : 60, text: od.length && oa.length ? `Price text ${W} ${w}: ${names(od)} → ${names(oa)}` : oa.length ? (over ? `New price text ${w}: ${names(oa)}` : `Price text only in the second ${w}: ${names(oa)}`) : over ? `Price text gone ${w}: ${names(od)}` : `Price text only in the first ${w}: ${names(od)}`, before, after, lines: h }));
      else if (del.length === 1 && add.length === 1 && del[0]!.replace(/\d[\d.,:/]*/g, "#") === add[0]!.replace(/\d[\d.,:/]*/g, "#")) put(`number ${key}`, (w) => ({ area: "text", action: "changed", weight: 12, text: `Only numbers ${Ws} in a line ${w}: ${names(only(pick(del[0]!, "number"), pick(add[0]!, "number")))} → ${names(only(pick(add[0]!, "number"), pick(del[0]!, "number")))}`, before, after, lines: h }));
      else put(`text ${key}`, (w) => ({ area: "text", action: "changed", weight: 36, text: `Text ${W} ${w}: ${lineCount(h)}`, before, after, lines: h }));
    }
  }
  // text found on one page only: one item per page rather than one per paragraph
  const perPage = new Map<string, { lines: ChangeLine[]; eb: string[]; ea: string[] }>();
  for (const [key, g] of onPages) {
    const n = g.pages.length, one = g.pages[0]!;
    if (n === 1 && key.startsWith("text ")) { const at = perPage.get(one) ?? { lines: [], eb: g.eb, ea: g.ea }; at.lines.push(...(g.make("", 1).lines ?? [])); perPage.set(one, at); continue; }
    items.push({ ...g.make(n === 1 ? `on ${one}` : `on ${n} pages`, n), pages: g.pages, eb: g.eb, ea: g.ea });
  }
  for (const [k, g] of perPage) { const del = g.lines.filter((l) => l.kind === "-"), add = g.lines.filter((l) => l.kind === "+"); items.push({ area: "text", action: "changed", weight: 36, text: `Text ${W} on ${k}: ${lineCount(g.lines)}`, ...(del.length <= 1 && add.length <= 1 ? { before: del[0]?.text, after: add[0]?.text } : {}), lines: g.lines, pages: [k], eb: g.eb, ea: g.ea }); }

  /* endpoints, third parties, routes, features */
  const evOf = (_: View, f: { evidence?: unknown }) => ids(f.evidence);
  const endpoints = (v: View) => group(list(v.inv.endpoints), (e) => `${e.method ? `${str(e.method, 20).toUpperCase()} ` : ""}${place(v, str(e.url), false)}`);
  const ea = endpoints(a), eb = endpoints(b);
  facts("endpoint", "endpoint", ea, eb, { weight: [60, 50], src: (_, e) => [{ source: str(e.foundIn) }], ev: evOf });
  const party = (v: View, h: string) => v.byHost.get(h) ?? [];
  facts("third-party", "third-party service", group(list(a.inv.thirdParties), (p) => str(p.host, 300)), group(list(b.inv.thirdParties), (p) => str(p.host, 300)), { weight: [70, 45], src: (v, p) => party(v, str(p.host, 300)).map((source) => ({ source })), ev: (v, p) => party(v, str(p.host, 300)).flatMap((u) => v.evBySource.get(u) ?? []).slice(0, 3) });
  const routes = (v: View, eps: Map<string, unknown>) => group(list(v.inv.routes).filter((r) => (r.via === "bundle" || r.via === "file-system" || r.via === "code") && !v.pages.has(str(r.route)) && ![...["", "GET ", "POST ", "PUT ", "PATCH ", "DELETE "]].some((m) => eps.has(m + str(r.route)))), (r) => str(r.route, 500));
  facts("route", "route in the code", routes(a, ea), routes(b, eb), { weight: [34, 28], src: (_, r) => [{ source: str(r.source).replace(/:\d+$/, "") }], ev: () => [] });
  const features = (v: View) => group(list(v.inv.features).filter((f) => !apps || f.category !== "App package"), (f) => str(f.name, 200).toLowerCase()); // those only sum up the structure, which is compared itself
  facts("feature", "feature", features(a), features(b), { weight: [33, 29], src: (v, f) => sources(v, f.evidence), ev: evOf, name: (_, f) => `${str(f.name, 200)} (inferred)`, gone: "no longer detected" });

  /* an app package: what its own files state */
  const records = new Map([a, b].map((v) => [v, apps ? list(v.inv.evidence, 20_000).filter((e) => /^app-p(?:ackage|ermission)$/.test(str(e.method, 200))) : []]));
  /** The merge step's record of what the summary says, found by its source and first words. */
  const proof = (v: View, source: string, says: string) => { const from = source.replace(/…$/, ""); return ids(records.get(v)!.find((x) => str(x.source).startsWith(from) && str(x.summary).startsWith(says))?.id); };
  const libs = new Set(apps ? [a, b].flatMap((v) => app(v).sdks.map((s) => s.name.toLowerCase())) : []);
  if (apps) {
    for (const [key, weight] of Object.entries(APP_FACTS)) {
      const [f, g] = [a, b].map((v) => app(v).facts.find((x) => x.key === key)); if (!f && !g || f?.value === g?.value) continue;
      if (!f || !g) { if (!permissionsRead(app(f ? b : a)) || app(f ? b : a).left?.facts) { withheld++; continue; } } // the file that states it was not read there
      const label = (g ?? f)!.label; const eb = f && proof(a, f.source, `${f.label}: `), ea = g && proof(b, g.source, `${g.label}: `);
      items.push({ area: "app", action: !f ? "added" : !g ? "removed" : "changed", weight, text: f && g ? `${label} ${W}: ${f.value} → ${g.value}` : over ? `${label} is ${g ? "now stated" : "no longer stated"}: ${(g ?? f)!.value}` : said(g ? "added" : "removed", label, (g ?? f)!.value), before: f?.value, after: g?.value, eb, ea });
    }
    for (const [from, to, action] of [[b, a, "added"], [a, b, "removed"]] as const) for (const s of app(from).sdks) {
      const same = (x: { name: string }) => str(x.name, 200).toLowerCase() === s.name.toLowerCase(); const other = app(to).sdks.find(same); const id = proof(from, s.source, s.name);
      if (other) { if (action === "added" && s.version && other.version && s.version !== other.version) items.push({ area: "technology", action: "changed", weight: major(other.version) !== major(s.version) ? 52 : 30, text: `${s.name} ${over ? "changed version" : "has different versions"}: ${other.version} → ${s.version}`, before: other.version, after: s.version, eb: proof(to, other.source, other.name), ea: id }); continue; }
      if (list(to.inv.technologies).some(same)) continue; // found there in another way
      if (!to.complete || app(to).left?.sdks || !(app(to).sdks.length || app(to).codeTree.length)) { withheld++; continue; }
      const watches = /^(?:ads|analytics)$/.test(s.category), what = `${SDK_CATEGORY[s.category]}; found by ${s.source}`;
      items.push({ area: "technology", action, weight: action === "added" ? (watches ? 72 : 48) : 40, text: said(action, "built-in library", `${s.name}${s.version ? ` ${s.version}` : ""}`, "no longer found"), ...(action === "added" ? { after: what, ea: id } : { before: what, eb: id }) });
    }
  }

  /* technologies and dependencies */
  const upgraded = new Set<string>();
  const drift = <T extends { version?: string }>(area: ChangeArea, xs: Map<string, T[]>, ys: Map<string, T[]>, name: (f: T) => string, w: [number, number], ev: (f: T) => string[]) => {
    for (const [k, fs] of ys) {
      const gs = xs.get(k); if (!gs) continue; const vs = (l: T[]) => [...new Set(l.map((f) => str(f.version, 80)).filter(Boolean))].sort(); const v = vs(gs), u = vs(fs); if (!v.length || !u.length || v.join() === u.join() || (area === "dependency" && upgraded.has(k.slice(k.indexOf(":") + 1)))) continue;
      upgraded.add(k); items.push({ area, action: "changed", weight: major(v[0]!) !== major(u[0]!) ? w[0] : w[1], text: `${name(fs[0]!)} ${over ? "changed version" : "has different versions"}: ${names(v, 3)} → ${names(u, 3)}`, before: v.join(", "), after: u.join(", "), eb: ev(gs[0]!), ea: ev(fs[0]!) });
    }
  };
  const tech = (v: View) => group(list(v.inv.technologies).filter((x) => !libs.has(str(x.name, 200).toLowerCase())), (x) => str(x.name, 200).toLowerCase()); const ta = tech(a), tb = tech(b);
  facts("technology", "technology", ta, tb, { weight: [48, 40], src: (v, x) => sources(v, x.evidence), ev: evOf, name: (_, x) => `${str(x.name, 200)}${x.version ? ` ${str(x.version, 80)}` : ""}`, gone: "no longer detected" });
  drift("technology", ta, tb, (x) => str(x.name, 200), [52, 30], (x) => ids(x.evidence));
  const deps = (v: View) => group(list(v.inv.dependencies, 20_000), (d) => `${str(d.ecosystem, 40)}:${str(d.name, 300).toLowerCase()}`); const da = deps(a), db = deps(b); const dname = (d: { name: string; ecosystem: string }) => `${str(d.name, 300)} (${str(d.ecosystem, 40)})`;
  facts("dependency", "dependency", da, db, { weight: [31, 24], src: (v, d) => (d.evidence ? sources(v, d.evidence) : [{ source: str(d.source) }]), ev: evOf, name: (_, d) => dname(d) });
  drift("dependency", da, db, dname, [35, 20], (d) => ids(d.evidence));

  /* advisories: only where the same check ran in both */
  type Adv = { pkg: string; version: string; ids: string[]; severity: string };
  const advisories = (v: View, osv: boolean): Adv[] => [
    ...list(v.inv.libraries).flatMap((l) => list(l.vulnerabilities, 200).map((u) => ({ pkg: str(l.npmname, 200) || str(l.component, 200), version: str(l.version, 80), ids: ids(u.ids), severity: str(u.severity, 20) }))),
    ...(osv ? list(v.inv.vulnerabilities?.items).map((u) => ({ pkg: str(u.package, 200), version: str(u.version, 80), ids: ids(u.ids), severity: str(u.severity, 20) })) : []),
  ].filter((x) => x.pkg && x.ids.length).slice(0, 5000);
  const osv = !!a.inv.vulnerabilities && !!b.inv.vulnerabilities;
  if ((a.libraries && b.libraries) || osv) {
    const aa = group(advisories(a, osv), (v) => `${v.pkg} ${v.ids[0]}`), ab = group(advisories(b, osv), (v) => `${v.pkg} ${v.ids[0]}`);
    const had = new Set([...[...aa.values()].flat().map((o) => `${o.pkg}@${o.version}`), ...list(a.inv.libraries).map((l) => `${str(l.npmname, 200) || str(l.component, 200)}@${str(l.version, 80)}`), ...list(a.inv.dependencies, 20_000).map((d) => `${str(d.name, 200)}@${str(d.version, 80)}`)]);
    const present = new Set([...list(b.inv.libraries).map((l) => str(l.npmname, 200) || str(l.component, 200)), ...list(b.inv.dependencies, 20_000).map((d) => str(d.name, 200))]);
    for (const [k, [v]] of ab) if (!aa.has(k)) items.push({ area: "advisory", action: "added", weight: sev(v!.severity)[0], text: over && had.has(`${v!.pkg}@${v!.version}`) ? `An advisory now covers ${v!.pkg} ${v!.version} (${names(v!.ids, 3)}). The version did not change; the advisory data did` : `Known advisory for ${v!.pkg} ${v!.version}: ${names(v!.ids, 3)}` });
    // gone means the package is still there in another version, or both runs looked everywhere
    for (const [k, [v]] of aa) if (!ab.has(k)) { if (!b.complete && !present.has(v!.pkg)) { withheld++; continue; } items.push({ area: "advisory", action: "removed", weight: sev(v!.severity)[1], text: `Advisory no longer applies to ${v!.pkg}: ${names(v!.ids, 3)}` }); }
  }

  /* permissions, wherever a package step recorded them (findings and evidence) */
  const means = new Map<string, string>(); // in plain words, where the package step knew it
  const permissions = (v: View) => {
    const out = new Map<string, string[]>(); if (v.web) return out;
    const evidence = list(v.inv.evidence, 20_000), listed = evidence.filter((e) => /^app-p(?:ackage|ermission)$/.test(str(e.method, 200)));
    const add = (name: string, ev: string[]) => { const n = name.slice(0, 200); if (n && out.size < 2000) out.set(n, [...(out.get(n) ?? []), ...ev].slice(0, 3)); };
    const scan = (s: string, ev: string[]) => { for (const w of s.split(/[^\w.]+/)) if (/\.permission\.[A-Z]/.test(w) || /^NS[A-Z][A-Za-z]+UsageDescription$/.test(w)) add(w.replace(/\.+$/, ""), ev); };
    // an app package has a record for each permission; other texts name permissions too that the app only asks of its callers
    if (listed.length) { for (const e of listed) if (e.method === "app-permission") { const name = str(e.snippet); add(name, ids(e.id)); means.set(name, str(e.summary).slice(name.length + 2)); } return out; }
    for (const f of list(v.inv.findings)) scan(`${str(f.title)} ${str(f.detail)}`, ids(f.evidence));
    for (const e of evidence) { scan(`${str(e.summary)} ${str(e.snippet)} ${str(e.source)}`, ids(e.id)); if (/permission/i.test(str(e.method, 200)) && !/\.permission\.|UsageDescription/.test(str(e.summary))) add(str(e.summary).split(/[:—(]/)[0]!.replace(/^permission\s+/i, "").trim(), ids(e.id)); }
    return out;
  };
  const summed = apps && !ka!.left?.permissions && !kb!.left?.permissions; const risky = new Set<string>(); // a list that was cut says nothing about what is missing from it
  const stated = (v: View) => new Map(app(v).permissions.map((x) => { means.set(x.name, x.meaning); if (x.risk === "sensitive") risky.add(x.name); return [x.name, proof(v, x.source, x.name)]; }));
  const pa = summed ? stated(a) : permissions(a), pb = summed ? stated(b) : permissions(b); const told = new Set<string>();
  const saw = (v: View) => v.complete && (!apps || permissionsRead(app(v)));
  if (!a.web && !b.web) {
    for (const [p, ev] of pb) if (!pa.has(p)) { told.add(p); if (!saw(a)) { withheld++; continue; } items.push({ area: "permission", action: "added", weight: risky.has(p) || SENSITIVE.test(p) ? 95 : 64, text: said("added", "permission", p), after: means.get(p) || undefined, ea: ev }); }
    for (const [p, ev] of pa) if (!pb.has(p)) { told.add(p); if (!saw(b)) { withheld++; continue; } items.push({ area: "permission", action: "removed", weight: 44, text: said("removed", "permission", p), before: means.get(p) || undefined, eb: ev }); }
  }

  /* findings, matched by what they say */
  const findings: ChangeReport["findings"] = { gone: 0, added: 0, changed: 0, still: [] };
  const fkey = (f: Finding) => `${str(f.area, 40)} ${/^Cookie “[^”]{0,200}”/.exec(str(f.title))?.[0] ?? str(f.title).replace(/^\d+ /, "").replace(/payload is [\d.]+ [KMG]?B/, "payload")}`;
  const real = (v: View) => group(list(v.inv.findings).filter((f) => str(f.title) && !ABOUT_THE_RUN.test(str(f.title))), fkey);
  const fsrc = (v: View, f: Finding) => { const s = sources(v, f.evidence)[0]?.source ?? ""; return unhashed(place(v, s, false)); };
  const fa = real(a), fb = real(b);
  const mentions = (f: Finding) => { const s = `${str(f.title)} ${str(f.detail)}`; return [...told].slice(0, 100).some((p) => s.includes(p)); };
  for (const k of new Set([...fb.keys(), ...fa.keys()])) {
    const olds = (fa.get(k) ?? []).map((f) => ({ f, at: fsrc(a, f) })), news = fb.get(k) ?? []; const single = olds.length === 1 && news.length === 1;
    for (const f of news) {
      const at = fsrc(b, f); const i = single ? 0 : olds.findIndex((o) => o.at === at); const label = `${str(f.area, 40)} finding`; const s = str(f.severity, 20);
      if (i < 0) { if (mentions(f)) continue; if (!looked(b, a, sources(b, f.evidence), false)) { withheld++; continue; } findings.added++; items.push({ area: "finding", action: "added", weight: sev(s)[0], text: said("added", label, str(f.title)), after: str(f.detail) || undefined, ea: ids(f.evidence) }); continue; }
      const o = olds.splice(i, 1)[0]!.f; const [td, tn] = [str(o.title), str(f.title)]; const short = str(o.detail).length < 200 && !/\n/.test(str(o.detail) + str(f.detail)) && str(f.detail).length < 200 && str(o.detail) !== str(f.detail);
      // counts move with the number of pages read, so they only mean something when both runs read everything
      if ((td !== tn || short) && a.complete && b.complete) { findings.changed++; items.push({ area: "finding", action: "changed", weight: Math.max(14, sev(s)[1] - 20), text: `${cap(label)} ${over ? "changed" : "differs"}: ${td !== tn ? `${td} → ${tn}` : tn}`, before: td !== tn ? td : str(o.detail), after: td !== tn ? tn : str(f.detail), eb: ids(o.evidence), ea: ids(f.evidence) }); }
      else if (findings.still.length < 200) findings.still.push({ area: show(str(f.area, 40)), severity: show(s), title: show(tn, 300) });
    }
    for (const { f: o } of olds) { if (mentions(o)) continue; if (!looked(a, b, sources(a, o.evidence), true)) { withheld++; continue; } findings.gone++; items.push({ area: "finding", action: "removed", weight: sev(str(o.severity, 20))[1], text: said("removed", `${str(o.area, 40)} finding`, str(o.title), "no longer reported"), before: str(o.detail) || undefined, eb: ids(o.evidence) }); }
  }

  /* design */
  const sa = a.inv.designTokens, sb = b.inv.designTokens;
  if (sa && sb && a.fetchAssets && b.fetchAssets) {
    const both = a.complete && b.complete;
    for (const [field, noun, max, weight] of [["fonts", "Fonts", 8, 34], ["colors", "Colours", 24, 26]] as const) {
      const va = list(sa[field], 100).map((x) => str(x.value, 100)), vb = list(sb[field], 100).map((x) => str(x.value, 100)); if (!both) continue;
      // only the most used are stored: missing from a full list may just mean less used
      const add = va.length < max ? vb.filter((x) => !va.includes(x)) : [], del = vb.length < max ? va.filter((x) => !vb.includes(x)) : [];
      if (add.length || del.length) items.push({ area: "design", action: "changed", weight, text: `${noun} ${Ws}: ${[add.length && `added ${names(add)}`, del.length && `removed ${names(del)}`].filter(Boolean).join("; ")}`, lines: [...del.map((text) => ({ kind: "-" as const, text })), ...add.map((text) => ({ kind: "+" as const, text }))] });
    }
    const vars = (d: typeof sa) => new Map(Object.entries(d.variables && typeof d.variables === "object" ? d.variables : {}).slice(0, 1000).map(([k, v]) => [k.slice(0, 120), str(v, 200)])); const xa = vars(sa), xb = vars(sb); const ls: ChangeLine[] = [], changed: string[] = [];
    for (const k of new Set([...xa.keys(), ...xb.keys()])) { const v = xa.get(k), u = xb.get(k); if (v === u || (v === undefined && (!both || xa.size >= 300)) || (u === undefined && (!both || xb.size >= 300))) continue; changed.push(k); if (v !== undefined) ls.push({ kind: "-", text: `${k}: ${v}` }); if (u !== undefined) ls.push({ kind: "+", text: `${k}: ${u}` }); }
    if (changed.length) items.push({ area: "design", action: "changed", weight: 16, text: `Design variables ${Ws}: ${names(changed)}`, lines: ls });
  }

  /* files the site loads */
  const KIND: Record<string, string> = { script: "scripts", style: "stylesheets", image: "images", font: "fonts", media: "media files", wasm: "WebAssembly files", worker: "workers", manifest: "manifests", document: "documents" };
  const size = (xs: Asset[]) => (xs.every((x) => Number.isFinite(x.bytes)) ? xs.reduce((n, x) => n + x.bytes!, 0) : undefined);
  const added = new Map<string, string[]>(), gone = new Map<string, string[]>(), renewed: string[] = []; const put = (m: Map<string, string[]>, k: string, v: string) => { const at = m.get(k); if (at) at.push(v); else m.set(k, [v]); };
  const refs = (xs: Asset[]): Src[] => xs.map((x) => ({ source: str(x.url) }));
  for (const [k, xs] of b.assetNames) {
    const kind = k.slice(0, k.indexOf(" ")), name = k.slice(kind.length + 1); if (!KIND[kind]) continue; const olds = a.assetNames.get(k);
    if (!olds) { if (looked(b, a, refs(xs), false)) put(added, kind, name); else withheld++; continue; }
    const s0 = size(olds), s1 = size(xs); if (s0 === undefined || s1 === undefined) continue;
    if (Math.abs(s1 - s0) >= 4096 && Math.abs(s1 - s0) >= s0 * 0.1) items.push({ area: "asset", action: "changed", weight: 25, text: `${cap(KIND[kind]!.replace(/s$/, ""))} size ${W}: ${name}, ${formatBytes(s0)} → ${formatBytes(s1)}`, before: formatBytes(s0), after: formatBytes(s1), eb: a.evBySource.get(str(olds[0]!.url)), ea: b.evBySource.get(str(xs[0]!.url)) });
    else { const hs = (l: Asset[]) => l.map((x) => str(x.hash, 100)).sort().join(); if (hs(olds) && hs(xs) && hs(olds) !== hs(xs)) renewed.push(name); }
  }
  for (const [k, xs] of a.assetNames) if (!b.assetNames.has(k) && KIND[k.slice(0, k.indexOf(" "))]) { if (looked(a, b, refs(xs), true)) put(gone, k.slice(0, k.indexOf(" ")), k.slice(k.indexOf(" ") + 1)); else withheld++; }
  for (const [m, action, sign, weight] of [[added, "added", "+", 21], [gone, "removed", "-", 17]] as const) for (const [kind, xs] of m) items.push({ area: "asset", action, weight, text: said(action, KIND[kind]!, String(xs.length)), lines: xs.map((text) => ({ kind: sign, text })) });
  if (renewed.length) items.push({ area: "asset", action: "changed", weight: 10, text: `Same name, ${over ? "new" : "different"} content: ${count(renewed.length, "file")}`, lines: renewed.map((text) => ({ kind: "+", text })) });

  /* source files */
  const files = (v: View) => new Map(list(v.inv.files, 50_000).filter((f) => f.provenance !== "reconstructed" && str(f.path)).map((f) => [str(f.path), f])); const ga = files(a), gb = files(b);
  if (ga.size && gb.size) {
    const news = [...gb.keys()].filter((f) => !ga.has(f)), olds = [...ga.keys()].filter((f) => !gb.has(f)), diff = [...gb.keys()].filter((f) => ga.has(f) && str(ga.get(f)!.hash) !== str(gb.get(f)!.hash));
    for (const [n, f] of diff.entries()) {
      if (n >= 40) { items.push({ area: "file", action: "changed", weight: 21, text: `${count(diff.length - n, "more file", "more files")} ${over ? "changed" : "differ"}`, lines: diff.slice(n).map((text) => ({ kind: "+", text })) }); break; }
      const [o, w] = [ga.get(f)!, gb.get(f)!]; const [ol, nl] = [str(o.content, 400_000).split("\n"), str(w.content, 400_000).split("\n")];
      const d = o.content && w.content && !/(?:lock\.json|lock\.yaml|\.lock)$/.test(f) ? lineChanges(ol, nl, 1) : undefined; const moved = d?.filter((l) => l.kind !== " ") ?? [];
      items.push({ area: "file", action: "changed", weight: 22, text: `${f} ${W}${moved.length ? `: ${lineCount(moved)}` : ""}`, lines: moved.length ? d : undefined });
    }
    for (const [xs, v, action, noun, weight, sign] of [[news, a, "added", "files", 20, "+"], [olds, b, "removed", "files", 18, "-"]] as const) if (xs.length) { if (!v.complete) withheld += xs.length; else items.push({ area: "file", action, weight, text: said(action, noun, names(xs)), lines: xs.length > 6 ? xs.map((text) => ({ kind: sign, text })) : undefined }); }
  }

  /* limits, order, redaction */
  if (mixedRender) limits.splice(over ? 0 : 1, 0, `${count(mixedRender, "page was", "pages were")} opened in a browser in only one of the runs, so ${mixedRender === 1 ? "its" : "their"} text, title and forms are not compared.`);
  if (withheld) limits.push(`${count(withheld, "other thing was", "other things were")} found only where one of the runs did not look, so ${withheld === 1 ? "it is" : "they are"} not called new or gone.`);
  if (cutTexts) limits.push(`Only the first part of ${count(cutTexts, "long page")} is stored, so changes further down ${cutTexts === 1 ? "that page" : "those pages"} are not seen.`);
  if (tooLong) limits.push(`${count(tooLong, "text was", "texts were")} too long to compare line by line.`);
  items.sort((p, q) => q.weight - p.weight);
  const kept: ChangeItem[] = items.slice(0, MAX_ITEMS).map(({ eb: before, ea: after, lines, before: was, after: now, pages, text, ...i }) => {
    const some = lines?.slice(0, MAX_LINES); const level: ChangeLevel = i.weight >= 70 ? "high" : i.weight >= 45 ? "medium" : i.weight >= 25 ? "low" : "info";
    return { ...i, level, text: show(text), ...(was ? { before: show(was) } : {}), ...(now ? { after: show(now) } : {}), ...(some?.length ? { lines: some.map((l) => ({ kind: l.kind, text: show(l.text) })) } : {}), ...(lines && lines.length > MAX_LINES ? { moreLines: lines.length - MAX_LINES } : {}), ...(pages ? { pages: pages.slice(0, 100).map((p) => show(p, 300)) } : {}), evidence: { before: ids(before ?? []).map((x) => show(x)), after: ids(after ?? []).map((x) => show(x)) } };
  });
  const counts = new Map<ChangeArea, number>(); for (const i of items) counts.set(i.area, (counts.get(i.area) ?? 0) + 1);
  const who = (v: View) => ({ id: str(v.inv.id, 200), name: show(str(v.inv.name), 200), startedAt: show(str(v.inv.startedAt, 40)) });
  return {
    sameTarget: over, earlier: who(a), later: who(b), limits: limits.map((l) => show(l)), items: kept, total: items.length, dropped: items.length - kept.length, findings,
    summary: items.length ? `${count(items.length, over ? "change" : "difference")}: ${[...counts].map(([k, n]) => `${n} ${changeAreaLabel(k, n)}`).join(", ")}.` : over ? "Nothing changed in what both runs read." : "No differences in what both analyses read.",
    notCompared: { earlierOnly: notCompared.earlierOnly.slice(0, 200).map((p) => show(p, 300)), laterOnly: notCompared.laterOnly.slice(0, 200).map((p) => show(p, 300)) },
  };
}

/** The report as Markdown: limits first, then the ranked list. Everything from the target is escaped. */
export function changesMarkdown(r: ChangeReport): string {
  const day = (s: string) => mdEsc(s.slice(0, 16).replace("T", " ")); const run = (x: ChangeReport["earlier"]) => `${mdEsc(x.name)}, ${day(x.startedAt)} UTC (\`${x.id.replace(/`/g, "'")}\`)`;
  const refs = (xs: string[]) => xs.map((x) => `\`${x.replace(/`/g, "'")}\``).join(" ");
  const out = [r.sameTarget ? `# What changed: ${mdEsc(r.later.name)}` : `# ${mdEsc(r.earlier.name)} compared with ${mdEsc(r.later.name)}`, "", `- ${r.sameTarget ? "Earlier" : "First"}: ${run(r.earlier)}`, `- ${r.sameTarget ? "Later" : "Second"}: ${run(r.later)}`, "", r.summary, ""];
  out.push("## Limits", "", ...[...r.limits, CHANGES_SCOPE_NOTE].map((l) => `- ${mdEsc(l)}`), "");
  if (r.items.length) out.push("## Changes", "");
  for (const i of r.items) {
    out.push(`- **${cap(i.level)}** ${mdEsc(i.text)}`);
    if (i.before) out.push(`  - Before: ${mdEsc(i.before)}`); if (i.after) out.push(`  - After: ${mdEsc(i.after)}`);
    if (!i.before && !i.after) for (const l of i.lines ?? []) if (l.kind !== " ") out.push(`  - ${l.kind === "+" ? "Added" : "Removed"}: ${mdEsc(l.text)}`);
    if (i.moreLines) out.push(`  - ${i.moreLines} more lines`);
    if (i.pages && i.pages.length > 1) out.push(`  - Pages: ${mdEsc(names(i.pages, 20))}`);
    if (i.evidence.before.length || i.evidence.after.length) out.push(`  - Evidence: ${[i.evidence.before.length && `earlier ${refs(i.evidence.before)}`, i.evidence.after.length && `later ${refs(i.evidence.after)}`].filter(Boolean).join("; ")}`);
  }
  if (r.dropped) out.push(`- ${r.dropped} lighter changes are not listed.`);
  if (r.findings.still.length) out.push("", "## Findings still there", "", ...r.findings.still.map((f) => `- ${mdEsc(f.title)} (${mdEsc(f.area)}, ${mdEsc(f.severity)})`));
  for (const [title, xs] of [[r.sameTarget ? "Pages only the earlier run read" : "Pages only read in the first", r.notCompared.earlierOnly], [r.sameTarget ? "Pages only the later run read" : "Pages only read in the second", r.notCompared.laterOnly]] as const) if (xs.length) out.push("", `## ${title}`, "", ...xs.map((p) => `- ${mdEsc(p)}`));
  return `${out.join("\n")}\n`;
}
