/** Regex tester runtime: one reusable worker, replaced when a run is cancelled or takes too long. */
import type { RegexMatch, Result } from "@omniforge/core";

export interface RegexRequest { pattern: string; flags: string; text: string; replacement: string }
export interface RegexOutcome { matches: Result<RegexMatch[]>; replaced: Result<string> }
type Host = Pick<Worker, "postMessage" | "terminate" | "onmessage" | "onerror">;

export function createRegexRunner(make: () => Host, limitMs = 2000) {
  let idle: Host | null = null;
  /** Calls `done` once, unless the returned function cancels the run first. */
  return (req: RegexRequest, done: (r: RegexOutcome) => void): (() => void) => {
    const w = idle ?? make(); idle = null; let timer: ReturnType<typeof setTimeout> | undefined; let open = true;
    const close = (reuse: boolean) => { open = false; clearTimeout(timer); w.onmessage = w.onerror = null; if (reuse && !idle) idle = w; else w.terminate(); };
    const fail = (error: string) => { close(false); done({ matches: { ok: false, error }, replaced: { ok: false, error } }); };
    w.onmessage = (e: MessageEvent<{ started: true } | RegexOutcome>) => {
      if ("started" in e.data) { timer = setTimeout(() => fail(`Stopped after ${limitMs / 1000} seconds: this pattern backtracks too much on this text. Look for nested repeats such as (a+)+.`), limitMs); return; }
      close(true); done(e.data);
    };
    w.onerror = (e) => fail(e.message || "The regex worker could not start");
    w.postMessage(req);
    return () => { if (open) close(false); };
  };
}
export const runRegex = createRegexRunner(() => new Worker(new URL("./regex.worker.ts", import.meta.url), { type: "module", name: "regex" }));
