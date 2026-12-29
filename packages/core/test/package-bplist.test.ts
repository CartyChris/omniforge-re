/** Binary property lists, against files written by Python's plistlib and by hand from the format's own description. */
import { describe, expect, it } from "vitest";
import { isDict, parseBplist, readPlist } from "../src/analyze/package/bplist";
import { PlistError } from "../src/hardware/devices/plist";
import { b64, cat, damaged, utf8 } from "./package-mobile-builders";

// python3: plistlib.dumps({...every type...}, fmt=FMT_BINARY, sort_keys=False)
const TYPES = b64("YnBsaXN0MDDfEBEBAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4fJicoXxASQ0ZCdW5kbGVJZGVudGlmaWVyUm4wVG4yMDBWbjcwMDAwU25lZ1NiaWdUaHVnZVRyZWFsU3llc1Jub1N1bmlUZGF0YVRkYXRlU2FyclN1aWRVZW1wdHlUbG9uZ18QD2NvbS5leGFtcGxlLmFwcBAAEMgSAAERcBP/////////+xN//////////xQAAAAAAAAAAP//////////Iz/4AAAAAAAACQhoAEcAcgD8AN8AZQAg2D3cS0MAAf8zQcXIWCuAAACiICFRYaIiI1Fi0SQlUWMQAYAH0F8RASx4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHgACAAtAEIARQBKAFEAVQBZAF4AYwBnAGoAbgBzAHgAfACAAIYAiwCdAJ8AoQCmAK8AuADJANIA0wDUAOUA6QDyAPUA9wD6APwA/wEBAQMBBQEGAAAAAAAAAgEAAAAAAAAAKQAAAAAAAAAAAAAAAAAAAjY=");

/** Assemble a plist from raw objects (two-byte offsets, one-byte references). */
function raw(objects: number[][], top = 0): Uint8Array {
  const body: number[] = [...utf8("bplist00")]; const offs: number[] = [];
  for (const o of objects) { offs.push(body.length >> 8, body.length & 255); body.push(...o); }
  const table = body.length;
  const n64 = (v: number) => [0, 0, 0, 0, 0, 0, v >> 8, v & 255];
  return new Uint8Array([...body, ...offs, 0, 0, 0, 0, 0, 0, 2, 1, ...n64(objects.length), ...n64(top), ...n64(table)]);
}

describe("binary property lists", () => {
  it("reads every type plistlib writes", () => {
    const v = parseBplist(TYPES); if (!isDict(v)) throw new Error("not a dict");
    expect(v).toMatchObject({ CFBundleIdentifier: "com.example.app", n0: 0, n200: 200, n70000: 70000, neg: -5, real: 1.5, yes: true, no: false, uni: "Grüße 👋", date: "2024-02-29T12:30:15Z", arr: ["a", ["b", { c: 1 }]], uid: { CF$UID: 7 }, empty: {}, long: "x".repeat(300) });
    expect(v.big).toBe(2n ** 63n - 1n);
    expect(v.huge).toBe(2n ** 64n - 1n);
    expect([...(v.data as Uint8Array)]).toEqual([0, 1, 255]);
  });
  it("reads null, 32-bit reals, UTF-8 strings and sets", () => {
    expect(parseBplist(raw([[0xa4, 1, 2, 3, 4], [0x00], [0x22, 0x3f, 0x20, 0, 0], [0x72, 0xc3, 0xa9], [0xc1, 1]]))).toEqual([null, 0.625, "é", [null]]);
  });
  it("keeps a key called __proto__ as data", () => {
    const key = [0x59, ...utf8("__proto__")];
    const v = parseBplist(raw([[0xd1, 1, 2], key, [0xd0]]));
    expect(Object.keys(v as object)).toEqual(["__proto__"]);
    expect(Object.getPrototypeOf(v)).toBe(Object.prototype);
  });
  it("refuses cycles, deep nesting and small files that describe a huge value", () => {
    expect(() => parseBplist(raw([[0xa1, 1], [0xa1, 0]]))).toThrow(/refers to itself/);
    expect(() => parseBplist(raw(Array.from({ length: 200 }, (_, i) => (i < 199 ? [0xa1, i + 1] : [0xa0]))))).toThrow(/deeply/);
    const t = performance.now(); // 40 levels of "ten times the next one"
    expect(() => parseBplist(raw(Array.from({ length: 41 }, (_, i) => (i < 40 ? [0xaa, ...new Array(10).fill(i + 1)] : [0x09]))))).toThrow(/too many values/);
    expect(performance.now() - t).toBeLessThan(3000);
  });
  it("says what is wrong with a file it cannot read", () => {
    expect(() => parseBplist(utf8("hello"))).toThrow(/not a binary property list/);
    expect(() => parseBplist(utf8("bplist15 something else that is long enough to hold a trailer"))).toThrow(/version “15”/);
    expect(() => parseBplist(TYPES.slice(0, 20))).toThrow(/truncated/);
    expect(() => parseBplist(raw([[0xa1, 9]]))).toThrow(/invalid reference/);
    expect(() => parseBplist(raw([[0x4f, 0x12, 0x7f, 0xff, 0xff, 0xff]]))).toThrow(/outside the file/);
    expect(() => parseBplist(raw([[0xd1, 1, 1], [0x10, 1]]))).toThrow(/key that is not text/);
  });
  it("never throws anything but PlistError on damaged input, and never hangs", () => {
    let read = 0, refused = 0; const t = performance.now();
    for (const c of damaged(TYPES, 800)) { try { parseBplist(c); read++; } catch (e) { expect(e).toBeInstanceOf(PlistError); refused++; } }
    expect(refused).toBeGreaterThan(200); expect(read + refused).toBe(800);
    expect(performance.now() - t).toBeLessThan(5000);
  });
});

describe("either format", () => {
  const xml = '<?xml version="1.0"?><plist version="1.0"><dict><key>a</key><string>é</string></dict></plist>';
  it("picks the reader from the content", () => {
    expect(readPlist(utf8(xml))).toEqual({ a: "é" });
    expect(readPlist(cat([0xef, 0xbb, 0xbf], utf8(xml)))).toEqual({ a: "é" });
    expect(readPlist(cat([0xff, 0xfe], new Uint8Array(Buffer.from(xml, "utf16le"))))).toEqual({ a: "é" });
    expect(isDict(readPlist(TYPES))).toBe(true);
  });
  it("refuses other text with PlistError", () => {
    for (const bad of ["", '{ a = "old style"; }', "<html></html>", "<plist><data>a=a</data></plist>", "<plist><dict><key>a</key>"]) expect(() => readPlist(utf8(bad)), bad).toThrow(PlistError);
  });
});
