/**
 * Developer tools (pure, isomorphic): JSON, JWT, encoders, regex, timestamps, colours, number bases, case styles, URLs,
 * JSON → TypeScript, cron. Every function is deterministic so the Dev Tools page and the tests share one implementation.
 */
import { parse as parseYaml, stringify as yamlStringify } from "yaml";

export type Result<T> = { ok: true; value: T } | { ok: false; error: string };
const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const fail = <T = never>(e: unknown): Result<T> => ({ ok: false, error: e instanceof Error ? e.message : String(e) });

// ---------- JSON ----------
/** Where a JSON.parse error points, as 1-based line/column (engines report "position N"). */
export function jsonErrorAt(text: string, message: string): { line: number; column: number } | undefined {
  const m = /position (\d+)/i.exec(message) ?? /at (\d+)/.exec(message); if (!m) return undefined;
  const pos = Number(m[1]); const before = text.slice(0, pos).split("\n");
  return { line: before.length, column: before[before.length - 1]!.length + 1 };
}
export function formatJson(text: string, indent: number | "min" = 2, sortKeys = false): Result<string> {
  try {
    JSON.parse(text); // validates, and gives the error position
    return ok(reprintJson(text, indent === "min" ? 0 : indent, sortKeys));
  } catch (e) { const at = jsonErrorAt(text, (e as Error).message); return fail(at ? `${(e as Error).message} (line ${at.line}, column ${at.column})` : e); }
}
/** Re-emit valid JSON from its own tokens: JSON.parse would round 64-bit ids, turn 1e400 into null and drop repeated keys. */
function reprintJson(text: string, indent: number, sortKeys: boolean): string {
  let i = 0; const nl = (depth: number) => (indent ? `\n${" ".repeat(indent * depth)}` : "");
  const ws = () => { while (text.charCodeAt(i) <= 32) i++; };
  const str = () => { const s = i++; while (text[i] !== '"') i += text[i] === "\\" ? 2 : 1; return JSON.parse(text.slice(s, ++i)) as string; };
  const value = (depth: number): string => {
    ws(); const open = text[i];
    if (open === '"') return JSON.stringify(str());
    if (open !== "{" && open !== "[") { const s = i; while (i < text.length && !" \t\r\n,]}".includes(text[i]!)) i++; return text.slice(s, i); }
    const obj = open === "{", close = obj ? "}" : "]"; const items: { key: string; out: string }[] = []; i++; ws();
    while (text[i] !== close) {
      const key = obj ? str() : ""; if (obj) { ws(); i++; }
      items.push({ key, out: value(depth + 1) }); ws(); if (text[i] === ",") { i++; ws(); }
    }
    i++; if (!items.length) return open + close;
    if (obj && sortKeys) items.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    return `${open}${items.map((x) => `${nl(depth + 1)}${obj ? `${JSON.stringify(x.key)}:${indent ? " " : ""}` : ""}${x.out}`).join(",")}${nl(depth)}${close}`;
  };
  return value(0);
}
/** Integers too big for a double become BigInt where the engine exposes their source text. */
const bigInts = (_: string, v: unknown, c?: { source?: string }) => (typeof v === "number" && !Number.isSafeInteger(v) && c?.source && /^-?\d+$/.test(c.source) ? BigInt(c.source) : v);
export const jsonToYaml = (text: string): Result<string> => { try { return ok(yamlStringify(JSON.parse(text, bigInts))); } catch (e) { return fail(e); } };
export const yamlToJson = (text: string, indent = 2): Result<string> => { try { return ok(JSON.stringify(parseYaml(text), null, indent)); } catch (e) { return fail(e); } };

