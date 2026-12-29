import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { strFromU8, strToU8, unzipSync } from "fflate";
import { projectZipEntries, textChunks, zipChunks, zipStream, ZipLimitError, type ZipEntry } from "../src/report/zipstream.js";
import type { Project } from "../src/schema.js";

const join = (parts: Uint8Array[]) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let i = 0; for (const p of parts) { out.set(p, i); i += p.length; } return out; };
const all = async (it: AsyncIterable<Uint8Array>) => { const parts: Uint8Array[] = []; for await (const c of it) parts.push(c); return join(parts); };
const read = async (s: ReadableStream<Uint8Array>) => { const r = s.getReader(); const parts: Uint8Array[] = []; for (;;) { const x = await r.read(); if (x.done) return join(parts); parts.push(x.value); } };
/** Seeded bytes that do not compress. */
const noise = (n: number, seed = 1) => { const b = new Uint8Array(n); let x = seed; for (let i = 0; i < n; i++) { x = (Math.imul(x, 1103515245) + 12345) >>> 0; b[i] = x >>> 16; } return b; };
const hasPython = (() => { try { execFileSync("python3", ["-I", "-c", "import zipfile"]); return true; } catch { return false; } })();

const big = noise(3_000_000), text = "line of text\n".repeat(200_000);
async function* inPieces() { yield big.subarray(0, 10); yield new Uint8Array(0); yield big.subarray(10, 2_000_000); yield big.subarray(2_000_000); }
const sample = (): ZipEntry[] => [
  { path: "a.txt", data: strToU8("hello") }, { path: "empty.txt", data: new Uint8Array(0) }, { path: "text.txt", data: strToU8(text) },
  { path: "dir/big.bin", data: inPieces(), store: true }, { path: "dir/packed.bin", data: big }, { path: "naïve/日本 😀.txt", data: strToU8("ü") },
];

describe("streaming ZIP", () => {
  it("opens with unzipSync: stored, compressed, empty, chunked and non-ASCII names", async () => {
    const z = unzipSync(await read(zipStream(sample())));
    expect(Object.keys(z)).toEqual(sample().map((e) => e.path));
    expect(strFromU8(z["a.txt"]!)).toBe("hello"); expect(z["empty.txt"]).toHaveLength(0); expect(strFromU8(z["text.txt"]!)).toBe(text);
    expect(Buffer.compare(z["dir/big.bin"]!, big)).toBe(0); expect(Buffer.compare(z["dir/packed.bin"]!, big)).toBe(0); expect(strFromU8(z["naïve/日本 😀.txt"]!)).toBe("ü");
  });
  it.runIf(hasPython)("opens with Python's zipfile, every checksum right", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zipstream-")); const f = path.join(dir, "t.zip");
    try {
      fs.writeFileSync(f, await read(zipStream(sample())));
      const r = JSON.parse(execFileSync("python3", ["-I", "-c", "import sys,json,zipfile\nz=zipfile.ZipFile(sys.argv[1])\nprint(json.dumps([z.testzip(),[[i.filename,i.file_size,i.compress_type] for i in z.infolist()]]))", f], { encoding: "utf8" }));
      expect(r).toEqual([null, [["a.txt", 5, 8], ["empty.txt", 0, 8], ["text.txt", text.length, 8], ["dir/big.bin", big.length, 0], ["dir/packed.bin", big.length, 8], ["naïve/日本 😀.txt", 2, 8]]]);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
  it("asks for the next entry only after the one before it is written out", async () => {
    const log: string[] = [];
    async function* entries(): AsyncGenerator<ZipEntry> { for (const n of ["1", "2", "3"]) { log.push(`read ${n}`); yield { path: n, data: noise(500_000), store: true }; } }
    let bytes = 0;
    for await (const c of zipChunks(entries())) { bytes += c.length; if (c.length > 100_000) log.push("written"); }
    expect(log).toEqual(["read 1", "written", "read 2", "written", "read 3", "written"]); expect(bytes).toBeGreaterThan(1_500_000);
  });
  it("refuses what a plain ZIP cannot hold instead of writing a broken one", async () => {
    const many = Array.from({ length: 4 }, (_, i) => ({ path: `${i}`, data: strToU8("x") }));
    await expect(all(zipChunks(many, { maxEntries: 3 }))).rejects.toThrow(/more files than a ZIP file can hold \(3\)/);
    expect(Object.keys(unzipSync(await all(zipChunks(many, { maxEntries: 4 }))))).toHaveLength(4);
    await expect(all(zipChunks([{ path: "a", data: noise(5000), store: true }], { maxBytes: 5000 }))).rejects.toBeInstanceOf(ZipLimitError);
    await expect(all(zipChunks([{ path: "zeros", data: new Uint8Array(100_000) }], { maxBytes: 50_000 }))).rejects.toThrow(/zeros is too large/); // compresses to little, but its real size has no room in the header
    await expect(read(zipStream(many, { maxEntries: 1 }))).rejects.toThrow(ZipLimitError);
  });
  it("counts the list of entries at the end, so the last bytes fit too", async () => {
    const e = [{ path: "n".repeat(1000), data: new Uint8Array(0), store: true }]; const size = (await all(zipChunks(e))).length;
    await expect(all(zipChunks(e, { maxBytes: size - 1 }))).rejects.toThrow(ZipLimitError);
    expect(await all(zipChunks(e, { maxBytes: size }))).toHaveLength(size);
  });
  it("two entries with one name are refused, and an error while reading an entry reaches the reader", async () => {
    await expect(all(zipChunks([{ path: "a", data: strToU8("1") }, { path: "a", data: strToU8("2") }]))).rejects.toThrow(/same name: a/);
    async function* broken(): AsyncGenerator<Uint8Array> { yield strToU8("x"); throw new Error("disk gone"); }
    await expect(read(zipStream([{ path: "a", data: broken() }]))).rejects.toThrow("disk gone");
  });
  it("stops reading entries when the reader cancels", async () => {
    let closed = false;
    async function* entries(): AsyncGenerator<ZipEntry> { try { for (let i = 0; ; i++) yield { path: `${i}`, data: noise(1000) }; } finally { closed = true; } }
    const r = zipStream(entries()).getReader(); await r.read(); await r.cancel(); expect(closed).toBe(true);
  });
  it("text cut into pieces keeps characters made of two halves", async () => {
    for (const s of ["a😀b😀😀", "😀", "", "plain", "\ud83d x"]) for (const n of [1, 2, 3, 4]) expect(strFromU8(await all(textChunks(s, n)))).toBe(strFromU8(strToU8(s)));
  });
  it("a project's ZIP holds project.json and its files under safe names; one that can't be written fails before the first byte", async () => {
    const p = { id: "p", name: "P 😀", workspace: { files: { "src/a.ts": "a", "../x": "no", "b\\c.txt": "c" }, open: [] } } as unknown as Project;
    const z = unzipSync(await all(zipChunks(projectZipEntries(p))));
    expect(Object.keys(z)).toEqual(["project.json", "files/src/a.ts", "files/b/c.txt"]); expect(JSON.parse(strFromU8(z["project.json"]!))).toEqual(p);
    const loop = { workspace: { files: {} } } as unknown as Project & { self?: unknown }; loop.self = loop;
    expect(() => projectZipEntries(loop)).toThrow();
  });
});
