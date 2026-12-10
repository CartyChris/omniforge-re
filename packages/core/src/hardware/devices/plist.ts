/**
 * Minimal XML property-list reader (Apple plist 1.0) for `ioreg -a` and `system_profiler -xml` output.
 * Pure and isomorphic. Integers beyond 2^53 come back as bigint; <data> as bytes; <date> as its ISO text.
 */

export type PlistValue = string | number | bigint | boolean | Uint8Array | PlistValue[] | { [k: string]: PlistValue } | null;

export class PlistError extends Error { constructor(message: string) { super(message); this.name = "PlistError"; } }

const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decodeEntities = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e: string) => {
  if (e[0] === "#") { const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(n) && n <= 0x10ffff ? String.fromCodePoint(n) : ""; }
  return ENT[e.toLowerCase()] ?? "";
});

function b64(s: string): Uint8Array {
  const clean = s.replace(/[^A-Za-z0-9+/=]/g, "");
  if (typeof atob === "function") { const bin = atob(clean); const out = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i); return out; }
  throw new PlistError("base64 decoding is unavailable");
}

interface Tok { kind: "open" | "close" | "empty"; name: string; pos: number; end: number }

/** Parse a plist XML document. Throws PlistError on malformed input; never loops forever (single forward pass, depth-capped). */
export function parsePlist(xml: string, o: { maxDepth?: number } = {}): PlistValue {
  const maxDepth = o.maxDepth ?? 256;
  let i = 0;
  const n = xml.length;
  const next = (): Tok | null => {
    for (;;) {
      const lt = xml.indexOf("<", i);
      if (lt < 0) return null;
      if (xml.startsWith("<?", lt)) { const e = xml.indexOf("?>", lt); if (e < 0) throw new PlistError("unterminated processing instruction"); i = e + 2; continue; }
      if (xml.startsWith("<!--", lt)) { const e = xml.indexOf("-->", lt); if (e < 0) throw new PlistError("unterminated comment"); i = e + 3; continue; }
      if (xml.startsWith("<!", lt)) { const e = xml.indexOf(">", lt); if (e < 0) throw new PlistError("unterminated declaration"); i = e + 1; continue; }
      const gt = xml.indexOf(">", lt);
      if (gt < 0) throw new PlistError("unterminated tag");
      const raw = xml.slice(lt + 1, gt).trim();
      i = gt + 1;
      if (raw.startsWith("/")) return { kind: "close", name: raw.slice(1).trim(), pos: lt, end: gt + 1 };
      const empty = raw.endsWith("/");
      const name = (empty ? raw.slice(0, -1) : raw).trim().split(/\s+/)[0]!;
      return { kind: empty ? "empty" : "open", name, pos: lt, end: gt + 1 };
    }
  };
  const textUntilClose = (name: string): string => {
    const close = xml.indexOf(`</${name}>`, i);
    if (close < 0) throw new PlistError(`missing </${name}>`);
    const raw = xml.slice(i, close);
    i = close + name.length + 3;
    return raw;
  };
  const value = (t: Tok, depth: number): PlistValue => {
    if (depth > maxDepth) throw new PlistError("plist nested too deeply");
    if (t.kind === "close") throw new PlistError(`unexpected </${t.name}>`);
    switch (t.name) {
      case "true": if (t.kind === "open") textUntilClose("true"); return true;
      case "false": if (t.kind === "open") textUntilClose("false"); return false;
      case "string": return t.kind === "empty" ? "" : decodeEntities(textUntilClose("string").replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/, "$1"));
      case "date": return t.kind === "empty" ? "" : textUntilClose("date").trim();
      case "data": return t.kind === "empty" ? new Uint8Array(0) : b64(textUntilClose("data"));
      case "integer": {
        const s = t.kind === "empty" ? "0" : textUntilClose("integer").trim();
        if (!/^[-+]?(\d+|0x[0-9a-f]+)$/i.test(s)) throw new PlistError(`bad integer “${s.slice(0, 20)}”`);
        const neg = s.startsWith("-"); const body = s.replace(/^[-+]/, "");
        const big = BigInt(body.toLowerCase().startsWith("0x") ? body : body);
        const v = neg ? -big : big;
        return v >= BigInt(Number.MIN_SAFE_INTEGER) && v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : v;
      }
      case "real": { const s = t.kind === "empty" ? "0" : textUntilClose("real").trim(); const v = Number(s); if (!Number.isFinite(v) && !/^[-+]?(inf|nan)/i.test(s)) throw new PlistError(`bad real “${s.slice(0, 20)}”`); return v; }
      case "array": {
        const out: PlistValue[] = [];
        if (t.kind === "empty") return out;
        for (;;) { const c = next(); if (!c) throw new PlistError("unterminated <array>"); if (c.kind === "close") { if (c.name !== "array") throw new PlistError(`expected </array>, got </${c.name}>`); return out; } out.push(value(c, depth + 1)); }
      }
      case "dict": {
        const out: { [k: string]: PlistValue } = {};
        if (t.kind === "empty") return out;
        for (;;) {
          const k = next(); if (!k) throw new PlistError("unterminated <dict>");
          if (k.kind === "close") { if (k.name !== "dict") throw new PlistError(`expected </dict>, got </${k.name}>`); return out; }
          if (k.name !== "key") throw new PlistError(`expected <key> in <dict>, got <${k.name}>`);
          const key = k.kind === "empty" ? "" : decodeEntities(textUntilClose("key"));
          const v = next(); if (!v) throw new PlistError(`missing value for key “${key}”`);
          out[key] = value(v, depth + 1);
        }
      }
      default: throw new PlistError(`unknown plist element <${t.name}>`);
    }
  };
  for (;;) {
    const t = next();
    if (!t) throw new PlistError("no plist value found");
    if (t.name === "plist") {
      if (t.kind === "empty") return null;
      const v = next(); if (!v) throw new PlistError("empty <plist>");
      if (v.kind === "close") return null;
      const out = value(v, 1);
      return out;
    }
    if (i >= n) throw new PlistError("no plist value found");
    return value(t, 0);
  }
}
