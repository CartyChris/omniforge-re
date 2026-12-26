/**
 * Node networking with connect-time SSRF protection.
 *
 * Validating a hostname before fetching is not enough: DNS can answer
 * differently between the check and the connection (rebinding). This agent
 * resolves the name itself at connect time and refuses to connect to any
 * non-public address, so the address that is checked is the address that is used.
 */
import dns from "node:dns";
import { Agent, fetch as undiciFetch } from "undici";
import { BlockedUrlError, privateIpReason, validateUrlResolved } from "@omniforge/core";

export function createGuardedAgent(o: { allowPrivate?: boolean } = {}) {
  return new Agent({
    connect: {
      lookup(hostname: string, options: dns.LookupOptions, cb: (err: NodeJS.ErrnoException | null, address: any, family?: number) => void) {
        dns.lookup(hostname, { ...options, all: true }, (err, addrs) => {
          if (err) return cb(err, "", 0);
          const list = addrs as dns.LookupAddress[];
          if (!o.allowPrivate) {
            for (const a of list) {
              const reason = privateIpReason(a.address);
              if (reason) return cb(Object.assign(new Error(`Blocked: ${hostname} resolves to ${a.address} (${reason})`), { code: "EBLOCKED" }), "", 0);
            }
          }
          if ((options as { all?: boolean }).all) return cb(null, list);
          cb(null, list[0]!.address, list[0]!.family);
        });
      },
    },
    headersTimeout: 20_000,
    bodyTimeout: 30_000,
  });
}

export const nodeResolver = async (host: string): Promise<string[]> => (await dns.promises.lookup(host, { all: true })).map((a) => a.address);

export interface NodeNet {
  fetch: typeof fetch;
  dispatcher: unknown;
  resolver: (h: string) => Promise<string[]>;
  allowPrivate: boolean;
}

/**
 * Follow redirects by hand, checking every hop. The agent's lookup hook cannot do it alone: a socket to an IP literal never calls lookup,
 * so "302 → http://169.254.169.254/" would connect. The first URL is the caller's to validate (as every handler does).
 */
async function followChecked(f: typeof fetch, input: string, init: RequestInit): Promise<Response> {
  let url = String(input); let cur: RequestInit = { ...init, redirect: "manual" };
  for (let hop = 0; ; hop++) {
    const res = await f(url, cur); const loc = [301, 302, 303, 307, 308].includes(res.status) ? res.headers.get("location") : null;
    if (!loc) return res;
    await res.body?.cancel().catch(() => {});
    if (hop >= 5) throw new BlockedUrlError("Too many redirects (>5)", "invalid");
    const next = await validateUrlResolved(new URL(loc, url).toString(), { resolver: nodeResolver });
    const headers = new Headers(cur.headers);
    if (next.origin !== new URL(url).origin) for (const h of ["authorization", "cookie", "proxy-authorization", "x-api-key"]) headers.delete(h);
    const method = (cur.method ?? "GET").toUpperCase();
    if (method !== "HEAD" && (res.status === 303 || (method === "POST" && res.status < 303))) { headers.delete("content-type"); headers.delete("content-length"); cur = { ...cur, method: "GET", body: undefined }; }
    cur = { ...cur, headers }; url = next.toString();
  }
}

/** fetch + dispatcher + resolver wired together for core's investigate()/safeFetch(). */
export function nodeNet(o: { allowPrivate?: boolean } = {}): NodeNet {
  const dispatcher = createGuardedAgent(o);
  const direct = ((input: string, init?: RequestInit) => undiciFetch(input as never, { ...(init as object), dispatcher } as never)) as unknown as typeof fetch;
  return {
    fetch: o.allowPrivate ? direct : (((input: string, init: RequestInit = {}) => ((init.redirect ?? "follow") === "follow" ? followChecked(direct, input, init) : direct(input, init))) as typeof fetch),
    dispatcher,
    resolver: nodeResolver,
    allowPrivate: !!o.allowPrivate,
  };
}
