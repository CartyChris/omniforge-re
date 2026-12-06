/**
 * Model steering: user-chosen sampling, output budget, reasoning effort, persona, extra system prompt and notes,
 * applied to any ChatRequest in one place so every surface (chat, Build Studio agents, one-shot asks) behaves alike.
 *
 * Safety: the SECURITY_PREAMBLE always stays first in the system text and is never replaced; user text is appended
 * after it and after the surface's own instructions.
 */
import { SECURITY_PREAMBLE } from "./untrusted.js";
import type { ChatRequest, ModelInfo, ProviderKind } from "./types.js";

export type ReasoningEffort = NonNullable<ChatRequest["reasoning"]>;

export interface Steering {
  /** Sampling temperature. Clamped to 0–2 (0–1 for Anthropic). */
  temperature?: number;
  /** Output token budget. Clamped to 1…model.maxOutput (or 200k). */
  maxTokens?: number;
  reasoning?: ReasoningEffort;
  /** Extra system instructions written by the user (trusted, appended after the built-in instructions). */
  systemPrompt?: string;
  /** Id of a built-in persona from PERSONAS. */
  persona?: string;
  /** Short standing notes from the user, appended as a list. */
  notes?: string[];
}

export interface Persona { id: string; label: string; system: string }

export const PERSONAS: Persona[] = [
  { id: "rebuild-architect", label: "Rebuild architect", system: "Act as a rebuild architect: recover the behaviour of the original app precisely, separate recovered facts from inferences, and design a clean, conventional structure (pages, components, state, data, API) before writing code." },
  { id: "pixel-perfect-ui", label: "Pixel-perfect UI", system: "Act as a pixel-perfect UI engineer: match spacing, typography, colour and layout exactly, keep components accessible (keyboard, focus, contrast, labels) and responsive down to 320px wide." },
  { id: "game-developer", label: "Game developer", system: "Act as a game developer: think in game loops, frame budgets, input handling, entity state and deterministic updates; favour smooth 60fps rendering and simple, tweakable game-feel constants." },
  { id: "security-reviewer", label: "Security reviewer", system: "Act as a security reviewer: look for injection, auth and access-control gaps, secret exposure, unsafe deserialisation and SSRF; cite exact files and lines and give a concrete fix for each issue." },
  { id: "concise-senior", label: "Concise senior engineer", system: "Act as a concise senior engineer: answer directly, lead with the decision, keep explanations short, and show only the code that matters." },
  { id: "teacher", label: "Teacher", system: "Act as a patient teacher: explain the why step by step, define jargon on first use, use small examples, and check understanding with a short recap." },
];

/** Personas contributed at runtime (installed plugins' agents). Untrusted text the user chose: capped, never labelled trusted. */
const extraPersonas: Persona[] = [];
export function setExtraPersonas(list: Persona[]): void {
  const seen = new Set(PERSONAS.map((p) => p.id));
  extraPersonas.splice(0, extraPersonas.length, ...list.filter((p) => p.id && !seen.has(p.id) && p.system?.trim()).slice(0, 100).map((p) => ({ id: p.id.slice(0, 120), label: (p.label || p.id).slice(0, 80), system: p.system.trim().slice(0, 8_000) })));
}
export const allPersonas = (): Persona[] => [...PERSONAS, ...extraPersonas];
export const personaById = (id?: string): Persona | undefined => (id ? allPersonas().find((p) => p.id === id || p.label.toLowerCase() === id.toLowerCase()) : undefined);

export const STEERING_NOTES_HEADING = "Steering notes from the user (trusted):";
export const STEERING_PROMPT_HEADING = "Additional instructions from the user (trusted):";

/** OpenAI reasoning families (o1/o3/o4…, gpt-5 except the chat variant) only accept the default temperature. */
const OPENAI_REASONING_RE = /(^|[/:])(o\d(?:-[\w.]+)?|gpt-5(?!-chat)(?:[\w.-]*)?)$/i;

const isOn = (r?: ChatRequest["reasoning"]) => !!r && r !== "off";

