/** Encoding a page declares: byte-order mark, then the Content-Type header, then <meta charset> near the top; UTF-8 when it says nothing or names an unknown encoding. */
export function decodePage(body: Uint8Array, contentType = ""): string {
  const bom = body[0] === 0xef && body[1] === 0xbb && body[2] === 0xbf ? "utf-8" : body[0] === 0xff && body[1] === 0xfe ? "utf-16le" : body[0] === 0xfe && body[1] === 0xff ? "utf-16be" : undefined;
  const label = bom ?? /charset\s*=\s*["']?([\w:-]+)/i.exec(contentType)?.[1] ?? metaCharset(body) ?? "utf-8";
  try { return new TextDecoder(label).decode(body); } catch { return new TextDecoder().decode(body); }
}

function metaCharset(body: Uint8Array): string | undefined {
  const head = new TextDecoder("latin1").decode(body.subarray(0, 2048));
  const label = /<meta\s[^>]*?charset\s*=\s*["']?([\w:-]+)/i.exec(head)?.[1];
  // readable as ASCII, so it cannot really be UTF-16 (the HTML standard says the same)
  return label && /^utf-?16/i.test(label) ? "utf-8" : label;
}