/** TypeScript interfaces describing a JSON sample (arrays merge their element shapes; optional when missing in some). */
export function jsonToTypeScript(text: string, rootName = "Root"): Result<string> {
  let data: unknown; try { data = JSON.parse(text); } catch (e) { return fail(e); }
  const out: string[] = []; const names = new Set<string>();
  const pascal = (s: string) => (s.replace(/[^A-Za-z0-9]+(.)?/g, (_, c: string | undefined) => (c ? c.toUpperCase() : "")).replace(/^./, (c) => c.toUpperCase()) || "Item").replace(/^(\d)/, "_$1");
  const unique = (n: string) => { let x = n, i = 2; while (names.has(x)) x = `${n}${i++}`; names.add(x); return x; };
  const key = (k: string) => (/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k));
  const typeOf = (v: unknown, hint: string): string => {
    if (v === null) return "null";
    if (Array.isArray(v)) {
      if (!v.length) return "unknown[]";
      const objs = v.filter((x) => x && typeof x === "object" && !Array.isArray(x)) as Record<string, unknown>[];
      const others = [...new Set(v.filter((x) => !(x && typeof x === "object" && !Array.isArray(x))).map((x) => typeOf(x, hint)))];
      const parts = [...(objs.length ? [objectType(objs, hint.replace(/s$/, "") || "Item")] : []), ...others];
      return parts.length === 1 ? `${parts[0]}[]` : `(${parts.join(" | ")})[]`;
    }
    if (typeof v === "object") return objectType([v as Record<string, unknown>], hint);
    return typeof v === "number" || typeof v === "string" || typeof v === "boolean" ? typeof v : "unknown";
  };
  const objectType = (samples: Record<string, unknown>[], hint: string): string => {
    const name = unique(pascal(hint)); const keys = [...new Set(samples.flatMap((s) => Object.keys(s)))];
    const lines = keys.map((k) => {
      const present = samples.filter((s) => k in s); const types = [...new Set(present.map((s) => typeOf(s[k], k)))];
      return `  ${key(k)}${present.length < samples.length ? "?" : ""}: ${types.join(" | ")};`;
    });
    out.push(`export interface ${name} {\n${lines.join("\n")}\n}`); return name;
  };
  const root = typeOf(data, rootName);
  if (!(data && typeof data === "object" && !Array.isArray(data))) out.push(`export type ${pascal(rootName)} = ${root};`);
  return ok(out.reverse().join("\n\n"));
}

