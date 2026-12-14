/**
 * Long one-shot answers. When a model stops because it reached its output limit (finish reason "length"), ask it to carry
 * on from where it stopped and join the parts into one answer. Models often repeat the last few lines, or open a new code
 * fence, when they continue, so the join removes the repeated text and the extra fence.
 */
import type { ChatEvent, ChatRequest, Provider } from "./types.js";

export const CONTINUE_PROMPT =
  "Your previous reply was cut off at the output limit. Continue exactly where it stopped: no preamble, no recap, do not repeat text you already wrote, and if you stopped inside a code block keep writing that code without opening a new fence.";

/** True when the text ends inside an open ``` (or ~~~) fence. */
export function insideFence(text: string): boolean {
  let open: string | null = null;
  for (const line of text.split("\n")) {
    const m = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (!m) continue;
    const f = m[1]!;
    if (open === null) open = f;
    else if (f[0] === open[0] && f.length >= open.length && line.trim() === f) open = null;
  }
  return open !== null;
}

/** The part of `next` to append to `prev`: without a reopened code fence, and without text it repeats from the end of `prev`. */
export function continuationTail(prev: string, next: string): string {
  let s = next;
  if (insideFence(prev)) {
    // "```html\n…": the model reopened the block it was in; keep writing into the open one instead
    const reopened = /^\s*(`{3,}|~{3,})[^\n`]*\n/.exec(s);
    if (reopened) s = s.slice(reopened[0].length);
  }
  // drop a repeated tail of prev (the longest overlap of at least 10 characters)
  const max = Math.min(prev.length, s.length, 2_000);
  for (let k = max; k >= 10; k--) if (prev.endsWith(s.slice(0, k))) return s.slice(k);
  // a continuation that restarts mid-line often begins with the cut line's start: also try ignoring leading whitespace
  const t = s.replace(/^\s+/, "");
  if (t !== s) for (let k = Math.min(prev.length, t.length, 2_000); k >= 10; k--) if (prev.endsWith(t.slice(0, k))) return t.slice(k);
  return s;
}

/** prev + the useful part of next. */
export function stitchContinuation(prev: string, next: string): string {
  return prev + continuationTail(prev, next);
}

export interface ContinueOptions {
  /** how many times to ask for more after a cut-off (default 6) */
  maxContinuations?: number;
  /** called before each continuation request (1, 2, …) */
  onContinue?: (n: number) => void;
}

/**
 * Stream `req` from `provider`; while the reply stops at the output limit, ask for the rest and stream that too.
 * Text events carry only new text (already joined), so callers can keep appending as before. Usage and thinking
 * events pass through; one final "done" event carries the last finish reason.
 */
export async function* chatWithContinuation(provider: Provider, req: ChatRequest, o: ContinueOptions = {}): AsyncGenerator<ChatEvent> {
  const max = o.maxContinuations ?? 6;
  let full = "";
  for (let n = 0; ; n++) {
    const r: ChatRequest = n === 0 ? req : { ...req, messages: [...req.messages, { role: "assistant", content: full }, { role: "user", content: CONTINUE_PROMPT }] };
    let finish: Extract<ChatEvent, { type: "done" }>["finish"] = "other";
    // the start of a continuation is held back until it is long enough to tell whether it repeats the previous text
    let head = "";
    let joined = n === 0;
    for await (const e of provider.chat(r)) {
      if (e.type === "text") {
        if (joined) { full += e.text; yield e; continue; }
        head += e.text;
        if (head.length >= 2_100) {
          const add = continuationTail(full, head);
          full += add;
          joined = true;
          if (add) yield { type: "text", text: add };
        }
      } else if (e.type === "done") finish = e.finish;
      else yield e;
    }
    if (!joined && head) {
      const add = continuationTail(full, head);
      full += add;
      if (add) yield { type: "text", text: add };
    }
    if (finish !== "length" || n >= max || r.signal?.aborted) {
      yield { type: "done", finish };
      return;
    }
    o.onContinue?.(n + 1);
  }
}
