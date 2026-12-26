import { describe, expect, it } from "vitest";
import * as T from "../src/devtools/tools";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { binaryHashesAsync, entropy, extractStrings } from "../src/binary/analysis";
import { parseElf } from "../src/binary/elf";
import { parseMachO } from "../src/binary/macho";
import { parsePe } from "../src/binary/pe";

const val = <V>(r: T.Result<V>): V => { if (!r.ok) throw new Error(r.error); return r.value; };
const b64 = (v: unknown) => T.base64Encode(typeof v === "string" ? v : JSON.stringify(v), true);

describe("dev tools: edge cases", () => {
  it("keeps every digit of JSON numbers, and repeated keys", () => {
    expect(val(T.formatJson('{"id":12345678901234567890,"v":1.0,"big":1e400}', "min"))).toBe('{"id":12345678901234567890,"v":1.0,"big":1e400}');
    expect(val(T.formatJson('{"b":{},"a":[ ],"a":"x\\"]\\\\"}', 2, true))).toBe('{\n  "a": [],\n  "a": "x\\"]\\\\",\n  "b": {}\n}');
    expect(val(T.formatJson(' [1 , {"k":[true,null]}] ', 2))).toBe('[\n  1,\n  {\n    "k": [\n      true,\n      null\n    ]\n  }\n]');
    expect(val(T.formatJson("7"))).toBe("7");
  });
  it("only strips a base prefix that belongs to the chosen base", () => {
    expect(val(T.convertBase("0b1f", 16)).dec).toBe("2847");
    expect(val(T.convertBase("-0x1F", 16)).dec).toBe("-31");
    expect(val(T.convertBase("0b101", 2)).dec).toBe("5");
    expect(T.convertBase("0b11", 10).ok).toBe(false);
  });
  it("never throws on bad entities or half an emoji", () => {
    expect(T.htmlUnescape("&#x110000;|&#xD800;|&#0;|&#128512;")).toBe("\ufffd|\ufffd|\ufffd|\u{1F600}");
    expect(T.urlEncode("a\ud83d")).toBe("a%EF%BF%BD"); expect(T.urlEncode("\u{1F600}")).toBe("%F0%9F%98%80");
  });
  it("decodes a JWT whose dates are out of range, and rejects parts that aren't objects", () => {
    const d = val(T.decodeJwt(`${b64({ alg: "none" })}.${b64({ sub: "x", exp: 1e18 })}.`));
    expect(d.payload.sub).toBe("x"); expect(d.expiresAt).toContain("not a valid date"); expect(d.expired).toBe(false);
    expect(T.decodeJwt(`${b64("null")}.${b64({})}.x`)).toEqual({ ok: false, error: "Header isn't a JSON object" });
  });
  it("reads microseconds, nanoseconds and dates before 1970", () => {
    expect(val(T.parseTime("1700000000000000")).iso).toBe("2023-11-14T22:13:20.000Z");
    expect(val(T.parseTime("1700000000000000000")).iso).toBe("2023-11-14T22:13:20.000Z");
    expect(val(T.parseTime("-1")).iso).toBe("1969-12-31T23:59:59.000Z");
  });
  it("keeps big integers when turning JSON into YAML", () => { expect(val(T.jsonToYaml('{"id":12345678901234567890}'))).toBe("id: 12345678901234567890\n"); });
  it("reads CSS colours with decimals, percentages, negative hues and out-of-range values", () => {
    expect(T.toHex(val(T.parseColor("rgb(100% 0% 49.8%)")))).toBe("#ff007f"); expect(T.toHex(val(T.parseColor("rgb(12.4, 300, -5)")))).toBe("#0cff00");
    expect(T.toHex(val(T.parseColor("hsl(-120, 150%, 50%)")))).toBe("#0000ff"); expect(val(T.parseColor("rgba(0,0,0,7)")).a).toBe(1); expect(T.parseColor("rgb(. 1 1)").ok).toBe(false);
  });
  it("splits identifiers in any alphabet", () => {
    expect(T.caseStyles("CaféMünchen größeWert").snake).toBe("café_münchen_größe_wert");
  });
  it("cron: rejects empty items and requires both day fields when one starts with a star", () => {
    for (const bad of ["1,,2 * * * *", "5- * * * *", "1-2-3 * * * *", "0/5/2 * * * *"]) expect(T.cronNext(bad).ok, bad).toBe(false);
    // January 2026: Mondays are the 5th, 12th, 19th and 26th; */2 allows odd days only
    expect(val(T.cronNext("0 0 */2 * 1", 2, Date.UTC(2026, 0, 1)))).toEqual(["2026-01-05T00:00:00.000Z", "2026-01-19T00:00:00.000Z"]);
  });
});

