export type Chunk = { stream: "stdout" | "stderr" | "info"; text: string };

/** Everything a runner shows. A runaway print loop would otherwise grow the page without end and freeze it before Stop can be pressed. */
export const MAX_OUTPUT = 500_000;
const MAX_CHUNK = 8_000;

/** Joins small prints of the same stream, so 100,000 one-line prints are a few elements on the page and not 100,000. */
export function appendChunks(shown: Chunk[], next: Chunk[]): Chunk[] {
  const out = [...shown];
  for (const c of next) {
    const last = out[out.length - 1];
    if (last && last.stream === c.stream && c.stream !== "info" && last.text.length + c.text.length <= MAX_CHUNK) out[out.length - 1] = { ...last, text: last.text + c.text };
    else out.push(c);
  }
  return out;
}

/** Collects a program's output between repaints and drops what is over the limit, saying so once. */
export function outputBuffer(limit = MAX_OUTPUT) {
  let pending: Chunk[] = []; let left = limit; let cut = false;
  return {
    push(c: Chunk) {
      if (cut) return;
      if (c.text.length <= left) { left -= c.text.length; pending.push(c); return; }
      cut = true;
      pending.push({ ...c, text: c.text.slice(0, left) }, { stream: "info", text: `\nThe program printed more than ${limit.toLocaleString("en-US")} characters. The rest is not shown.\n` });
    },
    take(): Chunk[] { const t = pending; pending = []; return t; },
  };
}