// ---------- encoders ----------
export function base64Encode(text: string, urlSafe = false): string {
  const bytes = new TextEncoder().encode(text); let bin = ""; for (const b of bytes) bin += String.fromCharCode(b);
  const s = btoa(bin); return urlSafe ? s.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") : s;
}
export function base64Decode(b64: string): Result<string> {
  try {
    let s = b64.trim().replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/"); while (s.length % 4) s += "=";
    const bin = atob(s); const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return ok(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch (e) { return fail((e as Error).name === "TypeError" ? "Decoded bytes aren't valid UTF-8 text" : "Not valid Base64"); }
}
/** Lone surrogates (half an emoji) become U+FFFD: encodeURIComponent throws on them. */
export const urlEncode = (s: string) => encodeURIComponent(s.replace(/\p{Surrogate}/gu, "\ufffd"));
export const urlDecode = (s: string): Result<string> => { try { return ok(decodeURIComponent(s.replace(/\+/g, " "))); } catch (e) { return fail(e); } };
const ENT: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const htmlEscape = (s: string) => s.replace(/[&<>"']/g, (c) => ENT[c]!);
/** Like browsers: NUL, surrogates and anything past U+10FFFF become U+FFFD. */
const codePoint = (n: number) => (n > 0 && n <= 0x10ffff && (n < 0xd800 || n > 0xdfff) ? String.fromCodePoint(n) : "\ufffd");
export const htmlUnescape = (s: string) => s.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (m, e: string) => {
  const l = e.toLowerCase();
  if (l.startsWith("#x")) return codePoint(parseInt(l.slice(2), 16));
  if (l.startsWith("#")) return codePoint(parseInt(l.slice(1), 10));
  return ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " } as Record<string, string>)[l] ?? m;
});

// ---------- JWT ----------
export interface DecodedJwt { header: Record<string, unknown>; payload: Record<string, unknown>; signature: string; issuedAt?: string; expiresAt?: string; expired?: boolean; notBefore?: string }
/** Decode (never verify) a JWT. `now` is injectable for tests. */
export function decodeJwt(token: string, now = Date.now()): Result<DecodedJwt> {
  const parts = token.trim().split("."); if (parts.length !== 3) return fail("A JWT has three dot-separated parts");
  const part = (s: string, what: string) => { const d = base64Decode(s); if (!d.ok) throw new Error(`${what} isn't Base64url`); let v: unknown; try { v = JSON.parse(d.value); } catch { throw new Error(`${what} isn't JSON`); } if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error(`${what} isn't a JSON object`); return v as Record<string, unknown>; };
  try {
    const header = part(parts[0]!, "Header"); const payload = part(parts[1]!, "Payload");
    const iso = (n: unknown) => (typeof n === "number" ? (Math.abs(n) <= 8.64e12 ? new Date(n * 1000).toISOString() : `${n} (not a valid date)`) : undefined);
    return ok({ header, payload, signature: parts[2]!, issuedAt: iso(payload.iat), expiresAt: iso(payload.exp), notBefore: iso(payload.nbf), expired: typeof payload.exp === "number" ? payload.exp * 1000 < now : undefined });
  } catch (e) { return fail(e); }
}

// ---------- regex ----------
export interface RegexMatch { index: number; end: number; text: string; groups: (string | undefined)[]; named?: Record<string, string | undefined> }
export function regexMatches(pattern: string, flags: string, text: string, limit = 1000): Result<RegexMatch[]> {
  let re: RegExp; try { re = new RegExp(pattern, flags.includes("g") ? flags : flags + "g"); } catch (e) { return fail(e); }
  const out: RegexMatch[] = [];
  for (const m of text.matchAll(re)) { out.push({ index: m.index!, end: m.index! + m[0].length, text: m[0], groups: m.slice(1), named: m.groups ? { ...m.groups } : undefined }); if (out.length >= limit) break; }
  return ok(out);
}
export function regexReplace(pattern: string, flags: string, text: string, replacement: string): Result<string> {
  try { return ok(text.replace(new RegExp(pattern, flags), replacement)); } catch (e) { return fail(e); }
}

// ---------- time ----------
export interface TimeInfo { iso: string; utc: string; unixSeconds: number; unixMs: number; relative: string }
/** Parse Unix seconds, milliseconds (13 digits), microseconds (16), nanoseconds (19) or any date string. */
export function parseTime(input: string, now = Date.now()): Result<TimeInfo> {
  const s = input.trim(); if (!s) return fail("Enter a timestamp or date");
  const n = Number(s); const ms = /^-?\d+(?:\.\d+)?$/.test(s) ? (Math.abs(n) >= 1e17 ? n / 1e6 : Math.abs(n) >= 1e14 ? n / 1e3 : Math.abs(n) >= 1e11 ? n : n * 1000) : Date.parse(s);
  if (!Number.isFinite(ms)) return fail("Not a date or Unix timestamp");
  const d = new Date(ms); if (Number.isNaN(d.getTime())) return fail("Out of range");
  return ok({ iso: d.toISOString(), utc: d.toUTCString(), unixSeconds: Math.floor(ms / 1000), unixMs: Math.round(ms), relative: relativeTime(ms - now) });
}
export function relativeTime(deltaMs: number): string {
  const a = Math.abs(deltaMs); const units: [number, string][] = [[31536e6, "year"], [2592e6, "month"], [864e5, "day"], [36e5, "hour"], [6e4, "minute"], [1e3, "second"]];
  for (const [u, name] of units) if (a >= u) { const v = Math.round(a / u); return deltaMs < 0 ? `${v} ${name}${v === 1 ? "" : "s"} ago` : `in ${v} ${name}${v === 1 ? "" : "s"}`; }
  return "now";
}

// ---------- colour ----------
export interface Rgb { r: number; g: number; b: number; a: number }
export function parseColor(input: string): Result<Rgb> {
  const s = input.trim().toLowerCase();
  let m = /^#?([\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/.exec(s);
  if (m) { let h = m[1]!; if (h.length <= 4) h = [...h].map((c) => c + c).join(""); const n = (i: number) => parseInt(h.slice(i, i + 2), 16); return ok({ r: n(0), g: n(2), b: n(4), a: h.length === 8 ? Math.round((n(6) / 255) * 100) / 100 : 1 }); }
  const alpha = (x?: string) => (x ? Math.min(1, parseFloat(x) / (x.endsWith("%") ? 100 : 1)) : 1); const clamp = (n: number, max: number) => Math.max(0, Math.min(max, n));
  m = /^rgba?\(\s*(-?[\d.]+%?)[\s,]+(-?[\d.]+%?)[\s,]+(-?[\d.]+%?)(?:[\s,/]+([\d.]+%?))?\s*\)$/.exec(s);
  if (m) { const c = (x: string) => Math.round(clamp(parseFloat(x) * (x.endsWith("%") ? 2.55 : 1), 255)); const v = { r: c(m[1]!), g: c(m[2]!), b: c(m[3]!), a: alpha(m[4]) }; if (Object.values(v).every(Number.isFinite)) return ok(v); }
  m = /^hsla?\(\s*(-?[\d.]+)(?:deg)?[\s,]+([\d.]+)%[\s,]+([\d.]+)%(?:[\s,/]+([\d.]+%?))?\s*\)$/.exec(s);
  if (m) { const h = Number(m[1]), v = { ...hslToRgb(((h % 360) + 360) % 360, clamp(Number(m[2]), 100), clamp(Number(m[3]), 100)), a: alpha(m[4]) }; if (Object.values(v).every(Number.isFinite)) return ok(v); }
  return fail("Use #rgb, #rrggbb, rgb(…) or hsl(…)");
}
export function hslToRgb(h: number, s: number, l: number): Omit<Rgb, "a"> {
  s /= 100; l /= 100; const k = (n: number) => (n + h / 30) % 12; const a = s * Math.min(l, 1 - l);
  const f = (n: number) => Math.round(255 * (l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)))));
  return { r: f(0), g: f(8), b: f(4) };
}
export function rgbToHsl({ r, g, b }: Pick<Rgb, "r" | "g" | "b">): { h: number; s: number; l: number } {
  const [R, G, B] = [r / 255, g / 255, b / 255]; const max = Math.max(R, G, B), min = Math.min(R, G, B); const l = (max + min) / 2; const d = max - min;
  if (!d) return { h: 0, s: 0, l: Math.round(l * 100) };
  const s = d / (1 - Math.abs(2 * l - 1)); let h = max === R ? ((G - B) / d) % 6 : max === G ? (B - R) / d + 2 : (R - G) / d + 4; h = Math.round(h * 60); if (h < 0) h += 360;
  return { h, s: Math.round(s * 100), l: Math.round(l * 100) };
}
export const toHex = ({ r, g, b, a }: Rgb) => `#${[r, g, b].map((x) => x.toString(16).padStart(2, "0")).join("")}${a < 1 ? Math.round(a * 255).toString(16).padStart(2, "0") : ""}`;
const lum = ({ r, g, b }: Pick<Rgb, "r" | "g" | "b">) => { const c = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * c(r) + 0.7152 * c(g) + 0.0722 * c(b); };
/** WCAG 2 contrast ratio (1–21), rounded to 2 decimals. */
export function contrastRatio(a: Pick<Rgb, "r" | "g" | "b">, b: Pick<Rgb, "r" | "g" | "b">): number {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p) as [number, number]; return Math.round(((x + 0.05) / (y + 0.05)) * 100) / 100;
}
export const wcagGrade = (ratio: number) => ({ aaNormal: ratio >= 4.5, aaLarge: ratio >= 3, aaaNormal: ratio >= 7, aaaLarge: ratio >= 4.5 });

