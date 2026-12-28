/**
 * GET/HEAD /api/unkernel/debian (hosted and local dev) and /bridge/unkernel/debian (desktop engine): the Debian image of
 * the pinned unkernel release, served from this app's own origin with HTTP range requests.
 *
 * The browser cannot read the release file itself: github.com answers with a redirect to release-assets.githubusercontent.com
 * and neither sends CORS headers. This proxy follows the redirect on the server, for ONE fixed file (no URL comes from the
 * request, so it cannot be pointed anywhere else), and passes a single byte range through: 206, Content-Range, the
 * upstream ETag (the SDK checks every range against the image it first saw). A request without a range, a multi-range or
 * a range larger than MAX_RANGE is refused, so a response stays within a serverless function's payload limit (the page
 * reads the image with prefetch off: ranges of at most 4 MiB).
 */
import { BOXEDWINE } from "../../core/src/launch/engines.generated.js";
import { DISTROS, RELEASE_BASE } from "../../../apps/web/scripts/unkernel-distros.mjs";

export const DEBIAN_UPSTREAM = `${RELEASE_BASE}/${DISTROS.debian.file}`;
export const DEBIAN_SIZE = DISTROS.debian.size;
/** Largest range served: the SDK's largest request after its prefetch is 4 MiB; a little room for alignment. */
export const MAX_RANGE = 4 * 1024 * 1024 + 256 * 1024;
/** Hosts the release redirect may lead to (GitHub's release asset storage). */
const REDIRECT_HOSTS = new Set(["release-assets.githubusercontent.com", "objects.githubusercontent.com", "github-releases.githubusercontent.com"]);

const fail = (status: number, error: string, extra: Record<string, string> = {}) => new Response(JSON.stringify({ error }), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...extra } });

/** "bytes=A-B" or "bytes=A-" → [start, endInclusive] clamped to the image, or null. Suffix and multiple ranges are not accepted. */
export function parseRange(h: string | null, size = DEBIAN_SIZE): [number, number] | null {
  const m = /^bytes=(\d{1,12})-(\d{0,12})$/.exec((h ?? "").trim());
  if (!m) return null;
  const start = Number(m[1]); const end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  return start < size && end >= start ? [start, end] : null;
}

export interface DistroProxyOptions { fetch?: typeof fetch; upstream?: string; size?: number; /** The file's SHA-256: the ?v= a page may ask for. */ sha256?: string; /** Hosted route: refuse browsers on other sites (the desktop page is on another origin than its engine, so not there). */ sameOrigin?: boolean; timeoutMs?: number }

/** True when a browser says the request comes from another site's page. Requests without these headers (old browsers, tools) pass. */
function crossSite(req: Request): boolean {
  const site = req.headers.get("sec-fetch-site");
  if (site) return site !== "same-origin" && site !== "none";
  const origin = req.headers.get("origin");
  if (!origin) return false;
  try { return new URL(origin).host !== (req.headers.get("host") ?? new URL(req.url).host); } catch { return true; } // "null" and garbage
}

export async function unkernelDebianHandler(req: Request, o: DistroProxyOptions = {}): Promise<Response> {
  const f = o.fetch ?? fetch; const upstream = o.upstream ?? DEBIAN_UPSTREAM; const size = o.size ?? DEBIAN_SIZE;
  const exposed = { "access-control-expose-headers": "content-range, content-length, etag, last-modified, accept-ranges" };
  if (req.method !== "GET" && req.method !== "HEAD") return fail(405, "Use GET with a Range header", { allow: "GET, HEAD" });
  if (o.sameOrigin && crossSite(req)) return fail(403, "This download only serves this app's own pages");
  // ?v=<image sha256> names one exact image, so the browser may keep its ranges for good (private: a shared cache that ignores Range would hand one
  // range to another request); without it the URL outlives a version change
  const v = new URL(req.url).searchParams.get("v");
  if (v !== null && v !== (o.sha256 ?? DISTROS.debian.sha256)) return fail(404, "That version of the image is not served here");
  const cache: Record<string, string> = v ? { "cache-control": "private, max-age=31536000, immutable", vary: "Range" } : { "cache-control": "no-store" };
  if (req.method === "HEAD") return new Response(null, { status: 200, headers: { "accept-ranges": "bytes", "content-length": String(size), "content-type": "application/octet-stream", ...cache, ...exposed } });
  const range = parseRange(req.headers.get("range"), size);
  if (!range) return fail(416, "Send one byte range (Range: bytes=START-END); the whole file is not served in one response", { "content-range": `bytes */${size}`, ...exposed });
  if (range[1] - range[0] + 1 > MAX_RANGE) return fail(416, `A range may be at most ${MAX_RANGE} bytes`, { "content-range": `bytes */${size}`, ...exposed });
  const rangeHeader = `bytes=${range[0]}-${range[1]}`;
  // github.com → a signed, short-lived URL on its asset storage; followed here, by hand, so the next hop is checked
  let res: Response;
  const signal = AbortSignal.any([req.signal, AbortSignal.timeout(o.timeoutMs ?? 60_000)]); // a stalled upstream must not hold the function or socket
  try {
    let url = upstream;
    for (let hop = 0; ; hop++) {
      res = await f(url, { headers: { range: rangeHeader, "user-agent": "omniforge-re-download-proxy" }, redirect: "manual", signal });
      if (res.status < 300 || res.status >= 400) break;
      const loc = res.headers.get("location"); await res.body?.cancel().catch(() => {});
      if (!loc || hop >= 3) return fail(502, "The release download redirected too often");
      const next = new URL(loc, url);
      if (next.protocol !== "https:" || !REDIRECT_HOSTS.has(next.hostname)) return fail(502, `The release download redirected to an unexpected host (${next.hostname})`);
      url = next.toString();
    }
  } catch (e) { return fail(502, `Could not reach the release download: ${(e as Error).message}`); }
  if (res.status !== 206) { await res.body?.cancel().catch(() => {}); return fail(502, `The release download answered HTTP ${res.status} instead of a byte range`); }
  const cr = res.headers.get("content-range") ?? "";
  const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(cr);
  if (!m || Number(m[1]) !== range[0] || Number(m[2]) !== range[1] || Number(m[3]) !== size) { await res.body?.cancel().catch(() => {}); return fail(502, `The release file is not the pinned image (Content-Range "${cr}", expected size ${size})`); }
  const h = new Headers({ "content-type": "application/octet-stream", "content-range": cr, "content-length": String(range[1] - range[0] + 1), "accept-ranges": "bytes", ...cache, ...exposed }); // never shared caching: a CDN that ignores Range would hand one range to another request
  for (const k of ["etag", "last-modified"]) { const v = res.headers.get(k); if (v) h.set(k, v); }
  return new Response(res.body, { status: 206, headers: h });
}

/** GET/HEAD /api/launch/boxedwine and /bridge/launch/boxedwine: the pinned Boxedwine (Wine) archive, the same way. The page checks each file's SHA-256. */
export const boxedwineHandler = (req: Request, o: DistroProxyOptions = {}): Promise<Response> => unkernelDebianHandler(req, { upstream: BOXEDWINE.url, size: BOXEDWINE.size, sha256: BOXEDWINE.sha256, ...o });
