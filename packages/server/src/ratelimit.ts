/**
 * Rate limits for the hosted routes: a token bucket and a count of running requests per client address, in memory.
 *
 * What this does and does not do: every server instance counts for itself, every Vercel function has its own instances, and the platform starts more
 * of them under load. So a client can get several times the numbers below. It stops one address from keeping an instance busy; it is not a quota,
 * not a defence against many addresses, and it is forgotten when an instance stops.
 */
import { isIP } from "node:net";

export interface Budget { /** requests per window, on average */ limit: number; windowMs: number; /** requests at once after a pause (default: limit) */ burst?: number }
export interface RateLimiter {
  /** Takes one request from the key's bucket. `retryAfter` is in whole seconds, 0 when allowed. */
  rateLimit(o: Budget & { key: string }): { ok: boolean; retryAfter: number };
  /** One of `max` running requests for the key: a function that gives it back, or null when all are taken. Given back by itself after `leaseMs`. */
  acquire(key: string, max: number, leaseMs: number): (() => void) | null;
  readonly size: number;
}

export function createRateLimiter(o: { /** the key used longest ago is forgotten first (and starts full again) */ maxKeys?: number; now?: () => number } = {}): RateLimiter {
  const maxKeys = o.maxKeys ?? 20_000; const now = o.now ?? Date.now;
  const buckets = new Map<string, { tokens: number; at: number }>(); const running = new Map<string, Set<{ until: number }>>();
  return {
    rateLimit({ key, limit, windowMs, burst = limit }) {
      const t = now(); const perMs = limit / windowMs; const old = buckets.get(key);
      const tokens = old ? Math.min(burst, old.tokens + Math.max(0, t - old.at) * perMs) : burst; const ok = tokens >= 1;
      buckets.delete(key); buckets.set(key, { tokens: ok ? tokens - 1 : tokens, at: t }); // re-inserted: a Map iterates oldest first
      if (buckets.size > maxKeys) buckets.delete(buckets.keys().next().value!);
      return { ok, retryAfter: ok ? 0 : Math.max(1, Math.ceil((1 - tokens) / perMs / 1000)) };
    },
    acquire(key, max, leaseMs) {
      const t = now(); const mine = running.get(key) ?? new Set();
      for (const s of mine) if (s.until <= t) mine.delete(s);
      if (mine.size >= max || (!running.has(key) && running.size >= maxKeys)) return null;
      const slot = { until: t + leaseMs }; mine.add(slot); running.set(key, mine);
      return () => { mine.delete(slot); if (!mine.size && running.get(key) === mine) running.delete(key); };
    },
    get size() { return buckets.size; },
  };
}

/**
 * The client a Vercel function is talking to. Vercel's proxy sets these headers itself and drops what the client sent under the same names, so they
 * hold only there: anywhere else a client can write whatever it likes in them. IPv6 counts per /64, the block one customer usually gets.
 */
export function vercelClient(req: Request): string {
  for (const h of ["x-vercel-forwarded-for", "x-real-ip", "x-forwarded-for"]) {
    const ip = (req.headers.get(h) ?? "").split(",")[0]!.trim(); const kind = isIP(ip);
    if (kind === 4) return ip;
    if (kind === 6 && !ip.includes("%")) return v6Prefix(ip);
  }
  return "unknown"; // all such requests share one budget
}

function v6Prefix(ip: string): string {
  const [head, tail] = new URL(`http://[${ip}]/`).hostname.slice(1, -1).split("::") as [string, string?]; // the URL parser writes every address one way
  const a = head ? head.split(":") : []; const b = tail ? tail.split(":") : [];
  const g = tail === undefined ? a : [...a, ...Array<string>(8 - a.length - b.length).fill("0"), ...b];
  if (g.slice(0, 5).every((x) => x === "0") && g[5] === "ffff") return [g[6]!, g[7]!].flatMap((x) => { const n = parseInt(x, 16); return [n >> 8, n & 255]; }).join("."); // ::ffff:1.2.3.4 is that IPv4 client
  return `${g.slice(0, 4).join(":")}::/64`;
}
