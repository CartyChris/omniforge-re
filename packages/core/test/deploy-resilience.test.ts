import { describe, expect, it } from "vitest";
import * as gh from "../src/integrations/github";
import * as vc from "../src/integrations/vercel";
import { pollUntil } from "../src/integrations/static-site";
import { ProviderError } from "../src/ai/types";

const reply = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers });
const queue = (rs: (Response | Error)[]) => { let n = 0; const f = (async () => { const r = rs[Math.min(n++, rs.length - 1)]!; if (r instanceof Error) throw r; return r.clone(); }) as unknown as typeof fetch; return { f, calls: () => n }; };
const sleep = async () => undefined;

describe("GitHub rate limits", () => {
  it("a used-up limit says when to retry and does not blame the token", async () => {
    const reset = String(Math.floor(Date.now() / 1000) + 600);
    const { f } = queue([reply(403, { message: "API rate limit exceeded for user" }, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": reset })]);
    const e = (await gh.whoami({ token: "tok-secret", fetch: f }).catch((x) => x)) as Error;
    expect(e.message).toMatch(/rate limit is used up; the token is fine\. Try again in about 10 min/);
    expect(e.message).not.toMatch(/lacks permission|tok-secret/);
  });
  it("a plain 403 is still a permission problem", async () => {
    const { f } = queue([reply(403, { message: "Resource not accessible" }, { "x-ratelimit-remaining": "4999" })]);
    await expect(gh.whoami({ token: "t", fetch: f })).rejects.toThrow(/lacks permission/);
  });
});

describe("waiting for a deployment", () => {
  it("Vercel: a network blip and a 502 while polling do not fail a deployment that is still building", async () => {
    const { f, calls } = queue([reply(200, { readyState: "BUILDING", url: "a.vercel.app" }), new TypeError("Failed to fetch"), reply(502, {}), reply(200, { readyState: "READY", url: "a.vercel.app" })]);
    expect(await vc.waitForDeployment({ token: "t", fetch: f, sleep }, "d1")).toMatchObject({ readyState: "READY", url: "https://a.vercel.app" });
    expect(calls()).toBe(4);
  });
  it("gives up after five failed checks in a row, and at once on a refused token", async () => {
    let n = 0;
    await expect(pollUntil({ sleep }, "netlify", async () => { n++; throw new ProviderError("down", 503, "netlify"); })).rejects.toThrow("down");
    expect(n).toBe(5);
    n = 0;
    await expect(pollUntil({ sleep }, "netlify", async () => { n++; throw new ProviderError("no", 401, "netlify"); })).rejects.toThrow("no");
    expect(n).toBe(1);
  });
});
