/**
 * Juice (MagicPath's design-taste model, "Juice-1") API client, written to the official contract
 * (https://api.tryjuice.ai/v1/openapi.json, https://tryjuice.ai/llms-full.txt):
 *   POST /generations { prompt, model?, seed?, images?, reference_ids?, count?, external_reference? }  (+ Idempotency-Key)
 *   GET  /generations/{id}            → the generation (status pending → processing → completed | failed | canceled | deleted)
 *   GET  /generations/{id}/html       → text/html of the finished design (409 GENERATION_NOT_COMPLETED before)
 *   POST /generations/{id}/cancel     GET /me     GET /models
 * Errors: { error: { code, message, request_id, details } }. 402 INSUFFICIENT_FUNDS (details.billing_url), 429
 * TOO_MANY_REQUESTS (Retry-After), 403 REQUEST_NOT_ALLOWED, 401 UNAUTHORIZED. Fields left out, never null.
 *
 * Every generation spends the user's Juice credits and sends the prompt to MagicPath; callers must disclose that and
 * make it opt-in. Browsers cannot call the API directly (no CORS), so the web app passes a forwarding fetch.
 */
export const JUICE_API = "https://api.tryjuice.ai/v1";
export const JUICE_BILLING_URL = "https://tryjuice.ai/platform/dashboard/billing";

export type JuiceStatus = "pending" | "processing" | "completed" | "failed" | "canceled" | "deleted";
export interface JuiceGeneration {
  id: string; object: "generation"; model: string; prompt?: string; status: JuiceStatus; title?: string | null;
  stages?: { page?: { status: string; chars?: number | null; finish_reason?: string | null }; images?: { status: string; generated?: number | null; total?: number | null } };
  usage?: { prompt_tokens: number | null; completion_tokens: number | null; images_generated: number | null } | null;
  warnings?: string[]; error?: { code: string; message: string } | null; artifacts?: { html: string | null; assets: unknown[] } | null;
  created_at?: string; completed_at?: string | null;
}
export interface CreateGeneration { prompt: string; model?: string; seed?: number; images?: string[]; reference_ids?: string[]; count?: number; external_reference?: string }
export interface JuiceOptions { apiKey: string; fetch?: typeof fetch; base?: string; signal?: AbortSignal }

export class JuiceError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string, readonly details?: Record<string, unknown>, readonly retryAfterS?: number) { super(message); this.name = "JuiceError"; }
  get billingUrl(): string | undefined { return this.code === "INSUFFICIENT_FUNDS" ? String(this.details?.billing_url ?? JUICE_BILLING_URL) : undefined; }
}

/** A user-facing explanation for each documented error code. */
export function explainJuiceError(e: JuiceError): string {
  switch (e.code) {
    case "INSUFFICIENT_FUNDS": return `Your Juice account is out of credits — nothing was created. Add credits at ${e.billingUrl}.`;
    case "TOO_MANY_REQUESTS": return `Juice already has the maximum number of designs in progress for your account — nothing was created. Try again${e.retryAfterS ? ` in ${e.retryAfterS} s` : " shortly"}.`;
    case "REQUEST_NOT_ALLOWED": return "Juice refused this brief under its usage policy — nothing was created. Try a different brief.";
    case "UNAUTHORIZED": return `Juice rejected the API key (${e.message}). Check it under API keys in the Juice dashboard.`;
    case "PLATFORM_ACCESS_DISABLED": return "API access is turned off for this Juice account.";
    case "PLATFORM_UNAVAILABLE": return "Juice is unavailable right now. Try again in a bit.";
    default: return `Juice: ${e.message}${e.code ? ` (${e.code})` : ""}`;
  }
}

/** Build a create body: only the fields that are set (the API rejects null), trimmed and within the documented limits. */
export function createBody(c: CreateGeneration): CreateGeneration {
  const prompt = c.prompt.trim();
  if (!prompt) throw new JuiceError("The brief is empty", 400, "INVALID_REQUEST");
  if (prompt.length > 32_000) throw new JuiceError("The brief is longer than 32,000 characters", 400, "INVALID_REQUEST");
  const out: CreateGeneration = { prompt };
  if (c.model) out.model = c.model;
  if (c.seed !== undefined) out.seed = c.seed;
  if (c.images?.length) out.images = c.images.slice(0, 4);
  if (c.reference_ids?.length) out.reference_ids = c.reference_ids.slice(0, 5);
  if (c.count !== undefined && c.count !== 1) out.count = Math.max(1, Math.min(4, Math.round(c.count)));
  if (c.external_reference) out.external_reference = c.external_reference.slice(0, 256);
  return out;
}

