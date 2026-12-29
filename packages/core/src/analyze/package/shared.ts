/** Helpers the package parsers share: capped text, facts, URL scanning and a peek into a nested ZIP. */
import { unzipSync } from "fflate";
import type { Dependency } from "../../schema.js";
import { redactForStorage } from "../../util/redact.js";
import type { ArchiveEntry } from "../archive.js";
import type { PackageAnalysis } from "./types.js";

/** Files the normal source analysis can read. Everything else in a package is only inventoried. */
export const TEXT_FILE = /\.(?:[cm]?[jt]sx?|json|html?|css|xml|ya?ml|toml|md|txt|plist|properties|py|rb|php|sh|swift|kt|java|desktop|service|cfg|ini|conf)$/i;
export const DEFAULT_NESTED_BYTES = 60_000_000;

const dec = new TextDecoder("utf-8", { fatal: false });
export const textOf = (b: Uint8Array, max = 2_000_000): string => dec.decode(b.length > max ? b.subarray(0, max) : b);
/** Shorten a text. Secrets in it go first: a key cut in half is one that no rule recognises any more. */
export const clip = (s: string, max = 300): string => {
  if (s.length <= max) return s;
  const safe = redactForStorage("", s.slice(0, max + 8000)).text; // room for the longest key that starts before the cut
  return safe.length <= max && s.length <= max + 8000 ? safe : `${safe.slice(0, max - 1)}…`;
};
export const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);
export const strings = (v: unknown, max = 500): string[] => (Array.isArray(v) ? v.slice(0, max).filter((x): x is string => typeof x === "string") : []);
export const record = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
export const plural = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString("en")} ${n === 1 ? one : many}`;

export function parseJson(text: string): Record<string, unknown> | null {
  try { const v = JSON.parse(text); return v && typeof v === "object" && !Array.isArray(v) ? v : null; } catch { return null; }
}

/** Record a fact, unless the package left that field empty. */
export function addFact(p: PackageAnalysis, key: string, label: string, value: unknown, source: string): void {
  const v = typeof value === "number" || typeof value === "boolean" ? String(value) : str(value);
  if (v) p.facts.push({ key, label, value: clip(v, 4000), source });
}

export function addDependency(p: PackageAnalysis, d: Dependency): void {
  if (p.dependencies.length < 5000 && !p.dependencies.some((x) => x.ecosystem === d.ecosystem && x.name === d.name && x.version === d.version)) p.dependencies.push(d);
}

const URL_RE = /\b(?:https?|wss?):\/\/[A-Za-z0-9[][A-Za-z0-9._~:/?#@!$&()*+,;=%[\]{}-]{2,4000}/g;
/** Full web addresses written out in a text, without the punctuation that follows them in prose. */
export function findUrls(text: string, max = 200): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(URL_RE)) { out.add(m[0].replace(/[.,;:!)}\]]+$/, "")); if (out.size >= max) break; }
  return [...out];
}

/** Keep readable files for the source analysis until the budget is spent; returns how many did not fit. */
export function keepNested(p: PackageAnalysis, files: ArchiveEntry[], budget: number): number {
  let used = p.nestedFiles.reduce((n, f) => n + f.bytes, 0); let left = 0;
  for (const f of files) {
    if (!TEXT_FILE.test(f.path)) continue;
    if (used + f.bytes > budget) { left++; continue; }
    used += f.bytes; p.nestedFiles.push(f);
  }
  return left;
}

/** Inflate only the wanted entries of a ZIP that sits inside a package. Never throws; a broken inner file yields null. */
export function peekZip(b: Uint8Array, want: RegExp, o: { maxFiles?: number; maxBytes?: number } = {}): ArchiveEntry[] | null {
  let files = 0, bytes = 0; const maxFiles = o.maxFiles ?? 50, maxBytes = o.maxBytes ?? 2_000_000;
  try {
    const got = unzipSync(b, { filter: (f) => { if (!want.test(f.name) || files >= maxFiles || bytes + f.originalSize > maxBytes) return false; files++; bytes += f.originalSize; return true; } });
    return Object.entries(got).map(([path, data]) => ({ path, bytes: data.length, data }));
  } catch { return null; }
}
