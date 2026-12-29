/**
 * What changed on one target since an earlier analysis: which investigations look at the same thing, and a ranked list of the
 * differences between two of them.
 *
 * The rule everywhere: a difference is only reported where BOTH runs looked. A page the later run never fetched is not "removed", an
 * endpoint found in a script the later run did not read is not "gone". What could not be compared is counted and said first (`limits`).
 * Investigations can come from an imported project file, so every field is read defensively and every list is capped.
 */
import type { Investigation } from "../schema.js";
import { pageKey } from "../crawl/sitemap.js";
import { parseRepoRef } from "../repo/ref.js";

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
