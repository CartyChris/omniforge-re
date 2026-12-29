/**
 * The part of a package analysis that stays with the saved investigation: what the app is, may do, how it can be opened, what it is
 * built with and who signed it. Capped, because every saved project carries it. It loads with the first page (search reads it), so
 * this module must stay free of parsers.
 *
 * `summarizePackage` does not redact: the merge step gives it a copy that already is.
 */
import type { PackageAnalysis, PackageSdk } from "./types.js";

export type PackageList = "facts" | "permissions" | "entryPoints" | "sdks" | "signing" | "codeTree" | "limitations";
export interface PackageSummary extends Pick<PackageAnalysis, "kind" | "label" | "name" | PackageList> {
  /** Rows left out by the caps, by list. Absent when nothing was. */
  left?: Partial<Record<PackageList, number>>;
}

export const PACKAGE_CAPS: Record<PackageList, number> = { facts: 80, permissions: 200, entryPoints: 300, sdks: 200, signing: 20, codeTree: 200, limitations: 40 };
export const SDK_CATEGORY: Record<PackageSdk["category"], string> = {
  framework: "App framework", language: "Language", analytics: "Analytics", ads: "Advertising", "crash-reporting": "Error monitoring", payments: "Payments", auth: "Authentication", networking: "Networking", database: "Database", push: "Push messages",
  maps: "Maps", media: "Media", ui: "UI library", "game-engine": "Game engine", ai: "AI", security: "Security", other: "Library",
};
/** Facts that say which app it is. One of them means that the file declaring the app was read. */
export const PACKAGE_IDENTITY = new Set(["id", "bundleId", "package", "name", "version"]);

const text = (v: unknown, max: number): string => (typeof v !== "string" ? "" : v.length > max ? `${v.slice(0, max - 1)}…` : v);
const some = (key: string, v: unknown, max: number) => (typeof v === "string" && v ? { [key]: text(v, max) } : {});

/**
 * The most telling rows first, then the caps. Also used on what a project file holds, which can be anything: a row that is not one is
 * dropped, a field of the wrong type becomes empty, and a summary comes out as it went in.
 */
export function summarizePackage(p: PackageSummary): PackageSummary {
  const left: NonNullable<PackageSummary["left"]> = {};
  const take = <T extends object, R>(key: PackageList, make: (x: T) => R, rank: (x: T) => number = () => 0): R[] => {
    const all = (Array.isArray(p[key]) ? (p[key] as unknown[]) : []).filter((x): x is T => !!x && typeof x === "object"), max = PACKAGE_CAPS[key];
    const lost = Math.max(0, all.length - max) + Math.max(0, Math.floor(Number(p.left?.[key]) || 0)); if (lost) left[key] = lost;
    return [...all].sort((a, b) => rank(a) - rank(b)).slice(0, max).map(make);
  };
  const notes = (Array.isArray(p.limitations) ? p.limitations : []).filter((l) => typeof l === "string"), lost = Math.max(0, notes.length - PACKAGE_CAPS.limitations) + Math.max(0, Math.floor(Number(p.left?.limitations) || 0));
  const out: PackageSummary = {
    kind: text(p.kind, 40) as PackageSummary["kind"], label: text(p.label, 120), ...some("name", p.name, 120),
    facts: take<PackageSummary["facts"][number], PackageSummary["facts"][number]>("facts", (f) => ({ key: text(f.key, 40), label: text(f.label, 80), value: text(f.value, 300), source: text(f.source, 160) })),
    permissions: take<PackageSummary["permissions"][number], PackageSummary["permissions"][number]>("permissions", (x) => ({ name: text(x.name, 160), meaning: text(x.meaning, 200), risk: x.risk === "sensitive" ? "sensitive" : "normal", ...some("reason", x.reason, 300), source: text(x.source, 160) }), (x) => (x.risk === "sensitive" ? 0 : 1)),
    entryPoints: take<PackageSummary["entryPoints"][number], PackageSummary["entryPoints"][number]>("entryPoints", (x) => ({ kind: text(x.kind, 40) as typeof x.kind, name: text(x.name, 200), exposed: x.exposed === true, ...some("detail", x.detail, 200), source: text(x.source, 160) }), (x) => (x.exposed === true ? 0 : 1)),
    sdks: take<PackageSummary["sdks"][number], PackageSummary["sdks"][number]>("sdks", (s) => ({ name: text(s.name, 120), category: Object.hasOwn(SDK_CATEGORY, s.category) ? s.category : "other", ...some("version", s.version, 60), confidence: s.confidence === "high" || s.confidence === "medium" ? s.confidence : "low", source: text(s.source, 160) }), (s) => ({ high: 0, medium: 1, low: 2 })[s.confidence] ?? 2),
    signing: take<PackageSummary["signing"][number], PackageSummary["signing"][number]>("signing", (s) => ({ scheme: text(s.scheme, 120), ...some("subject", s.subject, 300), ...some("issuer", s.issuer, 300), ...some("validFrom", s.validFrom, 40), ...some("validTo", s.validTo, 40), ...some("teamId", s.teamId, 40), verified: false, source: text(s.source, 160) })),
    codeTree: take<PackageSummary["codeTree"][number], PackageSummary["codeTree"][number]>("codeTree", (c) => ({ name: text(c.name, 160), classes: Number.isFinite(c.classes) ? Math.max(0, c.classes) : 0 }), (c) => -(Number(c.classes) || 0)),
    limitations: notes.slice(0, PACKAGE_CAPS.limitations).map((l) => text(l, 300)),
  };
  if (lost) left.limitations = lost;
  return Object.keys(left).length ? { ...out, left } : out;
}