async function req(method: string, path: string, o: JuiceOptions & { body?: unknown; headers?: Record<string, string>; text?: boolean }): Promise<any> {
  if (!o.apiKey) throw new JuiceError("No Juice API key is configured", 0, "UNAUTHORIZED");
  const f = o.fetch ?? fetch;
  const headers: Record<string, string> = { authorization: `Bearer ${o.apiKey}`, accept: o.text ? "text/html" : "application/json", ...o.headers };
  if (o.body !== undefined) headers["content-type"] = "application/json";
  const res = await f(`${(o.base ?? JUICE_API).replace(/\/$/, "")}${path}`, { method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body), signal: o.signal });
  if (res.ok) return o.text ? res.text() : res.json();
  const j = await res.json().catch(() => undefined);
  const e = j?.error ?? {};
  throw new JuiceError(String(e.message ?? `HTTP ${res.status}`), res.status, e.code ?? (res.status === 401 ? "UNAUTHORIZED" : undefined), e.details, Number(res.headers.get("retry-after")) || undefined);
}

export const juice = {
  create: (c: CreateGeneration, o: JuiceOptions & { idempotencyKey?: string }) => req("POST", "/generations", { ...o, body: createBody(c), headers: o.idempotencyKey ? { "idempotency-key": o.idempotencyKey } : undefined }) as Promise<JuiceGeneration | { object: "list"; data: JuiceGeneration[] }>,
  get: (id: string, o: JuiceOptions) => req("GET", `/generations/${encodeURIComponent(id)}`, o) as Promise<JuiceGeneration>,
  html: (id: string, o: JuiceOptions) => req("GET", `/generations/${encodeURIComponent(id)}/html`, { ...o, text: true }) as Promise<string>,
  cancel: (id: string, o: JuiceOptions) => req("POST", `/generations/${encodeURIComponent(id)}/cancel`, o) as Promise<JuiceGeneration>,
  me: (o: JuiceOptions) => req("GET", "/me", o) as Promise<{ api_key: { prefix: string; name: string }; active_jobs: number; limits: { max_active_jobs: number | null } }>,
  models: (o: JuiceOptions) => req("GET", "/models", o) as Promise<{ data: { id: string; default?: boolean; aliases?: string[] }[] }>,
};

export interface DesignResult { id: string; html: string; title?: string | null; model: string; warnings: string[]; usage?: JuiceGeneration["usage"] }
export const TERMINAL: JuiceStatus[] = ["completed", "failed", "canceled", "deleted"];

/**
 * Create one design and wait for it: create (with an Idempotency-Key so a retried create never makes a second job),
 * poll every `pollMs` until it ends, then fetch the HTML. Aborting cancels the job on Juice's side.
 */
export async function generateDesign(c: CreateGeneration, o: JuiceOptions & { pollMs?: number; timeoutMs?: number; idempotencyKey?: string; onProgress?: (g: JuiceGeneration) => void; sleep?: (ms: number, signal?: AbortSignal) => Promise<void> }): Promise<DesignResult> {
  const sleep = o.sleep ?? ((ms: number, signal?: AbortSignal) => new Promise<void>((res, rej) => { const t = setTimeout(res, ms); signal?.addEventListener("abort", () => { clearTimeout(t); rej(new DOMException("Aborted", "AbortError")); }, { once: true }); }));
  const key = o.idempotencyKey ?? (globalThis.crypto?.randomUUID?.() ?? `of-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const created = await juice.create({ ...c, count: 1 }, { ...o, idempotencyKey: key });
  let g = ("data" in created ? created.data[0] : created) as JuiceGeneration;
  if (!g?.id) throw new JuiceError("Juice did not return a generation id", 502);
  o.onProgress?.(g);
  const started = Date.now(); const limit = o.timeoutMs ?? 15 * 60_000; let failures = 0;
  try {
    while (!TERMINAL.includes(g.status)) {
      if (Date.now() - started > limit) throw new JuiceError(`The design was not ready after ${Math.round(limit / 60_000)} minutes; it is still running on Juice (${g.id})`, 504, "TIMEOUT");
      await sleep(o.pollMs ?? 3_000, o.signal);
      try { g = await juice.get(g.id, o); failures = 0; o.onProgress?.(g); }
      catch (e) { if ((e as Error).name === "AbortError") throw e; const s = (e as JuiceError).status; if ((s === 429 || s >= 500 || s === 0) && ++failures < 5) continue; throw e; }
    }
  } catch (e) {
    if ((e as Error).name === "AbortError") { await juice.cancel(g.id, { ...o, signal: undefined }).catch(() => {}); }
    throw e;
  }
  if (g.status !== "completed") throw new JuiceError(g.error?.message ?? `The design ended as ${g.status}`, 200, g.error?.code ?? g.status.toUpperCase());
  const html = await juice.html(g.id, o);
  return { id: g.id, html, title: g.title, model: g.model, warnings: g.warnings ?? [], usage: g.usage };
}
