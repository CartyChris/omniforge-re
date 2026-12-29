/**
 * Mission, references and context state per scope (an AI Chat conversation id, or the Build Studio scope), persisted in
 * IndexedDB (references can be large); small preferences (fast models, verifier, context overrides) in localStorage.
 * Also the turn helpers AI Chat uses: build the grounded/compacted prompt before a turn, check citations and verify after.
 */
import { create } from "zustand";
import {
  CITE_INSTRUCTIONS, checkBudget, compactHistory, compactionSystemText, createMission, effectiveHistory, estimateTokens, fileReference, groundingContext,
  investigationReference, llmJudge, makeReference, missionSystemText, modelKey, parseRepoRef, promptBudget, SECURITY_PREAMBLE, SUMMARY_SYSTEM, textReference,
  verifyCitations, verifyFeedback, collect, missionStateText, applyVerify, type AgentTask,
  type CitationReport, type CitedChunk, type Compaction, type Investigation, type Judge, type Mission, type ModelInfo, type Provider, type Reference, type ReferencePack, type VerifyReport,
} from "@omniforge/core";
import { db, ls } from "./storage";
import { useApp } from "./store";
import { loadProviders, pickModel } from "./ai";
import { crawlPage } from "./analyze";
import { fetchRepoSnapshot } from "./repoSnapshot";

export interface ScopeState {
  mission?: Mission;
  /** Inject the mission state and ledger tools into this scope's turns. */
  missionOn?: boolean;
  refs: Reference[];
  /** Ask the model to cite, then check the citations mechanically. */
  cite?: boolean;
  /** Run the verifier on every answer. */
  verify?: boolean;
  compactions: Compaction[];
  /** Failing verifier items, fed into the next turn. */
  feedback?: string;
}
export interface MissionPrefs { fast: string[]; judgeModel?: string; ctx: Record<string, number>; bestOf: number; autoCompact: boolean }

const KEY = "omniforge.mission.v1"; const PREFS = "omniforge.mission.prefs";
const empty = (): ScopeState => ({ refs: [], compactions: [] });
const loadPrefs = (): MissionPrefs => ({ fast: [], ctx: {}, bestOf: 1, autoCompact: true, ...ls.get<Partial<MissionPrefs>>(PREFS, {}) });

interface Store {
  ready: boolean;
  scopes: Record<string, ScopeState>;
  packs: ReferencePack[];
  prefs: MissionPrefs;
  patch(scope: string, f: (s: ScopeState) => ScopeState): void;
  setPrefs(p: Partial<MissionPrefs>): void;
  savePack(name: string, refs: Reference[]): void;
  deletePack(id: string): void;
}

export const useMissionStore = create<Store>()((set) => ({
  ready: false, scopes: {}, packs: [], prefs: loadPrefs(),
  patch: (scope, f) => set((st) => ({ scopes: { ...st.scopes, [scope]: f(st.scopes[scope] ?? empty()) } })),
  setPrefs: (p) => set((st) => { const prefs = { ...st.prefs, ...p }; ls.set(PREFS, prefs); return { prefs }; }),
  savePack: (name, refs) => set((st) => ({ packs: [...st.packs.filter((p) => p.name !== name), { id: `pack_${Date.now().toString(36)}`, name, refs: refs.map((r) => ({ ...r })), savedAt: new Date().toISOString() }] })),
  deletePack: (id) => set((st) => ({ packs: st.packs.filter((p) => p.id !== id) })),
}));

void db.get<{ scopes?: Record<string, ScopeState>; packs?: ReferencePack[] }>(KEY).then((v) => {
  // merge: anything changed before hydration wins
  useMissionStore.setState((st) => ({ ready: true, scopes: { ...(v?.scopes ?? {}), ...st.scopes }, packs: st.packs.length ? st.packs : v?.packs ?? [] }));
}).catch(() => useMissionStore.setState({ ready: true }));
let timer: ReturnType<typeof setTimeout> | undefined;
useMissionStore.subscribe((st) => { if (!st.ready) return; clearTimeout(timer); timer = setTimeout(() => void db.set(KEY, { scopes: st.scopes, packs: st.packs }), 150); });

export const scopeOf = (scope: string): ScopeState => useMissionStore.getState().scopes[scope] ?? empty();
export const patchScope = (scope: string, f: (s: ScopeState) => ScopeState) => useMissionStore.getState().patch(scope, f);
export function useScope(scope: string | undefined): ScopeState {
  return useMissionStore((s) => (scope ? s.scopes[scope] : undefined)) ?? EMPTY;
}
const EMPTY = empty();

