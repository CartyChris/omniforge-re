/** Incremental SSE and NDJSON parsers over a fetch Response body. */

/** Body → lines (LF, CRLF or CR). A CRLF split between two network chunks is one line end, and the last line needs no newline. */
async function* lines(res: Response, signal?: AbortSignal): AsyncGenerator<string> {
  if (!res.body) return;
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  let afterCR = false; // the text so far ended with CR: an LF that comes next belongs to that line end
  try {
    while (true) {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      const { value, done } = await reader.read();
      let text = done ? dec.decode() : dec.decode(value, { stream: true });
      if (text) {
        if (afterCR && text.startsWith("\n")) text = text.slice(1);
        buf += text;
        afterCR = buf.endsWith("\r");
        const parts = buf.split(/\r\n|\n|\r/);
        buf = parts.pop()!;
        yield* parts;
      }
      if (done) break;
    }
    if (buf) yield buf;
  } finally {
    reader.cancel().catch(() => {});
  }
}

export async function* sseLines(res: Response, signal?: AbortSignal): AsyncGenerator<{ event?: string; data: string }> {
  let event: string | undefined;
  let data: string[] = [];
  for await (const line of lines(res, signal)) {
    if (line === "") {
      if (data.length) yield { event, data: data.join("\n") };
      event = undefined;
      data = [];
    } else if (line.startsWith(":")) continue;
    else if (line.startsWith("event:")) event = line.slice(6).trim();
    else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
  }
  if (data.length) yield { event, data: data.join("\n") };
}

export async function* ndjson(res: Response, signal?: AbortSignal): AsyncGenerator<any> {
  for await (const line of lines(res, signal)) if (line.trim()) yield JSON.parse(line);
}
