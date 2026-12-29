/** Local stand-in for the Vercel functions: serves /api/* with the same portable handlers. */
import http from "node:http";
import { createRateLimiter } from "./ratelimit.js";
import { nodeAdapter } from "./vercel/adapter.js";
import { hosted, type HostedOptions } from "./vercel/hosted.js";
import { binaryFetchHandler, analyzeHandler, forwardHandler, healthHandler, probeHandler, repoFilesHandler, repoInspectHandler, type Mode } from "./handlers.js";
import { boxedwineHandler, unkernelDebianHandler } from "./unkernel-distro.js";

const mode: Mode = process.env.OMNIFORGE_DEV_LOCAL === "1" ? "local" : "hosted";
const port = Number(process.env.PORT ?? 8787);
// On this computer there is no limit unless asked for (OMNIFORGE_DEV_RATE_LIMIT=1; every caller then shares one budget, because nothing here vouches for
// an address header). A page without an origin gets no answers in local mode: that mode reaches private addresses, and any website can make such a page.
const o: HostedOptions = { limiter: process.env.OMNIFORGE_DEV_RATE_LIMIT === "1" ? createRateLimiter() : null, client: () => "local", nullOrigin: mode === "hosted" };
const routes: Record<string, (r: Request) => Promise<Response>> = {
  "/api/analyze": hosted("analyze", (r) => analyzeHandler(r, { mode }), o),
  "/api/repo/inspect": hosted("repo", (r) => repoInspectHandler(r, { mode }), o),
  "/api/repo/files": hosted("repo", (r) => repoFilesHandler(r, { mode }), o),
  "/api/forward": hosted("forward", (r) => forwardHandler(r, { mode }), o),
  "/api/probe": hosted("probe", (r) => probeHandler(r, { mode }), o),
  "/api/health": (r) => healthHandler(r, { mode }),
  "/api/binary/fetch": hosted("binary", (r) => binaryFetchHandler(r, { mode }), o),
  "/api/unkernel/debian": hosted("image", (r) => unkernelDebianHandler(r, { sameOrigin: true }), o),
  "/api/launch/boxedwine": hosted("image", (r) => boxedwineHandler(r, { sameOrigin: true }), o),
};

http.createServer((nreq, nres) => {
  const url = new URL(nreq.url ?? "/", `http://${nreq.headers.host}`);
  const h = routes[url.pathname];
  if (!h) { nres.writeHead(404, { "content-type": "application/json" }); return void nres.end('{"error":"Not found"}'); }
  nodeAdapter(h)(nreq, nres);
}).listen(port, "127.0.0.1", () => console.log(`[omniforge dev api] ${mode} mode on http://127.0.0.1:${port}`));
