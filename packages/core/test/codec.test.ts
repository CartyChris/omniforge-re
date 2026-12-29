/**
 * The XZ, LZMA and Zstandard decoders against files made by other programs: xz.json by liblzma and xz (fixtures/codec/build.py),
 * the Zstandard ones here by the reference library inside Node.
 */
import fs from "node:fs";
import zlib from "node:zlib";
import { describe, expect, it } from "vitest";
import { strFromU8, strToU8 } from "fflate";
import { CodecError, crc32, crc64 } from "../src/analyze/codec/common";
import { decodeLzma, decodeXz } from "../src/analyze/codec/xz";
import { decodeZstd, isZstd } from "../src/analyze/codec/zstd";
import { concat, fuzz, le32 } from "./package-helpers";

const b64 = JSON.parse(fs.readFileSync(new URL("./fixtures/codec/xz.json", import.meta.url), "utf8")) as Record<string, string>;
const file = (n: string) => new Uint8Array(Buffer.from(b64[n]!, "base64"));
const CAP = { maxBytes: 50_000_000 };
/** The same rules as in build.py. */
const TEXT = strToU8(Array.from({ length: 200 }, (_, i) => `${i} ${(i * i) % 97} ${"abcdefghij"[i % 10]!.repeat(i % 7)}\n`).join(""));
const noise = (n: number) => { let s = 1; return Uint8Array.from({ length: n }, () => { s = (s * 16807) % 2147483647; return (s >>> 8) & 255; }); };
const same = (a: Uint8Array, b: Uint8Array) => Buffer.compare(a, b) === 0;
const reads = (got: Uint8Array, want: Uint8Array) => { expect(got.length).toBe(want.length); expect(same(got, want)).toBe(true); };

it("CRC-32 and CRC-64 give the published check values", () => {
  expect(crc32(strToU8("123456789"))).toBe(0xcbf43926); const [lo, hi] = crc64(strToU8("123456789")); expect([hi, lo]).toEqual([0x995dc9bb, 0xdf1939fa]);
});

describe("XZ", () => {
  it.each(["crc64.xz", "crc32.xz", "sha256.xz", "none.xz", "settings.xz", "streams.xz", "blocks.xz"])("%s", (n) => reads(decodeXz(file(n), CAP), TEXT));
  it("empty data, chunks that are not compressed, and both kinds of chunk", () => {
    reads(decodeXz(file("empty.xz"), CAP), new Uint8Array(0)); reads(decodeXz(file("noise.xz"), CAP), noise(700));
    reads(decodeXz(file("mixed.xz"), CAP), concat(TEXT, noise(300), TEXT, noise(300)));
  });
  it.each(["crc64.xz", "crc32.xz", "sha256.xz"])("%s: the check over the data is compared", (n) => {
    const seen = new Set<string>(), b = file(n); for (let i = 0; i < b.length; i++) { const c = b.slice(); c[i]! ^= 1; try { decodeXz(c, CAP); } catch (e) { seen.add((e as Error).message); } }
    expect([...seen]).toContain("Damaged XZ data: the data does not match its checksum");
  });
  it("names what it does not support", () => { expect(() => decodeXz(file("x86.xz"), CAP)).toThrow(CodecError); expect(() => decodeXz(file("x86.xz"), CAP)).toThrow(/x86 filter/); });
  it("an index that does not list the blocks, and a chunk with bytes left over, are errors although their checksums fit", () => {
    const b = file("noise.xz"), end = b.length - 12, index = end - (b[end + 4]! + 1) * 4; expect([b[index], b[index + 1]]).toEqual([0, 1]); const c = b.slice();
    c[index + 2]! ^= 1; c.set(le32(crc32(c, index, end - 4)), end - 4); expect(() => decodeXz(c, CAP)).toThrow(/its index does not match/);
    const d = file("none.xz"); d[28]! += 1; expect(d[24]).toBe(0xe0); expect(() => decodeXz(d, CAP)).toThrow(/a chunk does not have the size it states/); // one byte more than the coder uses
  });
  it("a dictionary of 4 GB in the header costs nothing", () => {
    const b = file("crc64.xz"); expect([b[12], b[14], b[15]]).toEqual([2, 0x21, 1]); b[16] = 40; b.set(le32(crc32(b, 12, 20)), 20); // the block header with its checksum
    reads(decodeXz(b, CAP), TEXT);
  });
  it("stops at the size limit and at the ratio limit", () => {
    expect(() => decodeXz(file("crc64.xz"), { maxBytes: TEXT.length - 1 })).toThrow(/exceeds budget/); reads(decodeXz(file("crc64.xz"), { maxBytes: TEXT.length }), TEXT);
    expect(() => decodeXz(file("zeros.xz"), CAP)).toThrow(/more than 1000 times.*possible bomb/); expect(decodeXz(file("zeros.xz"), { ...CAP, maxRatio: 10_000 }).length).toBe(17_000_000);
  });
  it("every truncation is an error, and every flipped byte is an error or changes nothing", () => {
    const b = file("blocks.xz"); for (let i = 0; i < b.length; i++) expect(() => decodeXz(b.subarray(0, i), CAP)).toThrow(CodecError);
    for (let i = 0; i < b.length; i++) { const c = b.slice(); c[i]! ^= 1 << (i % 8); let got: Uint8Array | undefined; try { got = decodeXz(c, CAP); } catch (e) { expect(e).toBeInstanceOf(CodecError); } if (got) reads(got, TEXT); }
  });
  it("survives damage", () => { for (const n of ["settings.xz", "mixed.xz", "streams.xz", "none.xz"]) fuzz(file(n), (b) => decodeXz(b, CAP), "CodecError"); });
});

