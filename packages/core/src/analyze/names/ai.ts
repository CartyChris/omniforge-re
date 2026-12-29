/**
 * Names from a model. The model is shown parts of the code in which every variable that still needs a name has a unique label
 * (v1, v2, …) and answers with names for the labels, nothing else. Code never comes back from it: a name is used only when it
 * is a plain, unreserved identifier for a label that was in the question, and the rename engine then checks the whole file.
 * So a wrong, confused or hostile answer can at worst give a variable a misleading name.
 */
import { parseJsonLoose } from "../../ai/judge.js";
import { SECURITY_PREAMBLE, untrusted } from "../../ai/untrusted.js";
import { sha256 } from "../../util/index.js";
import { redactForStorage } from "../../util/redact.js";
import { isShortName, type ChosenName } from "./hints.js";
import { isSafeIdentifier, renderNames } from "./rename.js";
import type { NameGroup, NameProgram } from "./scope.js";

export const MODEL_NAME_LIMITS = { calls: 12, chars: 12_000, labels: 60, parallel: 3, reply: 100_000 } as const;

export interface NameBatch { prompt: string; labels: [label: string, id: number][] }
export interface NamePlan {
  batches: NameBatch[];
  /** Variables the plan asks about, and those that do not fit in the number of requests. */
  asked: number; left: number;
  /** A rough estimate: about three characters of code a token, eight tokens for a name. */
  tokens: { input: number; output: number };
}

export const NAMES_SYSTEM = `${SECURITY_PREAMBLE}

You name variables in minified JavaScript. In the code, the variables that need a name are written as labels such as v1 and v2.
Give each label the name its author would most likely have used, judging by how it is used: camelCase, PascalCase for classes and components, one to four words, no abbreviations of one or two letters.
Leave out every label you cannot tell. Reply with JSON only, one flat object from label to name, for example {"v1":"cartItems","v2":"onCheckout"}. Never reply with code.`;

/** Choose what to ask: the functions with the most unnamed, most used variables first, several small ones to a request. */
export function planModelNames(p: NameProgram, o: { known?: readonly { id: number; to: string }[]; maxCalls?: number; maxChars?: number } = {}): NamePlan {
  const maxCalls = Math.max(1, Math.min(100, Math.floor(o.maxCalls ?? MODEL_NAME_LIMITS.calls))); const maxChars = o.maxChars ?? MODEL_NAME_LIMITS.chars;
  const known = new Map((o.known ?? []).map((k) => [k.id, k.to]));
  const targets = p.groups.filter((g) => !g.fixed && !known.has(g.id) && isShortName(g.name));

  // the outermost functions that fit in a request; what lies between them is cut into windows
  type Part = { from: number; to: number; groups: NameGroup[]; score: number };
  const parts: Part[] = []; let end = 0;
  for (const f of p.scopes.filter((s) => s.kind === "params").map((s) => s.node).sort((a, b) => a.start - b.start || b.end - a.end)) if (f.start >= end && f.end - f.start <= maxChars) { parts.push({ from: f.start, to: f.end, groups: [], score: 0 }); end = f.end; }
  const step = Math.floor(maxChars / 2); const windows = new Map<number, Part>(); let k = 0;
  for (const g of targets) {
    while (k < parts.length && parts[k]!.to <= g.id) k++;
    let part = parts[k]; if (!part || part.from > g.id) { const w = Math.floor(g.id / step); part = windows.get(w); if (!part) windows.set(w, (part = { from: w * step, to: Math.min(p.code.length, (w + 1) * step), groups: [], score: 0 })); }
    part.groups.push(g); part.score += 1 + Math.min(10, g.sites.length);
  }
  const batches: { parts: Part[]; chars: number; labels: number }[] = []; let asked = 0;
  for (const part of [...parts, ...windows.values()].filter((x) => x.groups.length).sort((a, b) => b.score - a.score || a.from - b.from)) {
    if (part.groups.length > MODEL_NAME_LIMITS.labels) part.groups = [...part.groups].sort((a, b) => b.sites.length - a.sites.length || a.id - b.id).slice(0, MODEL_NAME_LIMITS.labels);
    const chars = part.to - part.from; const n = part.groups.length;
    let b = batches.find((x) => x.chars + chars <= maxChars && x.labels + n <= MODEL_NAME_LIMITS.labels);
    if (!b) { if (batches.length >= maxCalls) continue; batches.push((b = { parts: [], chars: 0, labels: 0 })); }
    b.parts.push(part); b.chars += chars; b.labels += n; asked += n;
  }

  let prefix = "v"; while (new RegExp(`(?<![\\w$])${prefix}\\d`).test(p.code)) prefix += "_";
  const out = batches.map(({ parts }): NameBatch => {
    parts.sort((a, b) => a.from - b.from);
    const label = new Map<NameGroup, string>(); for (const g of parts.flatMap((x) => x.groups).sort((a, b) => a.id - b.id)) label.set(g, `${prefix}${label.size + 1}`);
    const code = parts.map((x) => renderNames(p, (g) => label.get(g) ?? known.get(g.id), x.from, x.to)).join("\n\n/* another part of the file */\n\n");
    const labels = [...label].map(([g, l]): [string, number] => [l, g.id]);
    const shown = redactForStorage("code.js", code).text; // the file may not have come from an analysis, which redacts already
    return { labels, prompt: `Labels to name: ${labels.map(([l]) => l).join(", ")}\n\n${untrusted("minified-code", shown, shown.length)}` };
  });
  const input = out.reduce((n, b) => n + Math.ceil((NAMES_SYSTEM.length + b.prompt.length) / 3), 0);
  return { batches: out, asked, left: targets.length - asked, tokens: { input, output: asked * 8 } };
}