/**
 * Whether a temperature can be sent with this request. Mirrors the providers:
 * - Anthropic (anthropic.ts) drops temperature when extended thinking is on — the API rejects the pair.
 * - OpenAI reasoning models (o-series, gpt-5) reject any non-default temperature, so it is dropped for them.
 * - Ollama and other OpenAI-compatible servers accept both.
 */
export function temperatureAllowed(model: Pick<ModelInfo, "id">, reasoning: ChatRequest["reasoning"], kind?: ProviderKind): boolean {
  const anthropic = kind === "anthropic" || (kind === undefined && /claude/i.test(model.id));
  if (anthropic && isOn(reasoning)) return false;
  if (kind !== "anthropic" && kind !== "ollama" && OPENAI_REASONING_RE.test(model.id)) return false;
  return true;
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);

/** True when the steering would change nothing. */
export function isEmptySteering(s?: Steering): boolean {
  if (!s) return true;
  return !finite(s.temperature) && !finite(s.maxTokens) && !s.reasoning && !s.systemPrompt?.trim() && !personaById(s.persona) && !(s.notes ?? []).some((n) => n.trim());
}

/** Normalise a steering object: clamp numbers, trim text, drop empties. */
export function normalizeSteering(s: Steering, model?: Pick<ModelInfo, "maxOutput">, kind?: ProviderKind): Steering {
  const out: Steering = {};
  if (finite(s.temperature)) out.temperature = Math.round(clamp(s.temperature, 0, kind === "anthropic" ? 1 : 2) * 100) / 100;
  if (finite(s.maxTokens)) out.maxTokens = Math.round(clamp(s.maxTokens, 1, model?.maxOutput ?? 200_000));
  if (s.reasoning && ["off", "low", "medium", "high"].includes(s.reasoning)) out.reasoning = s.reasoning;
  if (s.systemPrompt?.trim()) out.systemPrompt = s.systemPrompt.trim().slice(0, 8_000);
  if (personaById(s.persona)) out.persona = personaById(s.persona)!.id;
  const notes = (s.notes ?? []).map((n) => n.trim()).filter(Boolean).slice(0, 30).map((n) => n.slice(0, 500));
  if (notes.length) out.notes = notes;
  return out;
}

/** The text steering adds to the system prompt (persona, custom prompt, notes), or "" when none. */
export function steeringSystemText(s: Steering): string {
  const parts: string[] = [];
  const p = personaById(s.persona);
  if (p) parts.push(`Persona: ${p.label}. ${p.system}`);
  if (s.systemPrompt?.trim()) parts.push(`${STEERING_PROMPT_HEADING}\n${s.systemPrompt.trim()}`);
  const notes = (s.notes ?? []).map((n) => n.trim()).filter(Boolean);
  if (notes.length) parts.push(`${STEERING_NOTES_HEADING}\n${notes.map((n) => `- ${n}`).join("\n")}`);
  return parts.join("\n\n");
}

/**
 * Apply user steering to a request. Returns the same request object when the steering is empty.
 * `kind` is the provider kind when known (Provider.kind); otherwise it is guessed from the model id.
 */
export function applySteering(req: ChatRequest, steering: Steering | undefined, model: ModelInfo, kind?: ProviderKind): ChatRequest {
  if (isEmptySteering(steering)) return req;
  const s = normalizeSteering(steering!, model, kind);
  const out: ChatRequest = { ...req };
  if (s.temperature !== undefined) out.temperature = s.temperature;
  if (s.maxTokens !== undefined) out.maxTokens = s.maxTokens;
  if (s.reasoning) out.reasoning = s.reasoning;
  const add = steeringSystemText(s);
  if (add) {
    const base = (req.system ?? "").trim();
    const withPreamble = base.startsWith(SECURITY_PREAMBLE) ? base : base.includes(SECURITY_PREAMBLE) ? `${SECURITY_PREAMBLE}\n\n${base.replace(SECURITY_PREAMBLE, "").trim()}` : base ? `${SECURITY_PREAMBLE}\n\n${base}` : SECURITY_PREAMBLE;
    out.system = `${withPreamble}\n\n${add}`;
  }
  if (out.temperature !== undefined && !temperatureAllowed(model, out.reasoning, kind)) delete out.temperature;
  return out;
}
