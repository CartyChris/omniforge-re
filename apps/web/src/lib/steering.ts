/**
 * Model steering store: one global default plus per-conversation (per-scope) overrides, persisted in localStorage.
 * A scope override only sets the fields it changes; everything else is inherited from the global default.
 * Notes from both levels are combined.
 */
import { create } from "zustand";
import { allPersonas, applySteering, isEmptySteering, setExtraPersonas, type ChatRequest, type Persona, type ModelInfo, type Provider, type Steering } from "@omniforge/core";
import { ls } from "./storage";
import { useApp } from "./store";

export type { Steering } from "@omniforge/core";
export { PERSONAS, allPersonas, applySteering } from "@omniforge/core";

/** Load enabled plugins' agents as personas (ids `plugin:agent`). Cheap after the first call: the plugin list is cached. */
export async function syncPluginPersonas(): Promise<Persona[]> {
  try {
    const { pluginPersonas } = await import("./plugins");
    setExtraPersonas((await pluginPersonas()).map((a) => ({ id: a.id, label: `${a.name} (${a.plugin})`, system: a.prompt || a.description })));
  } catch { /* plugin storage unavailable: built-in personas only */ }
  return allPersonas();
}

const KEY = "omniforge.steering";
/** The scope Build Studio plans use. */
export const BUILD_SCOPE = "studio:build";

interface Saved { global: Steering; scopes: Record<string, Steering> }
interface SteeringState extends Saved {
  /** Replace the steering of a scope (or the global default when scopeId is undefined). */
  put(scopeId: string | undefined, s: Steering): void;
  reset(scopeId: string | undefined): void;
}

/** Drop unset/empty fields but keep text as typed (trailing spaces while typing); clamping happens in applySteering. */
const clean = (s: Steering): Steering => {
  const out: Steering = {};
  if (typeof s.temperature === "number" && Number.isFinite(s.temperature)) out.temperature = Math.min(2, Math.max(0, s.temperature));
  if (typeof s.maxTokens === "number" && Number.isFinite(s.maxTokens)) out.maxTokens = Math.max(1, Math.round(s.maxTokens));
  if (s.reasoning) out.reasoning = s.reasoning;
  if (s.systemPrompt) out.systemPrompt = s.systemPrompt;
  if (s.persona) out.persona = s.persona;
  const notes = (s.notes ?? []).filter((n) => typeof n === "string" && n.trim());
  if (notes.length) out.notes = notes;
  return out;
};
const load = (): Saved => { const v = ls.get<Partial<Saved>>(KEY, {}); return { global: clean(v.global ?? {}), scopes: Object.fromEntries(Object.entries(v.scopes ?? {}).map(([k, s]) => [k, clean(s)]).filter(([, s]) => !isEmptySteering(s as Steering))) }; };

export const useSteeringStore = create<SteeringState>()((set) => ({
  ...load(),
  put: (scopeId, s) => set((st) => {
    const c = clean(s);
    if (scopeId === undefined) return { global: c };
    const scopes = { ...st.scopes }; if (isEmptySteering(c)) delete scopes[scopeId]; else scopes[scopeId] = c;
    return { scopes };
  }),
  reset: (scopeId) => set((st) => { if (scopeId === undefined) return { global: {} }; const scopes = { ...st.scopes }; delete scopes[scopeId]; return { scopes }; }),
}));
useSteeringStore.subscribe((st) => ls.set(KEY, { global: st.global, scopes: st.scopes } satisfies Saved));

/** Combine the global default with a scope override: the override wins field by field; notes are merged. */
export function mergeSteering(global: Steering, own?: Steering): Steering {
  if (!own) return global;
  const out: Steering = { ...global };
  for (const k of ["temperature", "maxTokens", "reasoning", "systemPrompt", "persona"] as const) if (own[k] !== undefined) (out as Record<string, unknown>)[k] = own[k];
  const notes = [...new Set([...(global.notes ?? []), ...(own.notes ?? [])])];
  if (notes.length) out.notes = notes; else delete out.notes;
  return out;
}

/** The effective steering for a scope (non-hook; safe inside async handlers). */
export function steeringFor(scopeId?: string): Steering {
  const st = useSteeringStore.getState();
  return mergeSteering(st.global, scopeId ? st.scopes[scopeId] : undefined);
}

/** React hook: effective steering for a scope, the scope's own override, and setters. */
export function useSteering(scopeId?: string) {
  const global = useSteeringStore((s) => s.global);
  const own = useSteeringStore((s) => (scopeId ? s.scopes[scopeId] : undefined));
  const put = useSteeringStore((s) => s.put); const reset = useSteeringStore((s) => s.reset);
  const steering = mergeSteering(global, own);
  return { steering, global, own, active: !isEmptySteering(steering), put, reset };
}

/** Apply a scope's steering to one request (uses the provider's kind to decide whether temperature can be sent). */
export function steerRequest(req: ChatRequest, scopeId: string | undefined, model: ModelInfo, provider?: Pick<Provider, "kind">): ChatRequest {
  return applySteering(req, steeringFor(scopeId), model, provider?.kind);
}

/** A provider whose every chat request is steered with the scope's settings (read at call time). Works with runOrchestrator too. */
export function steeredProvider(p: Provider, scopeId: string | undefined, model?: ModelInfo): Provider {
  const info = (id: string): ModelInfo => (model?.id === id ? model : useApp.getState().models.find((m) => m.provider === p.id && m.id === id)) ?? { id, provider: p.id, capabilities: ["chat"], capabilitySource: "heuristic", local: p.local };
  return {
    id: p.id, kind: p.kind, label: p.label, local: p.local,
    listModels: (s) => p.listModels(s), health: (s) => p.health(s), embed: p.embed?.bind(p),
    chat: (req) => (async function* () { await syncPluginPersonas(); yield* p.chat(applySteering(req, steeringFor(scopeId), info(req.model), p.kind)); })(),
  };
}
