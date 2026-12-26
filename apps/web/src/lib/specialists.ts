/**
 * The two specialist models of Agent Teams, both opt-in and both third-party services:
 *  - Jev (TypeSafe System One): a fast judge for completion gates, command risk and task routing. Receives task text,
 *    agent summaries, short file excerpts and shell commands.
 *  - Juice-1 (MagicPath): designs one finished HTML page from a brief. Receives the brief; spends the user's Juice credits.
 * Keys live in the vault like provider keys. Neither API allows browser CORS, so calls go through smartFetch (the desktop
 * bridge when paired, else the hosted /api/forward).
 */
import { create } from "zustand";
import { juiceApi, typesafe, type TeamJudge } from "@omniforge/core";
import { useApp } from "./store";
import { vault } from "./vault";
import { smartFetch } from "./net";
import { requestApproval } from "./approvals";

export const TYPESAFE_KEY = "service:typesafe";
export const JUICE_KEY = "service:juice";
export const JEV_DISCLOSURE = "Jev is TypeSafe's hosted model. When it is on, each agent's task, its summary, short excerpts of the files it changed and the shell commands it wants to run are sent to api.typesafe.ai and billed to your TypeSafe account.";
export const JUICE_DISCLOSURE = "Juice-1 is MagicPath's hosted design model. Your brief is sent to api.tryjuice.ai, and each design uses your Juice credits (402 = out of credits). The finished HTML is saved into your workspace.";

export interface SpecialistSettings {
  jev: { enabled: boolean; completion: boolean; commands: boolean; routing: boolean; threshold: number };
  juice: { enabled: boolean };
}
const DEFAULTS: SpecialistSettings = { jev: { enabled: false, completion: true, commands: true, routing: true, threshold: 0.6 }, juice: { enabled: false } };
const LS = "omniforge:specialists";
function load(): SpecialistSettings { try { const v = JSON.parse(localStorage.getItem(LS) ?? "null"); return v ? { jev: { ...DEFAULTS.jev, ...v.jev }, juice: { ...DEFAULTS.juice, ...v.juice } } : DEFAULTS; } catch { return DEFAULTS; } }

export const useSpecialists = create<SpecialistSettings & { set(p: Partial<SpecialistSettings>): void; jevTokens: number }>((set, get) => ({
  ...load(), jevTokens: 0,
  set(p) { set(p); try { const { jev, juice } = get(); localStorage.setItem(LS, JSON.stringify({ jev, juice })); } catch { /* storage unavailable: settings last for this session */ } },
}));

export const specialistFetch = () => smartFetch(() => useApp.getState().bridge);

/** Why a specialist cannot be used right now (or undefined when it can). */
export async function unavailable(which: "jev" | "juice"): Promise<string | undefined> {
  const s = useSpecialists.getState();
  if (useApp.getState().settings.localOnly) return "Local-only mode is on — hosted services are not called.";
  if (!(which === "jev" ? s.jev.enabled : s.juice.enabled)) return `${which === "jev" ? "Jev" : "Juice-1"} is switched off.`;
  try { if (!(await vault.get(which === "jev" ? TYPESAFE_KEY : JUICE_KEY))) return `Needs a ${which === "jev" ? "TypeSafe" : "Juice"} API key.`; } catch (e) { return (e as Error).message; }
  return undefined;
}

/** Jev as the team judge, or undefined when it is off / unconfigured. */
export async function jevJudge(): Promise<TeamJudge | undefined> {
  if (await unavailable("jev")) return undefined;
  const { jev } = useSpecialists.getState();
  const apiKey = (await vault.get(TYPESAFE_KEY))!;
  return typesafe.jevJudge({ apiKey, fetch: specialistFetch(), uses: { completion: jev.completion, commands: jev.commands, routing: jev.routing }, onUsage: (u) => useSpecialists.setState((s) => ({ jevTokens: s.jevTokens + u.input_tokens + u.output_tokens })) });
}

/** One Juice-1 design. Asks the user before every send (prompt leaves the app, credits are spent). */
export async function juiceGenerate(prompt: string, o: { signal?: AbortSignal; onProgress?: (line: string) => void; who?: string } = {}): Promise<juiceApi.DesignResult> {
  const why = await unavailable("juice"); if (why) throw new Error(`Juice-1 is unavailable: ${why}`);
  const ok = await requestApproval({ kind: "other", title: "Send this brief to Juice-1 (MagicPath)?", detail: `${o.who ? `${o.who} wants a design. ` : ""}${JUICE_DISCLOSURE}\n\nBrief: ${prompt.slice(0, 600)}` }, o.signal);
  if (!ok) throw new Error("The user declined sending the brief to Juice-1. Nothing was sent.");
  const apiKey = (await vault.get(JUICE_KEY))!;
  try {
    return await juiceApi.generateDesign({ prompt }, { apiKey, fetch: specialistFetch(), signal: o.signal, onProgress: (g) => o.onProgress?.(`Juice-1: ${g.status}${g.stages?.page?.chars ? ` (${g.stages.page.chars} chars)` : ""}`) });
  } catch (e) { if (e instanceof juiceApi.JuiceError) throw new Error(juiceApi.explainJuiceError(e)); throw e; }
}

/** Verify a key against the real API (TypeSafe GET /v1/models, Juice GET /me). */
export async function verifyKey(which: "jev" | "juice", apiKey: string): Promise<string> {
  const f = specialistFetch();
  if (which === "jev") { const m = await typesafe.listModels({ apiKey, fetch: f }); return `Key works — models: ${m.map((x) => x.name).join(", ") || "none listed"}`; }
  try { const me = await juiceApi.juice.me({ apiKey, fetch: f }); return `Key works — ${me.api_key?.name ?? me.api_key?.prefix ?? "key"} · ${me.active_jobs} active job(s)`; }
  catch (e) { if (e instanceof juiceApi.JuiceError) throw new Error(juiceApi.explainJuiceError(e)); throw e; }
}
