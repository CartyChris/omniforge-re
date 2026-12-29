/** What every hosted route gets around its handler: a rate limit per client, and answers for the one-file edition. */
import { crossSite, json } from "../http.js";
import { createRateLimiter, vercelClient, type Budget, type RateLimiter } from "../ratelimit.js";
import type { WebHandler } from "./adapter.js";

const MIN = 60_000;
/** Sized for one person working fast, with room for a few people behind one address. `concurrent`: requests still being answered. */
export const BUDGETS = {
  analyze: { limit: 30, windowMs: 10 * MIN, burst: 10, concurrent: 3 },
  /** inspect, then one download per repository (8 at most) */
  repo: { limit: 60, windowMs: 10 * MIN, burst: 24 },
  /** agent teams call models in parallel; a deploy uploads many files */
  forward: { limit: 600, windowMs: MIN, burst: 200 },
  probe: { limit: 60, windowMs: MIN, burst: 30 },
  binary: { limit: 20, windowMs: 10 * MIN, burst: 8 },
  /** Debian (78 MB) and Wine (118 MB) are 48 ranges of 4 MiB together; a page that reads in small pieces needs a few hundred */
  image: { limit: 1200, windowMs: 10 * MIN, burst: 400 },
} satisfies Record<string, Budget & { concurrent?: number }>;
export type Route = keyof typeof BUDGETS;

/**
 * Routes that answer a page with `Origin: null`: the one-file edition, opened from disk. Any website can make such a page too (a sandboxed iframe), so
 * this opens these routes to everyone's browser. They hold no session, cookie or key of ours, and never reach a private address when hosted.
 * `forward` stays closed because people's API keys pass through it.
 */
const NULL_ORIGIN: ReadonlySet<Route> = new Set<Route>(["analyze", "repo", "probe", "binary"]);
const LEASE_MS = 330_000; // longer than any function may run

export interface HostedOptions { /** null: no limits */ limiter?: RateLimiter | null; client?: (req: Request) => string; nullOrigin?: boolean }
const shared = createRateLimiter();

const refuse = (message: string, retryAfter: number) => json({ error: message, code: "rate-limited", retryAfter }, 429, { "retry-after": String(retryAfter) });

/** The same response, with `done` called once its body has been read to the end, failed or been dropped. */
function whenRead(res: Response, done: () => void): Response {
  if (!res.body) { done(); return res; }
  const reader = res.body.getReader();
  const body = new ReadableStream<Uint8Array>({
    async pull(c) { try { const r = await reader.read(); if (r.done) { done(); c.close(); } else c.enqueue(r.value); } catch (e) { done(); c.error(e); } },
    cancel(reason) { done(); return reader.cancel(reason); },
  });
  return new Response(body, { status: res.status, headers: res.headers });
}

export function hosted(route: Route, handler: WebHandler, o: HostedOptions = {}): WebHandler {
  const { limiter = shared, client = vercelClient } = o; const open = NULL_ORIGIN.has(route) && o.nullOrigin !== false; const budget: Budget & { concurrent?: number } = BUDGETS[route];
  const answer: WebHandler = async (req) => {
    // a page on another site is about to be refused by these handlers; it must not use up its visitor's budget
    if (!limiter || (!NULL_ORIGIN.has(route) && crossSite(req))) return handler(req);
    const key = `${route} ${client(req)}`; const r = limiter.rateLimit({ key, ...budget });
    if (!r.ok) return refuse(`Too many requests from your network to OmniForge's own server. Try again in ${r.retryAfter} s.`, r.retryAfter);
    if (!budget.concurrent) return handler(req);
    const done = limiter.acquire(key, budget.concurrent, LEASE_MS);
    if (!done) return refuse(`${budget.concurrent} analyses are already running from your network. Wait for one to finish, or cancel it.`, 15);
    try { return whenRead(await handler(req), done); } catch (e) { done(); throw e; }
  };
  if (!open) return answer;
  return async (req) => {
    const fromFile = req.headers.get("origin") === "null";
    if (req.method === "OPTIONS") return new Response(null, { status: fromFile ? 204 : 403, headers: { vary: "Origin", ...(fromFile ? { "access-control-allow-origin": "null", "access-control-allow-methods": "POST", "access-control-allow-headers": "content-type", "access-control-max-age": "600" } : {}) } });
    const res = await answer(req);
    res.headers.append("vary", "Origin");
    if (fromFile) { res.headers.set("access-control-allow-origin", "null"); res.headers.set("access-control-expose-headers", "retry-after, x-final-url, x-content-type"); }
    return res;
  };
}