// ---------- numbers & text ----------
export function convertBase(input: string, from: number): Result<{ bin: string; oct: string; dec: string; hex: string }> {
  const s = input.trim().toLowerCase().replace(/_/g, ""); if (!s) return fail("Enter a number");
  const digits = "0123456789abcdefghijklmnopqrstuvwxyz".slice(0, from); const neg = s.startsWith("-"); const prefix = from === 16 ? "0x" : from === 8 ? "0o" : from === 2 ? "0b" : undefined;
  let body = neg ? s.slice(1) : s; if (prefix && body.startsWith(prefix)) body = body.slice(2); // "0b1f" is a prefix in base 2 but digits in base 16
  if (!body || [...body].some((c) => !digits.includes(c))) return fail(`Not a base-${from} integer`);
  let n = 0n; for (const c of body) n = n * BigInt(from) + BigInt(digits.indexOf(c)); if (neg) n = -n;
  return ok({ bin: n.toString(2), oct: n.toString(8), dec: n.toString(10), hex: n.toString(16) });
}
export function words(s: string): string[] {
  return s.replace(/([\p{Ll}\d])(\p{Lu})/gu, "$1 $2").replace(/(\p{Lu}+)(\p{Lu}\p{Ll})/gu, "$1 $2").split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean).map((w) => w.toLowerCase());
}
export function caseStyles(s: string): Record<"camel" | "pascal" | "snake" | "kebab" | "constant" | "title" | "sentence" | "dot", string> {
  const w = words(s); const cap = (x: string) => x.charAt(0).toUpperCase() + x.slice(1);
  return { camel: w.map((x, i) => (i ? cap(x) : x)).join(""), pascal: w.map(cap).join(""), snake: w.join("_"), kebab: w.join("-"), constant: w.join("_").toUpperCase(), title: w.map(cap).join(" "), sentence: cap(w.join(" ")), dot: w.join(".") };
}
export function textStats(s: string): { chars: number; bytes: number; words: number; lines: number } {
  return { chars: [...s].length, bytes: new TextEncoder().encode(s).length, words: (s.match(/\S+/g) ?? []).length, lines: s ? s.split(/\r?\n/).length : 0 };
}

