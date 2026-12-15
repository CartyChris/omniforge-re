/**
 * Which build is running, and whether a newer release exists.
 *
 * APP_VERSION is stamped at build time from apps/desktop/src-tauri/tauri.conf.json (the one version the desktop release workflow
 * publishes), so the web app, the PWA and the macOS app all report the same number for the same code. The macOS app does not update
 * itself, so it checks GitHub's latest release (at most once every 12 hours, cached) and shows a banner when a newer one exists:
 * an outdated app is the usual reason the desktop looks different from the web.
 */
declare global { const __APP_VERSION__: string }

export const APP_VERSION: string = typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "0.0.0";
export const RELEASES_URL = "https://github.com/CartyChris/omniforge-re/releases/latest";
const LATEST_API = "https://api.github.com/repos/CartyChris/omniforge-re/releases/latest";
const CACHE_KEY = "omniforge.latestRelease";
export const CHECK_EVERY_MS = 12 * 60 * 60 * 1000;

/** Compares dotted numeric versions ("1.10.0" > "1.9.2"); a leading "v" and any pre-release/build suffix are ignored. */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) => v.trim().replace(/^v/i, "").split(/[-+]/)[0]!.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const x = parts(a), y = parts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] ?? 0) - (y[i] ?? 0); if (d) return d < 0 ? -1 : 1; }
  return 0;
}

export interface LatestRelease { version: string; url: string; checkedAt: number; publishedAt?: string }
export interface UpdateStatus { current: string; latest: LatestRelease | null; newer: boolean; error?: string }

type Store = Pick<Storage, "getItem" | "setItem">;
const safeStore = (): Store | null => { try { return globalThis.localStorage ?? null; } catch { return null; } };

/**
 * Latest published release. Served from the cache while it is younger than CHECK_EVERY_MS unless `force`. Network or API failures
 * are reported in `error` (never thrown) and leave `newer` false, so an offline app never claims an update.
 */
export async function checkForUpdate(opts: { force?: boolean; fetcher?: typeof fetch; store?: Store | null; now?: number; current?: string } = {}): Promise<UpdateStatus> {
  const current = opts.current ?? APP_VERSION; const now = opts.now ?? Date.now(); const store = opts.store === undefined ? safeStore() : opts.store;
  const status = (latest: LatestRelease | null, error?: string): UpdateStatus => ({ current, latest, newer: !!latest && compareVersions(latest.version, current) > 0, ...(error ? { error } : {}) });
  let cached: LatestRelease | null = null;
  try { const raw = store?.getItem(CACHE_KEY); if (raw) { const c = JSON.parse(raw) as LatestRelease; if (typeof c?.version === "string" && typeof c.url === "string" && typeof c.checkedAt === "number") cached = c; } } catch { /* corrupt cache: refetch */ }
  if (cached && !opts.force && now - cached.checkedAt < CHECK_EVERY_MS) return status(cached);
  try {
    const r = await (opts.fetcher ?? fetch)(LATEST_API, { headers: { Accept: "application/vnd.github+json" } });
    if (!r.ok) throw new Error(`GitHub answered ${r.status}`);
    const j = (await r.json()) as { tag_name?: unknown; html_url?: unknown; published_at?: unknown };
    if (typeof j.tag_name !== "string" || !/^v?\d+(\.\d+)*/.test(j.tag_name)) throw new Error("GitHub's answer had no release version");
    // only ever link to this repository's releases page, whatever the answer says
    const url = typeof j.html_url === "string" && j.html_url.startsWith("https://github.com/CartyChris/omniforge-re/releases/") ? j.html_url : RELEASES_URL;
    const latest: LatestRelease = { version: j.tag_name.replace(/^v/i, ""), url, checkedAt: now, ...(typeof j.published_at === "string" ? { publishedAt: j.published_at } : {}) };
    try { store?.setItem(CACHE_KEY, JSON.stringify(latest)); } catch { /* storage full: still answer */ }
    return status(latest);
  } catch (e) { return status(cached, (e as Error).message || "Could not check for updates"); }
}
