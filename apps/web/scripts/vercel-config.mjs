/**
 * The Build Output API v3 `config.json` for the hosted app, as a pure function so it can be tested without a build.
 * Routes with `continue: true` only add headers; a later match overrides an earlier one for the same header name.
 *   - every response: CSP and the other security headers
 *   - /assets/*: content-hashed by Vite, so cached for a year and marked immutable
 *   - /runtimes/<name>/<version>/*: the version is in the path, so cached like /assets
 *   - index.html and theme-init.js: not hashed, so `no-cache` (revalidate on every load) to pick up new deploys at once
 *   - /portable.html: served as a download (attachment), revalidated on every request
 *   - /api/*: never cached
 */
export const SECURITY_HEADERS = Object.freeze({ "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "permissions-policy": "camera=(self), microphone=(self), geolocation=()", "strict-transport-security": "max-age=63072000; includeSubDomains" });
export const IMMUTABLE = "public, max-age=31536000, immutable";
export const NO_CACHE = "no-cache";

/** @param {string} csp @param {string} [previewCsp] the policy for the sandboxed preview runner page (/preview-frame.html) only */
export function vercelRoutes(csp, previewCsp, launchCsp) {
  if (typeof csp !== "string" || !csp.trim()) throw new Error("vercelRoutes needs a non-empty CSP");
  return [
    { src: "/(.*)", headers: { "content-security-policy": csp, ...SECURITY_HEADERS }, continue: true },
    { src: "/assets/(.*)", headers: { "cache-control": IMMUTABLE }, continue: true },
    // self-hosted engines live under their version number (up to 14 MB each), so a new version is a new address
    { src: "/runtimes/[^/]+/\\d+\\.\\d+\\.\\d+/(.*)", headers: { "cache-control": IMMUTABLE }, continue: true },
    { src: "/(index\\.html)?", headers: { "cache-control": NO_CACHE }, continue: true },
    { src: "/theme-init\\.js", headers: { "cache-control": NO_CACHE }, continue: true },
    ...(previewCsp ? [{ src: "/preview-frame\\.html", headers: { "content-security-policy": previewCsp, "cache-control": NO_CACHE }, continue: true }] : []),
    // the portable single-file version runs from disk or the user's own server, not under this site's CSP: always a download
    ...(launchCsp ? [{ src: "/launch-frame\\.html", headers: { "content-security-policy": launchCsp, "cache-control": NO_CACHE }, continue: true }] : []),
    { src: "/portable\\.html", headers: { "content-disposition": 'attachment; filename="omniforge-portable.html"', "cache-control": NO_CACHE }, continue: true },
    { src: "/api/(.*)", headers: { "cache-control": "no-store" }, continue: true },
    { handle: "filesystem" },
    { src: "/api/(.*)", status: 404 },
  ];
}

/** @param {string} csp @param {string} [previewCsp] */
export function vercelConfig(csp, previewCsp, launchCsp) { return { version: 3, routes: vercelRoutes(csp, previewCsp, launchCsp) }; }