describe("LZMA alone", () => {
  it.each(["marker.lzma", "size.lzma", "both.lzma"])("%s", (n) => reads(decodeLzma(file(n), CAP), TEXT));
  it("a size that is not true, or that is over the limit, is an error before anything is allocated", () => {
    const b = file("size.lzma"); b.set(le32(TEXT.length + 1), 5); expect(() => decodeLzma(b, CAP)).toThrow(CodecError);
    b.set(le32(TEXT.length - 1), 5); expect(() => decodeLzma(b, CAP)).toThrow(CodecError); b.set(le32(0xffffffff, 0x00ffffff), 5); expect(() => decodeLzma(b, { maxBytes: 4e8 })).toThrow(/more than 1000 times/);
    expect(() => decodeLzma(file("marker.lzma"), { maxBytes: 1000 })).toThrow(/exceeds budget/);
  });
  it("says where damage was found", () => {
    const b = file("size.lzma"); expect(() => decodeLzma(concat(b.subarray(0, 13), Uint8Array.of(0, 255, 255, 255, 255), new Uint8Array(20).fill(255)), CAP)).toThrow(/a copy points before the start/); // the first thing in it is a copy
    expect(() => decodeLzma(file("marker.lzma").subarray(0, 400), CAP)).toThrow(/it ends too early/);
    const seen = new Set<string>(); for (let n = 900; n < 960; n++) { b.set(le32(n), 5); try { decodeLzma(b, CAP); } catch (e) { seen.add((e as Error).message); } } expect([...seen]).toContain("Damaged XZ data: a copy runs past the end of its chunk");
  });
  it("survives damage", () => { for (const n of ["marker.lzma", "size.lzma"]) fuzz(file(n), (b) => decodeLzma(b, CAP), "CodecError"); });
});

