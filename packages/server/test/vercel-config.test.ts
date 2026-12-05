import { describe, expect, it } from "vitest";
import { CSP } from "../../../apps/web/scripts/csp.mjs";
import { vercelConfig, type VercelRoute } from "../../../apps/web/scripts/vercel-config.mjs";

/** Effective headers for a path under Build Output API v3 semantics: anchored `src`, `continue` routes merge headers (later wins), stop at `handle`. */
function headersFor(routes: VercelRoute[], path: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const r of routes) {
    if ("handle" in r) break;
    if (!new RegExp(`^${r.src}$`).test(path)) continue;
    Object.assign(out, r.headers ?? {});
    if (!r.continue) break;
  }
  return out;
}

describe("Vercel config.json (Build Output API v3)", () => {
  const config = vercelConfig(CSP);
  const security = { "content-security-policy": CSP, "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "permissions-policy": "camera=(), microphone=(), geolocation=()", "strict-transport-security": "max-age=63072000; includeSubDomains" };

  it("is version 3 with only header-adding routes before the filesystem handler, and the API 404 after it", () => {
    expect(config.version).toBe(3);
    const fsAt = config.routes.findIndex((r) => "handle" in r && r.handle === "filesystem");
    expect(fsAt).toBeGreaterThan(0);
    for (const r of config.routes.slice(0, fsAt)) expect(r, JSON.stringify(r)).toMatchObject({ continue: true });
    expect(config.routes.slice(fsAt + 1)).toEqual([{ src: "/api/(.*)", status: 404 }]);
    expect(JSON.parse(JSON.stringify(config))).toEqual(config); // serialisable as-is
  });

  it("caches hashed assets for a year (immutable) and revalidates index.html and theme-init.js, keeping every security header and the CSP", () => {
    const cases: [string, string][] = [
      ["/assets/index-3f9a2b1c.js", "public, max-age=31536000, immutable"],
      ["/assets/fonts/inter-abc123.woff2", "public, max-age=31536000, immutable"],
      ["/", "no-cache"],
      ["/index.html", "no-cache"],
      ["/theme-init.js", "no-cache"],
      ["/api/health", "no-store"],
      ["/api/analyze", "no-store"],
    ];
    for (const [path, cache] of cases) expect(headersFor(config.routes, path), path).toEqual({ ...security, "cache-control": cache });
  });

  it("does not give long-lived caching to anything outside /assets/", () => {
    for (const path of ["/favicon.svg", "/theme-init.js.map", "/xindex.html", "/index.html.bak", "/api/assets/x", "/assetsx/a.js"]) expect(headersFor(config.routes, path)["cache-control"] ?? "", path).not.toMatch(/immutable|max-age=31536000/);
    expect(headersFor(config.routes, "/favicon.svg")).toEqual(security);
  });

  it("refuses to build a config without a CSP", () => {
    expect(() => vercelConfig("")).toThrow(/CSP/);
  });
});
