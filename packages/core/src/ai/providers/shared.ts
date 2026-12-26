import { ProviderError, type ProviderConfig } from "../types.js";

export const redactKey = (s: string, key?: string) => {
  let out = s;
  if (key && key.length > 6) out = out.split(key).join("[REDACTED]");
  return out.replace(/(sk-[A-Za-z0-9_-]{6})[A-Za-z0-9_-]+/g, "$1…[REDACTED]").replace(/(AIza[0-9A-Za-z_-]{4})[0-9A-Za-z_-]+/g, "$1…[REDACTED]");
};

/** The connection closed in the middle of an answer: reported, so half an answer is never taken for a finished one. */
export const cutOff = (cfg: ProviderConfig) => new ProviderError(`${cfg.label} closed the connection before the answer was finished`, undefined, cfg.id, true);

export function joinUrl(base: string, path: string) {
  return base.replace(/\/+$/, "") + "/" + path.replace(/^\/+/, "");
}

/** Seconds a server asked to wait (Retry-After: a number of seconds or an HTTP date); undefined when it did not say. */
export function retryAfterSeconds(header: string | null | undefined, nowMs = Date.now()): number | undefined {
  const v = header?.trim();
  if (!v) return undefined;
  if (/^\d+(\.\d+)?$/.test(v)) return Math.ceil(Number(v));
  const at = Date.parse(v);
  return Number.isNaN(at) ? undefined : Math.max(0, Math.ceil((at - nowMs) / 1000));
}

/** A rate limit that clears within this time is waited out; a longer one is reported with the time to wait. */
export const MAX_RETRY_WAIT_S = 20;
const MAX_RETRIES = 2;

const pause = (ms: number, signal?: AbortSignal | null) => new Promise<void>((resolve, reject) => {
  const stop = () => { clearTimeout(t); reject(new DOMException("Aborted", "AbortError")); };
  const t = setTimeout(() => { signal?.removeEventListener("abort", stop); resolve(); }, ms);
  if (signal?.aborted) stop(); else signal?.addEventListener("abort", stop, { once: true });
});

export async function http(cfg: ProviderConfig, path: string, init: RequestInit & { json?: unknown; signal?: AbortSignal; headers?: Record<string, string> }, fetchImpl: typeof fetch = globalThis.fetch, attempt = 0): Promise<Response> {
  const url = joinUrl(cfg.baseUrl, path);
  let res: Response;
  try {
    res = await fetchImpl(url, {
      ...init,
      body: init.json !== undefined ? JSON.stringify(init.json) : init.body,
      headers: { "content-type": "application/json", ...cfg.headers, ...init.headers },
    });
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    const cause = (e as { cause?: { code?: string; message?: string } }).cause;
    const why = cause?.code ?? cause?.message ?? (e as Error).message;
    throw new ProviderError(`Cannot reach ${cfg.label} at ${cfg.baseUrl}: ${redactKey(String(why), cfg.apiKey)}${cfg.local ? ". Is the service running and is the port correct?" : ""}`, undefined, cfg.id, true);
  }
  if (!res.ok) {
    const wait = res.status === 429 || res.status === 503 || res.status === 529 ? retryAfterSeconds(res.headers?.get("retry-after")) : undefined;
    if (wait !== undefined && wait <= MAX_RETRY_WAIT_S && attempt < MAX_RETRIES && init.method === "POST") {
      await pause(wait * 1000, init.signal);
      return http(cfg, path, init, fetchImpl, attempt + 1);
    }
    const body = redactKey((await res.text().catch(() => "")).slice(0, 600), cfg.apiKey);
    let msg = body;
    try {
      const j = JSON.parse(body);
      msg = j.error?.message ?? j.error ?? j.message ?? body;
      if (typeof msg !== "string") msg = JSON.stringify(msg);
    } catch { /* keep raw */ }
    throw new ProviderError(`${cfg.label} returned HTTP ${res.status}${msg ? `: ${msg}` : ""}${wait ? ` (try again in ${wait < 120 ? `${wait} seconds` : `${Math.ceil(wait / 60)} minutes`})` : ""}`, res.status, cfg.id, res.status === 429 || res.status >= 500);
  }
  return res;
}
