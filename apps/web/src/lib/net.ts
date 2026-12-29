/**
 * Network routing for AI provider calls.
 *   • local model servers (localhost) → via the paired bridge when available (works on HTTPS pages, Safari, any CORS config)
 *   • public APIs known to allow browser CORS → direct
 *   • other allow-listed APIs → bridge forwarder if paired, else the hosted /api/forward
 *   • anything else → direct (user's custom endpoint; CORS is the endpoint's responsibility)
 * The one-file edition has no forwarder of its own and never uses the hosted one: a key goes to its provider or nowhere.
 */
import { oneFileVersion } from "./assets";
import { isTauri, type Bridge } from "./bridge";
import { forwardBody } from "./forward-body";

const DIRECT_OK = new Set(["api.osv.dev", "api.anthropic.com", "api.openai.com", "openrouter.ai", "generativelanguage.googleapis.com", "api.mistral.ai", "api.groq.com", "api.together.xyz", "api.deepseek.com", "api.github.com"]);
// Netlify / Cloudflare deploy APIs are not relied on for browser CORS (Cloudflare's API does not allow it): they always go through a forwarder.
const FORWARDABLE = new Set(["api.x.ai", "api.moonshot.ai", "api.moonshot.cn", "api.vercel.com", "api.netlify.com", "api.cloudflare.com", "api.fireworks.ai", "api.cerebras.ai", "api.perplexity.ai", "router.huggingface.co", "integrate.api.nvidia.com", "ai-gateway.vercel.sh", "api.z.ai", "dashscope-intl.aliyuncs.com", "ollama.com", "api.unaligned.pw", "api.venice.ai", "llm.chutes.ai",
  "api.typesafe.ai", "api.tryjuice.ai", // Jev (TypeSafe) and Juice-1 (MagicPath) refuse browser CORS: always forwarded
  ...DIRECT_OK]);
const isLocal = (h: string) => h === "localhost" || h === "127.0.0.1" || h === "[::1]" || h === "::1";

async function straight(url: URL, init?: RequestInit): Promise<Response> {
  try { return await fetch(url, init); }
  catch (e) {
    if ((e as Error).name === "AbortError" || init?.signal?.aborted) throw e;
    throw new Error(`${url.hostname} did not answer. Either there is no connection, or it does not accept calls from a browser page; the one-file edition never sends your key through a server instead. OpenRouter, Anthropic, Gemini and local models work from this file, and the paired desktop app reaches the others.`, { cause: e });
  }
}

export function smartFetch(getBridge: () => Bridge | null, hostedBase = ""): typeof fetch {
  return async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const bridge = getBridge();
    if (isLocal(url.hostname)) {
      if (bridge) return bridge.fetchLike(url.toString(), init);
      return fetch(url, init); // direct: works on localhost dev and in Chrome/Firefox; surfaced clearly when it fails
    }
    // Desktop app: every provider call goes through the local engine (no browser CORS rules, one place to enforce the host allow-list).
    if (DIRECT_OK.has(url.hostname)) return bridge && isTauri() ? bridge.fetchLike(url.toString(), init) : fetch(url, init);
    if (FORWARDABLE.has(url.hostname)) {
      if (bridge) return bridge.fetchLike(url.toString(), init);
      if (oneFileVersion()) return straight(url, init);
      const headers: Record<string, string> = {}; new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
      return fetch(`${hostedBase}/api/forward`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url: url.toString(), method: init?.method ?? "GET", headers, body: null, ...forwardBody(init?.body) }), signal: init?.signal });
    }
    return fetch(url, init);
  };
}