/** The app an investigation is about. Undefined for anything else, for investigations of older versions, and for a project file with nonsense in its place. */
export function packageOf(inv: { package?: unknown }): PackageSummary | undefined {
  const p = inv.package as PackageSummary | undefined;
  return p && typeof p === "object" && typeof p.label === "string" && p.label ? summarizePackage(p) : undefined;
}

/** False when an empty permission list may only mean that the file listing them could not be read. */
export const permissionsRead = (p: PackageSummary): boolean => p.permissions.length > 0 || p.facts.some((f) => PACKAGE_IDENTITY.has(f.key) && f.source !== "file name");
export const packageTitle = (p: PackageSummary): string => [p.name || (p.facts.find((f) => f.key === "id" || f.key === "bundleId")?.value ?? p.label), p.facts.find((f) => f.key === "version")?.value].filter(Boolean).join(" ");
export const signedBy = (s: PackageSummary["signing"][number]): string => [s.subject && `by ${s.subject}`, s.issuer && s.issuer !== s.subject && `issued by ${s.issuer}`, s.teamId && `team ${s.teamId}`, s.validTo && `valid until ${s.validTo}`].filter(Boolean).join(", ") || "names no signer";

/** The summary as short passages, each with where it was read: for Ask AI's search and for agents. */
export function packagePassages(p: PackageSummary): { label: string; text: string }[] {
  const from = (s: string) => (s ? ` (from ${s})` : "");
  return [
    { label: "App package", text: `${p.label}: ${packageTitle(p)}\n${p.facts.map((f) => `${f.label}: ${f.value}${from(f.source)}`).join("\n")}` },
    ...p.permissions.map((x) => ({ label: `Permission ${x.name}`, text: `The app may: ${x.meaning}. ${x.risk === "sensitive" ? "Sensitive" : "Not sensitive"}.${x.reason ? ` The app's own reason: “${x.reason}”.` : ""}${from(x.source)}` })),
    ...p.entryPoints.map((x) => ({ label: `Entry point ${x.name}`, text: `${x.kind.replace("-", " ")}, ${x.exposed ? "can be opened from outside the app" : "only for the app itself"}.${x.detail ? ` ${x.detail}.` : ""}${from(x.source)}` })),
    ...p.sdks.map((s) => ({ label: `Built with ${s.name}${s.version ? ` ${s.version}` : ""}`, text: `Library or SDK: ${SDK_CATEGORY[s.category]}, ${s.confidence} confidence.${from(s.source)}` })),
    ...p.signing.map((s) => ({ label: "Signature (read, not verified)", text: `${s.scheme}: ${signedBy(s)}.${from(s.source)}` })),
    ...(p.codeTree.length ? [{ label: "Code by package", text: p.codeTree.map((c) => `${c.name}: ${c.classes}`).join("\n") }] : []),
    ...(p.limitations.length ? [{ label: "Could not be read in the app package", text: p.limitations.join("\n") }] : []),
    ...(p.left ? [{ label: "Left out of this summary to keep it small", text: Object.entries(p.left).map(([k, n]) => `${k}: ${n} more`).join("\n") }] : []),
  ];
}