/** The mission of a scope, creating a draft one on first use. */
export const missionOf = (scope: string): Mission => scopeOf(scope).mission ?? createMission({ goal: "" });
export const setMission = (scope: string, m: Mission) => patchScope(scope, (s) => ({ ...s, mission: m }));

/* ---------------- adding references ---------------- */

export const addRefs = (scope: string, refs: Reference[]) => patchScope(scope, (s) => ({ ...s, refs: [...s.refs, ...refs.filter((r) => !s.refs.some((x) => x.kind === r.kind && x.source && x.source === r.source))] }));
export const removeRef = (scope: string, id: string) => patchScope(scope, (s) => ({ ...s, refs: s.refs.filter((r) => r.id !== id) }));

export function pastedReference(title: string, text: string): Reference {
  if (!text.trim()) throw new Error("Paste some text first.");
  return textReference(title.trim() || text.trim().split("\n")[0]!.slice(0, 60), text);
}
export function workspaceReference(path: string): Reference {
  const content = useApp.getState().project?.workspace.files[path];
  if (content === undefined) throw new Error(`${path} is not in the workspace.`);
  return fileReference(path, content);
}
export function investigationRef(id: string): Reference {
  const inv = (useApp.getState().project?.investigations ?? []).find((i) => (i as unknown as Investigation).id === id) as unknown as Investigation | undefined;
  if (!inv) throw new Error("Investigation not found.");
  return investigationReference(inv);
}
/** Fetch a URL through the robots-respecting crawler and pin its text. */
export async function urlReference(url: string, signal?: AbortSignal): Promise<Reference> {
  const u = url.trim(); if (!/^https?:\/\//i.test(u)) throw new Error("The URL must start with http:// or https://");
  const inv = await crawlPage(u, signal);
  const pages = inv.pages.filter((p) => (p.text ?? "").trim());
  if (!pages.length) throw new Error(`No readable text was fetched from ${u}${inv.pages[0]?.status ? ` (HTTP ${inv.pages[0].status})` : ""}. The site may block crawlers in robots.txt or render its text with JavaScript.`);
  return makeReference("url", pages[0]!.title || u, pages.map((p) => ({ label: p.url, text: `${p.title}\n${p.headings.map((h) => h.text).join("\n")}\n\n${p.text}` })), { source: u, note: pages.length > 1 ? `${pages.length} pages` : "first page only" });
}
const README = /(?:^|\/)readme(?:\.[a-z]+)?$/i;
/** Download a GitHub repository with the existing repo fetcher and pin its README plus the chosen files. */
export async function githubReference(repo: string, paths: string[], signal?: AbortSignal): Promise<Reference> {
  const ref = parseRepoRef(repo.trim());
  const snap = await fetchRepoSnapshot(repo.trim(), { signal });
  const dec = new TextDecoder();
  const text = (f: { data: Uint8Array | string }) => (typeof f.data === "string" ? f.data : dec.decode(f.data));
  const wanted = paths.map((p) => p.trim().replace(/^\/+/, "")).filter(Boolean);
  const readme = snap.files.filter((f) => README.test(f.path)).sort((a, b) => a.path.split("/").length - b.path.split("/").length)[0];
  const chosen = snap.files.filter((f) => wanted.some((w) => f.path === w || f.path.endsWith(`/${w}`) || f.path.startsWith(`${w.replace(/\/$/, "")}/`)));
  const missing = wanted.filter((w) => !chosen.some((f) => f.path === w || f.path.endsWith(`/${w}`) || f.path.startsWith(`${w.replace(/\/$/, "")}/`)));
  const files = [...(readme ? [readme] : []), ...chosen.filter((f) => f !== readme)].slice(0, 60);
  if (!files.length) throw new Error(`${ref.owner}/${ref.repo} has no README${wanted.length ? ` and none of ${wanted.join(", ")} exist` : ""}.`);
  return makeReference("github", `${ref.owner}/${ref.repo}`, files.map((f) => ({ label: f.path, text: text(f) })), { source: `${ref.owner}/${ref.repo}`, note: [`${files.length} of ${snap.files.length} files`, missing.length ? `not found: ${missing.join(", ")}` : ""].filter(Boolean).join("; ") });
}

/* ---------------- turn helpers ---------------- */

export interface ChatLike { id: string; role: "user" | "assistant" | "system" | "tool"; content: string }

export interface PreparedTurn {
  /** Trusted additions to the system prompt (mission state, references, cite rules, verifier feedback, compaction note). */
  systemAppend: string;
  history: { role: "user" | "assistant"; content: string }[];
  cited: CitedChunk[];
  /** A compaction made for this turn (already saved). */
  compacted?: Compaction;
  compactError?: string;
  tokens: { used: number; budget: number; window: number };
}

export const ctxOverride = (m: ModelInfo): number | undefined => useMissionStore.getState().prefs.ctx[modelKey(m)];

/** Summarise with the chat's own model (no tools, low temperature). */
export const summarizer = (provider: Provider, model: ModelInfo, signal?: AbortSignal) => async (transcript: string, maxTokens: number) =>
  (await collect(provider.chat({ model: model.id, system: `${SECURITY_PREAMBLE}\n\n${SUMMARY_SYSTEM}`, messages: [{ role: "user", content: `Write the compact mission-state note (at most ~${maxTokens} tokens) of this conversation:\n\n${transcript}` }], maxTokens: Math.max(64, maxTokens), temperature: 0.2, signal }))).text;

/** Build the extras for one turn of a scope: compaction if the context is nearly full, references, mission, feedback. */
export async function prepareTurn(o: { scope: string; query: string; prior: ChatLike[]; model: ModelInfo; provider: Provider; baseSystemTokens?: number; signal?: AbortSignal; withMission?: boolean }): Promise<PreparedTurn> {
  const s = scopeOf(o.scope); const prefs = useMissionStore.getState().prefs;
  const msgs = o.prior.filter((m): m is ChatLike & { role: "user" | "assistant" } => m.role === "user" || m.role === "assistant");
  const parts: string[] = [];
  const mission = s.mission;
  if (o.withMission !== false && s.missionOn && mission?.goal.trim()) parts.push(missionSystemText(mission));
  let cited: CitedChunk[] = [];
  if (s.refs.length) {
    const recent = msgs.slice(-2).map((m) => m.content.slice(0, 400)).join(" ");
    const g = groundingContext(s.refs, `${o.query} ${mission?.goal ?? ""}`, { history: recent });
    if (g.text) { parts.push(g.text); cited = g.cited; }
    if (s.cite && cited.length) parts.push(CITE_INSTRUCTIONS);
  }
  if (s.feedback) parts.push(s.feedback);
  const { budget, window } = promptBudget(o.model, { override: ctxOverride(o.model) });
  const fixed = (o.baseSystemTokens ?? 400) + estimateTokens(parts.join("\n\n")) + estimateTokens(o.query) + 16;
  let { history, note } = effectiveHistory(msgs, s.compactions);
  let compacted: Compaction | undefined; let compactError: string | undefined;
  const check = checkBudget({ fixedTokens: fixed + estimateTokens(compactionSystemText(note)), history, budget });
  if (check.needed && prefs.autoCompact && history.length > 1) {
    const r = await compactHistory({ messages: msgs, compactions: s.compactions, budget, fixedTokens: fixed, keepLast: 4, summarize: summarizer(o.provider, o.model, o.signal) });
    if (r.compaction) { compacted = r.compaction; patchScope(o.scope, (x) => ({ ...x, compactions: [...x.compactions, r.compaction!] })); history = r.history; note = r.note; }
    compactError = r.error;
  }
  if (note) parts.push(compactionSystemText(note));
  const used = fixed + estimateTokens(compactionSystemText(note)) + history.reduce((a, m) => a + estimateTokens(m.content) + 4, 0);
  return { systemAppend: parts.join("\n\n"), history: history.map((m) => ({ role: m.role, content: m.content })), cited, compacted, compactError, tokens: { used, budget, window } };
}

/** The judge for a scope: the model the user chose for verification, else the answering model. */
export async function judgeFor(model: ModelInfo, provider: Provider): Promise<Judge> {
  const key = useMissionStore.getState().prefs.judgeModel;
  if (key && key !== modelKey(model)) {
    const jm = useApp.getState().models.find((m) => modelKey(m) === key);
    if (!jm) throw new Error("The chosen verifier model is not available. Pick another in the Mission panel.");
    const { providers } = await loadProviders(); const p = providers.find((x) => x.id === jm.provider);
    if (!p) throw new Error(`${jm.provider} isn't available (is it enabled and unlocked?)`);
    return llmJudge({ provider: p, model: jm });
  }
  return llmJudge({ provider, model });
}

/* ---------------- AI Studio builds ---------------- */

/** Mission state + the pinned references most relevant to a build, for the build agents' system prompt. */
export function buildGrounding(scope: string, query: string): string {
  const s = scopeOf(scope); const parts: string[] = [];
  if (s.missionOn && s.mission?.goal.trim()) parts.push(`${missionStateText(s.mission)}\nWork towards these done-criteria; the result is verified against them when the plan finishes.`);
  if (s.refs.length) { const g = groundingContext(s.refs, `${query} ${s.mission?.goal ?? ""}`, { budgetChars: 10_000 }); if (g.text) parts.push(g.text); }
  return parts.join("\n\n");
}

/**
 * After a build: verify the workspace result against the mission's done-criteria (mission on) — or, with "Verify answers"
 * on and no mission, against the plan's objectives. Updates the mission ledger. Returns null when neither is on.
 */
export async function verifyBuild(scope: string, tasks: AgentTask[], signal?: AbortSignal): Promise<VerifyReport | null> {
  const s = scopeOf(scope); const m = s.missionOn && s.mission?.goal.trim() && s.mission.criteria.length ? s.mission : undefined;
  if (!m && !s.verify) return null;
  const pick = pickModel("review"); if (!pick) throw new Error("No model available to verify the build.");
  const { providers } = await loadProviders(); const p = providers.find((x) => x.id === pick.model.provider);
  if (!p) throw new Error(`${pick.model.provider} isn't available (is it enabled and unlocked?)`);
  const judge = await judgeFor(pick.model, p);
  const files = useApp.getState().project?.workspace.files ?? {};
  const written = [...new Set(tasks.flatMap((t) => t.files ?? []))];
  const output = `${tasks.map((t) => `- [${t.status}] ${t.objective.split("\n")[0]!.slice(0, 160)}${t.output ? ` — ${t.output.slice(0, 300)}` : ""}`).join("\n")}\n\nFiles written:\n${written.map((f) => `--- ${f}\n${(files[f] ?? "(not in the browser workspace)").slice(0, 3_000)}`).join("\n\n").slice(0, 30_000)}`;
  const criteria = m ? m.criteria.map((c) => ({ id: c.id, text: c.text, evidence: c.evidence })) : tasks.filter((t) => t.status !== "skipped").slice(0, 12).map((t, i) => ({ id: `T${i + 1}`, text: t.objective.split("\n")[0]!.slice(0, 200) }));
  const cited = s.refs.length ? groundingContext(s.refs, m?.goal ?? output.slice(0, 500), { budgetChars: 8_000 }).cited : [];
  const report = await judge.verify({ goal: m?.goal ?? "The build plan's objectives", output, criteria, constraints: m?.constraints, references: cited.map((c) => ({ id: c.cite, label: c.label, text: c.text })) }, signal);
  if (m) setMission(scope, applyVerify(missionOf(scope), report));
  return report;
}

export interface AnswerChecks { cited?: CitedChunk[]; citations?: CitationReport; verify?: VerifyReport }

/** After an answer: check citations (cite mode) and run the verifier (verify mode); failing items feed the next turn. */
export async function checkAnswer(o: { scope: string; question: string; answer: string; cited: CitedChunk[]; model: ModelInfo; provider: Provider; signal?: AbortSignal }): Promise<AnswerChecks> {
  const s = scopeOf(o.scope); const out: AnswerChecks = {};
  if (o.cited.length) out.cited = o.cited;
  if (s.cite && o.cited.length) out.citations = verifyCitations(o.answer, o.cited);
  if (s.verify && o.answer.trim()) {
    const m = s.missionOn ? s.mission : undefined;
    const criteria = m?.criteria.length ? m.criteria.map((c) => ({ id: c.id, text: c.text, evidence: c.evidence })) : [{ id: "A1", text: "Answers the user's request completely and correctly" }, ...(o.cited.length ? [{ id: "A2", text: "Every claim drawn from the references is supported by them" }] : [])];
    const judge = await judgeFor(o.model, o.provider);
    out.verify = await judge.verify({ goal: m?.goal || o.question, output: o.answer, criteria, constraints: m?.constraints, references: o.cited.map((c) => ({ id: c.cite, label: c.label, text: c.text })) }, o.signal);
  }
  const fb = [out.verify && !out.verify.error ? verifyFeedback(out.verify) : "", out.citations && out.citations.flagged ? `Your previous answer had ${out.citations.flagged} citation(s) that failed the mechanical check (${out.citations.checks.filter((c) => !["verified", "supported"].includes(c.status)).map((c) => `${c.cite}: ${c.reason}`).join(" ")}). Quote passages word for word.` : ""].filter(Boolean).join("\n\n");
  patchScope(o.scope, (x) => ({ ...x, feedback: fb || undefined }));
  return out;
}
