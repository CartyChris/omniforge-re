/**
 * API keys the user already exported in their LOGIN shell (~/.zshrc, ~/.zprofile …). A GUI app on macOS does not inherit that environment,
 * so the desktop engine runs `$SHELL -ilc` once, reads only the KNOWN names below, and offers them to the vault ("sync from your shell").
 * Values are never written to disk and never logged; the list endpoint returns only presence and a masked form.
 */

export interface KnownEnvKey { name: string; provider: string }

/** Known names → OmniForge provider ids (packages/core/src/ai/registry.ts) or integration ids (github, vercel, typesafe, juice). */
export const KNOWN_ENV_KEYS: KnownEnvKey[] = [
  { name: "OPENAI_API_KEY", provider: "openai" },
  { name: "ANTHROPIC_API_KEY", provider: "anthropic" },
  { name: "GEMINI_API_KEY", provider: "gemini" },
  { name: "GOOGLE_API_KEY", provider: "gemini" },
  { name: "OPENROUTER_API_KEY", provider: "openrouter" },
  { name: "ZAI_API_KEY", provider: "zai" },
  { name: "Z_AI_API_KEY", provider: "zai" },
  { name: "OLLAMA_API_KEY", provider: "ollama" },
  { name: "XAI_API_KEY", provider: "xai" },
  { name: "GROQ_API_KEY", provider: "groq" },
  { name: "MISTRAL_API_KEY", provider: "mistral" },
  { name: "DEEPSEEK_API_KEY", provider: "deepseek" },
  { name: "TOGETHER_API_KEY", provider: "together" },
  { name: "FIREWORKS_API_KEY", provider: "fireworks" },
  { name: "CEREBRAS_API_KEY", provider: "cerebras" },
  { name: "PERPLEXITY_API_KEY", provider: "perplexity" },
  { name: "HF_TOKEN", provider: "huggingface" },
  { name: "NVIDIA_API_KEY", provider: "nvidia" },
  { name: "DASHSCOPE_API_KEY", provider: "dashscope" },
  { name: "MOONSHOT_API_KEY", provider: "moonshot" },
  { name: "TYPESAFE_API_KEY", provider: "typesafe" },
  { name: "JUICE_API_KEY", provider: "juice" },
  { name: "GITHUB_TOKEN", provider: "github" },
  { name: "GH_TOKEN", provider: "github" },
  { name: "VERCEL_TOKEN", provider: "vercel" },
];
export const KNOWN_ENV_NAMES = new Set(KNOWN_ENV_KEYS.map((k) => k.name));

/** Markers printed around the environment dump, so login-shell chatter (motd, rc-file echoes) is never mistaken for variables. */
export const ENV_START = "__OMNIFORGE_ENV_START__";
export const ENV_END = "__OMNIFORGE_ENV_END__";
/** The command run as `$SHELL -ilc <this>`: NUL-separated when `env -0` exists (GNU and macOS), newline-separated otherwise. */
export const LOGIN_ENV_COMMAND = `printf '\\n${ENV_START}\\n'; env -0 2>/dev/null || env; printf '${ENV_END}\\n'`;

/**
 * Parse the dump between the markers into name → value for the known names only (everything else is dropped immediately).
 * With `env -0` multi-line values survive; with plain `env` a continuation line (no NAME= prefix) is joined to the previous value.
 */
export function parseLoginEnv(out: string, names: Set<string> = KNOWN_ENV_NAMES): Map<string, string> {
  const s = out.indexOf(ENV_START); const e = out.lastIndexOf(ENV_END);
  const body = s >= 0 ? out.slice(s + ENV_START.length + 1, e > s ? e : undefined) : out;
  const res = new Map<string, string>();
  const nul = body.includes("\0");
  const entries: string[] = [];
  if (nul) entries.push(...body.split("\0"));
  else for (const line of body.split("\n")) { if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(line) || !entries.length) entries.push(line); else entries[entries.length - 1] += "\n" + line; }
  for (const raw of entries) {
    const ent = raw.replace(/^\n+/, ""); const i = ent.indexOf("="); if (i <= 0) continue;
    const name = ent.slice(0, i); if (!names.has(name)) continue;
    const value = ent.slice(i + 1).replace(/\n$/, "");
    if (value.trim()) res.set(name, value);
  }
  return res;
}

const PREFIXES = /^(sk-ant-(?:api\d+-)?|sk-or-v1-|sk-proj-|sk-svcacct-|sk-|gsk_|xai-|hf_|ghp_|gho_|ghu_|github_pat_|nvapi-|AIza|fw_|csk-|pplx-|vck_)/;

/** "sk-proj-abc…wxyz": a known vendor prefix plus the last 4 characters, only when the key is long enough that this reveals little. */
export function maskEnvSecret(v: string): string {
  const t = v.trim();
  if (t.length < 12) return "…";
  const prefix = PREFIXES.exec(t)?.[1] ?? "";
  const tail = t.length >= 20 ? t.slice(-4) : "";
  return `${prefix}…${tail}`;
}

export interface EnvKeyStatus { name: string; provider: string; present: boolean; masked?: string }
export function envKeyStatuses(found: Map<string, string>): EnvKeyStatus[] {
  return KNOWN_ENV_KEYS.map((k) => { const v = found.get(k.name); return v ? { name: k.name, provider: k.provider, present: true, masked: maskEnvSecret(v) } : { name: k.name, provider: k.provider, present: false }; });
}