describe("Zstandard", () => {
  const c = zlib.constants, zstd = (b: Uint8Array, params: Record<number, number> = {}) => new Uint8Array(zlib.zstdCompressSync(b, { params }));
  const LEVEL = c.ZSTD_c_compressionLevel, SUM = c.ZSTD_c_checksumFlag;
  const skewed = Uint8Array.from(noise(60_000), (x) => Math.floor((x * x) / 1500)), big = concat(...Array.from({ length: 12 }, (_, i) => concat(TEXT, noise(400 * i), skewed.subarray(0, 5000 * i), new Uint8Array(3000))));
  const far = concat(noise(700_000), TEXT, noise(700_000)); // the second half repeats the first from far back
  const inputs: [string, Uint8Array][] = [["empty", new Uint8Array(0)], ["one byte", Uint8Array.of(7)], ["text", TEXT], ["noise", noise(200_000)], ["zeros", new Uint8Array(400_000)], ["skewed", skewed], ["big", big], ["far", far]];
  it.each(inputs)("%s, at every sort of level", (_, b) => {
    for (const level of [-5, 1, 3, 6, 9, 13, 17, 19, 22]) reads(decodeZstd(zstd(b, { [LEVEL]: level, [SUM]: level & 1 }), CAP), b);
    reads(decodeZstd(zstd(b, { [c.ZSTD_c_windowLog]: 10, [SUM]: 1 }), CAP), b); reads(decodeZstd(zstd(b, { [c.ZSTD_c_enableLongDistanceMatching]: 1, [c.ZSTD_c_windowLog]: 27, [c.ZSTD_c_contentSizeFlag]: 0 }), CAP), b);
  });
  it("frames in a row, with skippable ones between them", () => {
    const skip = concat(le32(0x184d2a53, 3), strToU8("abc")); const b = concat(skip, zstd(TEXT), skip, zstd(new Uint8Array(0)), zstd(TEXT, { [SUM]: 1 })); expect(isZstd(b)).toBe(true); reads(decodeZstd(b, CAP), concat(TEXT, TEXT));
  });
  it("blocks that are flushed one by one use the tables of the ones before", async () => {
    const s = zlib.createZstdCompress({ params: { [SUM]: 1 } }), out: Uint8Array[] = []; s.on("data", (d) => out.push(d)); const ended = new Promise((r) => s.on("end", r));
    for (let i = 0; i < big.length; i += 5000) { s.write(big.subarray(i, i + 5000)); await new Promise<void>((r) => s.flush(() => r())); } s.end(); await ended; reads(decodeZstd(concat(...out), CAP), big);
  });
  it("says that a file made with a dictionary cannot be opened", () => expect(() => decodeZstd(Uint8Array.of(0x28, 0xb5, 0x2f, 0xfd, 0x21, 5, 1, 9, 0, 0, 0x61, 0, 0), CAP)).toThrow(/made with a dictionary/));
  it("dictionary number 0 means none, and a plain block needs no tables", () => expect(strFromU8(decodeZstd(Uint8Array.of(0x28, 0xb5, 0x2f, 0xfd, 0x21, 0, 1, 9, 0, 0, 0x61), CAP))).toBe("a"));
  it("changed data does not match its checksum", () => { const b = zstd(noise(500), { [SUM]: 1 }); b[100]! ^= 1; expect(() => decodeZstd(b, CAP)).toThrow(/does not match its checksum/); });
  it("stops at the size limit and at the ratio limit, also when the header states no size", () => {
    for (const size of [0, 1]) {
      const b = zstd(big, { [c.ZSTD_c_contentSizeFlag]: size }); expect(() => decodeZstd(b, { maxBytes: big.length - 1 })).toThrow(/exceeds budget/); reads(decodeZstd(b, { maxBytes: big.length }), big);
      expect(() => decodeZstd(zstd(new Uint8Array(17_000_000), { [c.ZSTD_c_contentSizeFlag]: size }), CAP)).toThrow(/more than 1000 times.*possible bomb/);
    }
    expect(() => decodeZstd(Uint8Array.of(0x28, 0xb5, 0x2f, 0xfd, 0xe0, 0, 0, 0, 0, 1, 0, 0, 0, 9, 0, 0, 0x61), { maxBytes: 4e8 })).toThrow(/more than 1000 times/); // a header that states 4 GB
  });
  it("a copy from before the frame is an error, not bytes of the frame before", () => { // the predefined codes, one sequence: no literals, distance 1, length 3
    const block = Uint8Array.of(0, 1, 0, 0, 0, 0), frame = (b: Uint8Array) => concat(le32(0xfd2fb528), Uint8Array.of(0, 0, ((b.length << 3) | 5) & 255, b.length >> 5, 0), b); let copies = 0;
    for (let i = 0; i < 65_536; i += 7) { block[3] = i & 255; block[4] = i >> 8; block[5] = 1 + (i % 255); expect(() => decodeZstd(concat(zstd(TEXT), frame(block)), CAP)).toThrow(CodecError); try { decodeZstd(concat(zstd(TEXT), frame(block)), CAP); } catch (e) { if (/before the start/.test((e as Error).message)) copies++; } }
    expect(copies).toBeGreaterThan(10);
  });
  it("every truncation is an error, and every flipped byte is an error or changes nothing", () => {
    const b = zstd(TEXT, { [SUM]: 1, [LEVEL]: 19 }); for (let i = 0; i < b.length; i++) expect(() => decodeZstd(b.subarray(0, i), CAP)).toThrow(CodecError);
    for (let i = 0; i < b.length; i++) for (let k = 0; k < 8; k++) { const d = b.slice(); d[i]! ^= 1 << k; let got: Uint8Array | undefined; try { got = decodeZstd(d, CAP); } catch (e) { expect(e).toBeInstanceOf(CodecError); } if (got) reads(got, TEXT); }
  });
  it("literals that do not fill their stream exactly are an error without a checksum too", () => {
    const b = zstd(TEXT), seen = new Set<string>(); for (let i = 0; i < b.length; i++) { const d = b.slice(); d[i]! ^= 4; try { decodeZstd(d, CAP); } catch (e) { seen.add((e as Error).message); } } expect([...seen]).toContain("Damaged Zstandard data: a stream of literals does not have the size it states");
  });
  it("a code table with too many symbols, and one that runs out of its block, are errors", () => { // no literals, one sequence, the table for distances written out
    const read = (block: number[], after: number[] = []) => () => decodeZstd(concat(le32(0xfd2fb528), Uint8Array.of(0, 0, (block.length << 3) | 5, 0, 0, ...block, ...after)), CAP);
    expect(read([0, 1, 0x20, 0x10, 0xfe, 0xff, 0xff, 0xff, ...new Array<number>(20).fill(0), 1])).toThrow(/a code table is not valid/); expect(read([0, 1, 0x20, 0xf0], [0x03])).toThrow(/a code table is not valid/);
  });
  it("survives damage", () => { for (const p of [{}, { [LEVEL]: 19 }, { [LEVEL]: -5 }]) fuzz(zstd(big.subarray(0, 40_000), p), (b) => decodeZstd(b, CAP), "CodecError"); });
});
