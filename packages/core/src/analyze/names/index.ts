/**
 * Readable names for minified JavaScript: names from the code itself (hints.ts) or from a model (ai.ts), applied by an
 * engine that edits only identifiers and checks the result against the original (scope.ts, rename.ts).
 */
import type { SourceFile } from "../../schema.js";
import { sha256 } from "../../util/index.js";
import { redactForStorage } from "../../util/redact.js";
import { looksObfuscated } from "../deobfuscate.js";
import { planModelNames, type NamePlan } from "./ai.js";
import { isShortName, suggestNames, type ChosenName } from "./hints.js";
import { renameBindings, type RefusedRename } from "./rename.js";
import { analyzeNames, NAMES_LIMITS, NamesError, type NameProgram, type SourceMode } from "./scope.js";

export { NAMES_LIMITS, NamesError, analyzeNames, type SourceMode, type NameProgram, type NameGroup, type BindingKind } from "./scope.js";
export { isSafeIdentifier, renameBindings, verifySameProgram, type AppliedRename, type RefusedRename, type RenameResult, type SameProgram } from "./rename.js";
export { HINT_THRESHOLD, isShortName, suggestNames, type ChosenName, type NameSuggestion } from "./hints.js";
export * from "./ai.js";

export interface ReadableRename extends Omit<ChosenName, "id"> { id: number; from: string; line: number; refs: number }
export interface ReadableNames {
  ok: boolean;
  /** The file with the new names; the original when nothing could be renamed. */
  code: string;
  renames: ReadableRename[]; refused: RefusedRename[];
  /** Variables declared in the file, and those that still have a one- or two-letter name although they could be renamed. */
  total: number; unnamed: number;
  mode?: SourceMode;
  notes: string[]; error?: string;
}

const NOT_SHOWN = "Names are guesses at what the author meant. The check covers the code's structure and what every name refers to; a function's own .name, its text and stack traces show the new names.";

/** Files where renaming is worth offering: minified or bundled code, or tidy code whose variables average under three characters. */
export function looksMinified(code: string): boolean {
  if (looksObfuscated(code).yes) return true;
  const sample = code.slice(0, 100_000); let n = 0, chars = 0;
  for (const m of sample.matchAll(/\b(?:var|let|const|function|class)\s{1,8}([A-Za-z_$][\w$]{0,80})|[(,]\s{0,8}([A-Za-z_$][\w$]{0,80})\s{0,8}(?==>|\)\s{0,8}(?:=>|\{))/g)) { n++; chars += (m[1] ?? m[2])!.length; }
  return n >= 5 && chars / n < 3;
}

/** Apply names. Rules are used when no names are given; pass their result plus a model's to combine the two. */
export function readableNames(code: string, chosen?: readonly ChosenName[], program?: NameProgram): ReadableNames {
  let p: NameProgram;
  try { p = program ?? analyzeNames(code); } catch (e) { if (!(e instanceof NamesError)) throw e; return { ok: false, code, renames: [], refused: [], total: 0, unnamed: 0, notes: [], error: e.message }; }
  const names = new Map((chosen ?? ruleNames(p)).map((c) => [c.id, c]));
  const r = renameBindings(p, [...names.values()].map((c) => [c.id, c.to] as const));
  const done = new Set(r.applied.map((a) => a.id));
  const fixed = new Map<string, number>(); for (const g of p.groups) if (g.fixed && isShortName(g.name)) fixed.set(g.fixed, (fixed.get(g.fixed) ?? 0) + 1);
  const notes = [...fixed].map(([why, n]) => `${n} short name${n === 1 ? " was" : "s were"} left alone: ${why}.`);
  if (p.mode === "commonjs") notes.push("Read as a CommonJS file (it uses require or module.exports), so its top-level names count as private to the file.");
  notes.push(NOT_SHOWN);
  return {
    ok: r.ok, code: r.code, refused: r.refused, total: p.groups.length, mode: p.mode, notes, ...(r.error ? { error: r.error } : {}),
    unnamed: p.groups.filter((g) => !g.fixed && isShortName(g.name) && !done.has(g.id)).length,
    renames: r.applied.map((a) => { const c = names.get(a.id)!; return { ...a, reason: c.reason, confidence: c.confidence, source: c.source }; }),
  };
}

export const ruleNames = (p: NameProgram): ChosenName[] => suggestNames(p).map((s) => ({ id: s.id, to: s.to, reason: s.reason, confidence: s.confidence, source: "rule" as const }));

/** One round of work on a file, in a form that can cross to a worker and back. */
export interface NamesJob { code: string; /** Names found so far (rules and models); omit to start with the rules. */ chosen?: ChosenName[]; maxCalls?: number }
export interface NamesJobResult { result: ReadableNames; chosen: ChosenName[]; /** What a model could be asked next. */ plan?: NamePlan }

export function runNamesJob(job: NamesJob): NamesJobResult {
  let p: NameProgram;
  try { p = analyzeNames(job.code); } catch { return { result: readableNames(job.code, []), chosen: [] }; } // says why
  const chosen = job.chosen ?? ruleNames(p); const result = readableNames(job.code, chosen, p);
  return { result, chosen, ...(result.ok ? { plan: planModelNames(p, { known: result.renames, maxCalls: job.maxCalls }) } : {}) };
}

/** The renamed file as an investigation keeps it: `readable/<path>`, reconstructed (the names are ours, not the author's). */
export async function readableFile(file: SourceFile, result: ReadableNames): Promise<SourceFile> {
  const path = `readable/${file.path.replace(/^readable\//, "")}`; const stored = redactForStorage(path, result.code);
  const by = [...new Set(result.renames.map((r) => (r.source === "model" ? r.reason.replace(/^suggested by /, "") : "rules")))].sort();
  const redacted = [...new Set([...(file.redacted ?? []), ...stored.kinds])];
  return {
    path, language: file.language, bytes: new TextEncoder().encode(result.code).length, lines: result.code.split("\n").length, hash: await sha256(result.code), provenance: "reconstructed",
    origin: `${file.path} [readable names: ${result.renames.length} variables renamed by ${by.join(", ") || "nothing"}]`, content: stored.text,
    ...(file.truncated ? { truncated: true } : {}), ...(redacted.length ? { redacted } : {}),
  };
}