/** The usable names in a model's reply. Everything else in it is counted and dropped. */
export function readNamesReply(reply: string, batch: NameBatch): { names: Map<number, string>; dropped: number } {
  const names = new Map<number, string>(); const raw = parseJsonLoose(reply.slice(0, MODEL_NAME_LIMITS.reply));
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("The model did not answer with a list of names.");
  const ids = new Map(batch.labels); let dropped = 0;
  for (const [label, name] of Object.entries(raw)) {
    const id = ids.get(label);
    if (id === undefined || typeof name !== "string" || name.length > 40 || !isSafeIdentifier(name) || isShortName(name)) { dropped++; continue; }
    names.set(id, name);
  }
  return { names, dropped };
}

export interface NameCache { get(key: string): Promise<string | undefined> | string | undefined; set(key: string, reply: string): Promise<void> | void }
export interface ModelNamesOptions {
  /** Sends one question to the model and returns its reply. */
  ask(q: { system: string; prompt: string; signal: AbortSignal }): Promise<string>;
  /** Identifies the model, for the cache and the reasons shown. */
  model: string;
  cache?: NameCache; parallel?: number; signal?: AbortSignal;
  onProgress?(p: { done: number; total: number; names: number }): void;
}
export interface ModelNames { names: ChosenName[]; /** Requests sent, and answers that came from the cache. */ calls: number; cached: number; failed: string[]; dropped: number; cancelled: boolean }

/** Ask for every batch of a plan, a few at a time. Cancelling, or a failed request, keeps the names that already arrived. */
export async function askModelNames(plan: NamePlan, o: ModelNamesOptions): Promise<ModelNames> {
  const stop = new AbortController(); const r: ModelNames = { names: [], calls: 0, cached: 0, failed: [], dropped: 0, cancelled: false };
  const cancelled = new Promise<never>((_, reject) => { stop.signal.addEventListener("abort", () => reject(new Error("cancelled")), { once: true }); }); cancelled.catch(() => {});
  const onAbort = () => { r.cancelled = true; stop.abort(); };
  if (o.signal?.aborted) onAbort(); else o.signal?.addEventListener("abort", onAbort, { once: true });
  let next = 0, done = 0, good = 0;
  const work = async () => {
    while (next < plan.batches.length && !stop.signal.aborted) {
      const batch = plan.batches[next++]!;
      try {
        const key = await sha256(JSON.stringify([o.model, NAMES_SYSTEM, batch.prompt]));
        let reply = await o.cache?.get(key); const hit = reply !== undefined;
        if (stop.signal.aborted) return;
        if (reply === undefined) { r.calls++; reply = await Promise.race([o.ask({ system: NAMES_SYSTEM, prompt: batch.prompt, signal: stop.signal }), cancelled]); } else r.cached++;
        const { names, dropped } = readNamesReply(reply, batch); r.dropped += dropped; good++;
        for (const [id, to] of names) r.names.push({ id, to, reason: `suggested by ${o.model}`, confidence: 0.6, source: "model" });
        if (!hit) await o.cache?.set(key, reply);
      } catch (e) {
        if (stop.signal.aborted) return;
        r.failed.push((e as Error).message);
        if (r.failed.length >= 3 && !good) return stop.abort(); // a wrong key or a model that cannot do this: do not spend the rest
      }
      done++; o.onProgress?.({ done, total: plan.batches.length, names: r.names.length });
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(8, o.parallel ?? MODEL_NAME_LIMITS.parallel)) }, work));
  o.signal?.removeEventListener("abort", onAbort);
  return r;
}
