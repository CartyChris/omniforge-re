import { describe, expect, it } from "vitest";
import { CSP, LAUNCH_CSP, PREVIEW_CSP } from "../../../apps/web/scripts/csp.mjs";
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
  const security = { "content-security-policy": CSP, "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "permissions-policy": "camera=(self), microphone=(self), geolocation=()", "strict-transport-security": "max-age=63072000; includeSubDomains" };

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

  it("caches versioned engines for a year, and only when the version is in the path", () => {
    for (const path of ["/runtimes/esbuild/0.28.2/esbuild.wasm", "/runtimes/pyodide/314.0.8/python_stdlib.zip"]) expect(headersFor(config.routes, path)["cache-control"], path).toBe("public, max-age=31536000, immutable");
    for (const path of ["/runtimes/esbuild/esbuild.wasm", "/runtimes/esbuild/latest/esbuild.wasm", "/linux/linux.iso", "/unkernel/alpine.erofs"]) expect(headersFor(config.routes, path)["cache-control"] ?? "", path).not.toMatch(/immutable/);
  });

  it("does not give long-lived caching to anything outside /assets/", () => {
    for (const path of ["/favicon.svg", "/theme-init.js.map", "/xindex.html", "/index.html.bak", "/api/assets/x", "/assetsx/a.js"]) expect(headersFor(config.routes, path)["cache-control"] ?? "", path).not.toMatch(/immutable|max-age=31536000/);
    expect(headersFor(config.routes, "/favicon.svg")).toEqual(security);
  });

  it("refuses to build a config without a CSP", () => {
    expect(() => vercelConfig("")).toThrow(/CSP/);
  });

  it("gives only the sandboxed preview runner its own policy; the app keeps its strict CSP", () => {
    const withPreview = vercelConfig(CSP, PREVIEW_CSP);
    expect(headersFor(withPreview.routes, "/preview-frame.html")["content-security-policy"]).toBe(PREVIEW_CSP);
    expect(PREVIEW_CSP).toMatch(/^sandbox allow-scripts /); expect(PREVIEW_CSP).not.toContain("allow-same-origin"); expect(PREVIEW_CSP).toContain("frame-ancestors 'self'");
    for (const path of ["/", "/index.html", "/preview-frame.htmlx", "/assets/a.js"]) expect(headersFor(withPreview.routes, path)["content-security-policy"], path).toBe(CSP);
    expect(CSP).not.toContain("unsafe-inline' 'unsafe-eval"); expect(CSP).toMatch(/script-src 'self' 'wasm-unsafe-eval';/);
  });

  it("sends /portable.html (the standalone single-file version) as a download, never as a page on this origin", () => {
    expect(headersFor(config.routes, "/portable.html")).toEqual({ ...security, "cache-control": "no-cache", "content-disposition": 'attachment; filename="omniforge-portable.html"' });
    for (const path of ["/", "/portable.htmlx", "/assets/portable.html"]) expect(headersFor(config.routes, path)["content-disposition"], path).toBeUndefined();
  });
});

it("launch-frame.html alone gets the launch policy: sandboxed, no network, revalidated", () => {
  const routes = vercelConfig(CSP, PREVIEW_CSP, LAUNCH_CSP).routes; const h = headersFor(routes, "/launch-frame.html");
  expect(h["content-security-policy"]).toBe(LAUNCH_CSP); expect(h["cache-control"]).toBe("no-cache"); expect(LAUNCH_CSP).toMatch(/^sandbox allow-scripts/); expect(LAUNCH_CSP).not.toContain("allow-same-origin");
  for (const p of ["/", "/launch-frame.htm", "/x/launch-frame.html", "/preview-frame.html"]) expect(headersFor(routes, p)["content-security-policy"]).not.toBe(LAUNCH_CSP);
});

describe("what the one-file edition needs from this site", () => {
  const routes = vercelConfig(CSP, PREVIEW_CSP, LAUNCH_CSP).routes;
  it("sends /omniforge-full.html as a download, never as a page on this origin", () => {
    expect(headersFor(routes, "/omniforge-full.html")).toMatchObject({ "content-security-policy": CSP, "cache-control": "no-cache", "content-disposition": 'attachment; filename="omniforge-full.html"' });
    for (const p of ["/omniforge-full.htmlx", "/omniforge-fullxhtml", "/assets/omniforge-full.html"]) expect(headersFor(routes, p)["content-disposition"], p).toBeUndefined();
  });
  it("lets any page read the engine files, and only those", () => {
    for (const p of ["/runtimes/pyodide/314.0.8/pyodide.asm.wasm", "/tree-sitter/tree-sitter-go.wasm", "/linux/bzImage", "/unkernel/alpine.erofs", "/assets/unkernel-3f9a2b1c.wasm"]) { const h = headersFor(routes, p); expect(h["access-control-allow-origin"], p).toBe("*"); expect(h["access-control-allow-credentials"], p).toBeUndefined(); expect(h["content-security-policy"], p).toBe(CSP); }
    for (const p of ["/", "/index.html", "/assets/index-3f9a2b1c.js", "/assets/x.wasm.js", "/portable.html", "/preview-frame.html", "/launch-frame.html", "/api/analyze", "/api/forward", "/api/linux/x", "/linuxx/a", "/x/linux/bzImage"]) expect(headersFor(routes, p)["access-control-allow-origin"], p).toBeUndefined();
    expect(headersFor(routes, "/runtimes/pyodide/314.0.8/pyodide.mjs")["cache-control"]).toMatch(/immutable/); // the version caching still applies
  });
});
