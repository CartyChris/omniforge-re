/**
 * "Connect everything": the pure parts of finding every way the user can reach a model — which provider preset an
 * environment variable belongs to, and how a sync run is summarised. The UI (apps/web/src/pages/Connect.tsx) runs the probes.
 */
import { PRESETS } from "./registry.js";

/** Well-known environment variable names → provider preset id. Only names, never values, are matched here. */
export const ENV_KEY_PRESETS: Record<string, string> = {
  OPENAI_API_KEY: "openai",
  ANTHROPIC_API_KEY: "anthropic",
  GEMINI_API_KEY: "gemini",
  GOOGLE_API_KEY: "gemini",
  GOOGLE_GENERATIVE_AI_API_KEY: "gemini",
  XAI_API_KEY: "xai",
  GROK_API_KEY: "xai",
  MOONSHOT_API_KEY: "moonshot",
  KIMI_API_KEY: "moonshot",
  OPENROUTER_API_KEY: "openrouter",
  GROQ_API_KEY: "groq",
  MISTRAL_API_KEY: "mistral",
  DEEPSEEK_API_KEY: "deepseek",
  TOGETHER_API_KEY: "together",
  TOGETHER_AI_API_KEY: "together",
  FIREWORKS_API_KEY: "fireworks",
  CEREBRAS_API_KEY: "cerebras",
  PERPLEXITY_API_KEY: "perplexity",
  PPLX_API_KEY: "perplexity",
  HF_TOKEN: "huggingface",
  HUGGINGFACE_API_KEY: "huggingface",
  HUGGING_FACE_HUB_TOKEN: "huggingface",
  NVIDIA_API_KEY: "nvidia",
  NGC_API_KEY: "nvidia",
  AI_GATEWAY_API_KEY: "vercel-gateway",
  VERCEL_AI_GATEWAY_API_KEY: "vercel-gateway",
  ZAI_API_KEY: "zai",
  Z_AI_API_KEY: "zai",
  ZHIPUAI_API_KEY: "zai",
  GLM_API_KEY: "zai",
  ZAI_CODING_API_KEY: "zai-coding",
  DASHSCOPE_API_KEY: "dashscope",
  OLLAMA_API_KEY: "ollama-cloud",
  VENICE_API_KEY: "venice",
  CHUTES_API_KEY: "chutes",
  CHUTES_API_TOKEN: "chutes",
  UNALIGNED_API_KEY: "unaligned",
};

/** Aliases a bridge may use for the provider of a key ("google" → gemini, "zhipu" → zai …). */
const PROVIDER_ALIASES: Record<string, string> = { google: "gemini", "google-gemini": "gemini", grok: "xai", "x.ai": "xai", kimi: "moonshot", hf: "huggingface", "hugging-face": "huggingface", zhipu: "zai", "z.ai": "zai", glm: "zai", qwen: "dashscope", alibaba: "dashscope", vercel: "vercel-gateway", "ollama.com": "ollama-cloud", ollamacloud: "ollama-cloud" };

/**
 * The preset an environment key should be imported into. A provider hint from the bridge wins when it names a preset (or a
 * known alias); otherwise the variable name decides. Returns undefined when nothing matches — the UI then says so.
 */
export function presetForEnvKey(name: string, providerHint?: string): string | undefined {
  const ids = new Set(PRESETS.map((p) => p.id));
  const hint = providerHint?.trim().toLowerCase();
  if (hint) {
    // An OLLAMA key is always the cloud API: local Ollama has no key.
    if (hint === "ollama" && /OLLAMA/i.test(name)) return "ollama-cloud";
    if (ids.has(hint)) return hint;
    if (PROVIDER_ALIASES[hint] && ids.has(PROVIDER_ALIASES[hint]!)) return PROVIDER_ALIASES[hint];
  }
  const byName = ENV_KEY_PRESETS[name.trim().toUpperCase()];
  return byName && ids.has(byName) ? byName : undefined;
}

export type SyncState = "idle" | "checking" | "ok" | "needs-action" | "failed" | "unavailable";
export interface SyncRow { id: string; group: "keys" | "local" | "cli" | "oauth" | "env"; label: string; state: SyncState; detail?: string; models?: number }

/** One line for the toast after a sync: what works, what needs the user, what failed. */
export function summarizeSync(rows: SyncRow[]): { ok: number; failed: number; action: number; text: string } {
  const ok = rows.filter((r) => r.state === "ok").length;
  const failed = rows.filter((r) => r.state === "failed").length;
  const action = rows.filter((r) => r.state === "needs-action").length;
  const parts = [`${ok} working`, failed ? `${failed} failed` : "", action ? `${action} need${action === 1 ? "s" : ""} you` : ""].filter(Boolean);
  return { ok, failed, action, text: parts.join(" · ") };
}

/** Mask a secret for display: first 3 and last 4 characters (the bridge masks too; this is for values already in hand). */
export function maskSecret(v: string): string {
  if (v.length <= 8) return "•".repeat(Math.max(4, v.length));
  return `${v.slice(0, 3)}…${v.slice(-4)}`;
}