/** A minimal PE32+ with one section holding whatever `fill` writes; data directory `dir` points at its start. */
function pe64(dir: number, fill: (dv: DataView, base: number, rva: number) => void) {
  const b = new Uint8Array(0x1000), dv = new DataView(b.buffer), pe = 0x80, opt = pe + 24, sec = opt + 240, rva = 0x1000, raw = 0x400;
  dv.setUint16(0, 0x5a4d, true); dv.setUint32(0x3c, pe, true); dv.setUint32(pe, 0x4550, true); dv.setUint16(pe + 4, 0x8664, true); dv.setUint16(pe + 6, 1, true); dv.setUint16(pe + 20, 240, true); dv.setUint16(pe + 22, 2, true);
  dv.setUint16(opt, 0x20b, true); dv.setUint32(opt + 108, 16, true); dv.setUint32(opt + 112 + dir * 8, rva, true); dv.setUint32(opt + 116 + dir * 8, 0x800, true);
  dv.setUint32(sec + 8, 0xc00, true); dv.setUint32(sec + 12, rva, true); dv.setUint32(sec + 16, 0xc00, true); dv.setUint32(sec + 20, raw, true); dv.setUint32(sec + 36, 0x40000040, true);
  fill(dv, raw, rva); return b;
}

describe("binary: hostile and 64-bit input", () => {
  it("reads 64-bit ordinal imports exactly", () => {
    const i = parsePe(pe64(1, (dv, o, rva) => {
      dv.setUint32(o, rva + 0x100, true); dv.setUint32(o + 12, rva + 0x80, true); dv.setUint32(o + 16, rva + 0x100, true);
      "WS2_32.dll".split("").forEach((c, k) => dv.setUint8(o + 0x80 + k, c.charCodeAt(0)));
      dv.setBigUint64(o + 0x100, 0x8000000000000017n, true); dv.setBigUint64(o + 0x108, 0x8000000000000073n, true);
    }));
    expect(i.imports.map((x) => [x.library, x.name, x.ordinal])).toEqual([["WS2_32.dll", "ord23", 23], ["WS2_32.dll", "ord115", 115]]);
  });
  it("gives up on a resource directory that points at itself", () => {
    const i = parsePe(pe64(2, (dv, o) => { dv.setUint16(o + 14, 300, true); for (let k = 0; k < 300; k++) dv.setUint32(o + 16 + k * 8 + 4, 0x80000000, true); }));
    expect(i.warnings.join()).toMatch(/too many nested directories/);
  }, 5000);
  it("keeps UTF-16 strings when ASCII strings alone reach the limit", () => {
    const wide = [..."Wide"].flatMap((c) => [c.charCodeAt(0), 0]); const ascii = [..."text\0"].map((c) => c.charCodeAt(0));
    const s = extractStrings(Uint8Array.from([0xff, 0xff, ...wide, 0xff, 0xff, ...ascii, ...ascii, ...ascii]), { limit: 2 });
    expect(s.map((x) => [x.encoding, x.text])).toEqual([["utf16le", "Wide"], ["ascii", "text"]]);
  });
  const load = (n: string) => new Uint8Array(readFileSync(new URL(`./fixtures/binary/${n}`, import.meta.url)));
  it("hashes in steps exactly as node's crypto does, and stops when aborted", async () => {
    const b = Uint8Array.from({ length: 1000 }, (_, i) => (i * 7) & 255), want = (a: string) => createHash(a).update(b).digest("hex"); let pauses = 0;
    expect(await binaryHashesAsync(b, undefined, { step: 77, pause: async () => { pauses++; } })).toEqual({ sha256: want("sha256"), sha1: want("sha1"), md5: want("md5"), imphash: undefined });
    expect(pauses).toBe(13); expect((await binaryHashesAsync(new Uint8Array(0)))!.md5).toBe("d41d8cd98f00b204e9800998ecf8427e");
    const c = new AbortController(); c.abort(); expect(await binaryHashesAsync(b, undefined, { signal: c.signal })).toBeUndefined();
    expect(entropy(Uint8Array.from({ length: 512 }, (_, i) => i & 255))).toBe(8); expect(entropy(new Uint8Array(9))).toBe(0);
  });
  it("reads the same symbols from an ELF whose symbol tables claim 1-byte entries", () => {
    const b = load("hello-x86_64.elf"), dv = new DataView(b.buffer), shoff = Number(dv.getBigUint64(40, true)), n = dv.getUint16(60, true); let hit = 0;
    for (let i = 0; i < n; i++) { const h = shoff + i * 64, t = dv.getUint32(h + 4, true); if (t === 2 || t === 11) { hit++; dv.setBigUint64(h + 56, 1n, true); } }
    expect(hit).toBe(2); expect(parseElf(b).symbols).toEqual(parseElf(load("hello-x86_64.elf")).symbols);
  });
  it("cut at any length, a real file either parses or fails with a clear error", () => {
    for (const [f, parse] of [["hello-x86_64.elf", parseElf], ["hello-x64.exe", parsePe], ["hello-universal.macho", parseMachO]] as const) {
      const b = load(f); for (let i = 0; i < 60; i++) { try { parse(b.slice(0, Math.floor((b.length * i) / 60))); } catch (e) { expect((e as Error).name, `${f} ${i}`).toBe("BinaryParseError"); } }
    }
  });
});