// ---------- URL ----------
export interface UrlParts { protocol: string; username: string; host: string; port: string; pathname: string; hash: string; params: [string, string][] }
export function parseUrl(input: string): Result<UrlParts> {
  try { const u = new URL(input.trim()); return ok({ protocol: u.protocol, username: u.username, host: u.hostname, port: u.port, pathname: u.pathname, hash: u.hash, params: [...u.searchParams.entries()] }); } catch { return fail("Not an absolute URL (include https://)"); }
}
export function buildUrl(base: string, params: [string, string][]): Result<string> {
  try { const u = new URL(base.trim()); u.search = ""; for (const [k, v] of params) if (k) u.searchParams.append(k, v); return ok(u.toString()); } catch { return fail("Not an absolute URL"); }
}

// ---------- cron ----------
const CRON_FIELDS = [{ name: "minute", min: 0, max: 59 }, { name: "hour", min: 0, max: 23 }, { name: "day of month", min: 1, max: 31 }, { name: "month", min: 1, max: 12 }, { name: "day of week", min: 0, max: 7 }] as const;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"]; const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
function cronField(src: string, i: number): Set<number> {
  const f = CRON_FIELDS[i]!; const out = new Set<number>(); const names = i === 3 ? MONTHS : i === 4 ? DAYS : [];
  const num = (t: string) => { const k = names.indexOf(t.toLowerCase()); const n = k >= 0 ? k + (i === 3 ? 1 : 0) : /^\d+$/.test(t) ? Number(t) : NaN; if (!Number.isInteger(n) || n < f.min || n > f.max) throw new Error(`${f.name}: "${t}" is out of range ${f.min}–${f.max}`); return n; };
  for (const part of src.split(",")) {
    const [range, stepS, extra] = part.split("/"); if (extra !== undefined || range!.split("-").length > 2) throw new Error(`${f.name}: can't read "${part}"`); const step = stepS === undefined ? 1 : Number(stepS);
    if (!Number.isInteger(step) || step < 1) throw new Error(`${f.name}: bad step "${stepS}"`);
    const [lo, hi] = range === "*" ? [f.min, f.max] : range!.includes("-") ? range!.split("-").map(num) as [number, number] : [num(range!), stepS !== undefined ? f.max : num(range!)];
    if (lo > hi) throw new Error(`${f.name}: range ${lo}-${hi} is backwards`);
    for (let v = lo; v <= hi; v += step) out.add(i === 4 && v === 7 ? 0 : v);
  }
  return out;
}
const CRON_ALIASES: Record<string, string> = { "@yearly": "0 0 1 1 *", "@annually": "0 0 1 1 *", "@monthly": "0 0 1 * *", "@weekly": "0 0 * * 0", "@daily": "0 0 * * *", "@midnight": "0 0 * * *", "@hourly": "0 * * * *" };
/** The next `count` run times (UTC) of a 5-field cron expression, using Vixie cron's day rule: OR when both day fields are restricted, AND when either starts with "*". */
export function cronNext(expr: string, count = 5, from = Date.now()): Result<string[]> {
  const src = CRON_ALIASES[expr.trim().toLowerCase()] ?? expr.trim(); const parts = src.split(/\s+/);
  if (parts.length !== 5) return fail("Use 5 fields: minute hour day-of-month month day-of-week (times are UTC)");
  let sets: Set<number>[]; try { sets = parts.map((p, i) => cronField(p, i)); } catch (e) { return fail(e); }
  const [mi, ho, dom, mo, dow] = sets as [Set<number>, Set<number>, Set<number>, Set<number>, Set<number>];
  const star = parts[2]!.startsWith("*") || parts[4]!.startsWith("*"); const out: string[] = [];
  const d = new Date(Math.floor(from / 60000) * 60000 + 60000);
  for (let guard = 0; out.length < count && guard < 600_000; guard++) {
    const inDom = dom.has(d.getUTCDate()), inDow = dow.has(d.getUTCDay()); const dayOk = star ? inDom && inDow : inDom || inDow; // "*/2" counts as a star too
    if (!mo.has(d.getUTCMonth() + 1) || !dayOk) { d.setUTCDate(d.getUTCDate() + 1); d.setUTCHours(0, 0, 0, 0); continue; }
    if (!ho.has(d.getUTCHours())) { d.setUTCHours(d.getUTCHours() + 1, 0, 0, 0); continue; }
    if (!mi.has(d.getUTCMinutes())) { d.setUTCMinutes(d.getUTCMinutes() + 1, 0, 0); continue; }
    out.push(d.toISOString()); d.setUTCMinutes(d.getUTCMinutes() + 1, 0, 0);
  }
  return out.length ? ok(out) : fail("That schedule never runs");
}

// ---------- ids ----------
const ULID_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
/** A ULID (time-ordered, Crockford base32). `random` is injectable for tests. */
export function ulid(time = Date.now(), random: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))): string {
  let t = time, ts = ""; for (let i = 0; i < 10; i++) { ts = ULID_ALPHABET[t % 32]! + ts; t = Math.floor(t / 32); }
  return ts + [...random(16)].map((b) => ULID_ALPHABET[b % 32]).join("");
}
