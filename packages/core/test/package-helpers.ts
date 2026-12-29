/** Builders and a seeded fuzzer for the package-parser tests. */
import { expect } from "vitest";
import { strToU8 } from "fflate";

export const concat = (...parts: Uint8Array[]): Uint8Array => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };
export const le32 = (...v: number[]) => { const b = new Uint8Array(v.length * 4); const d = new DataView(b.buffer); v.forEach((x, i) => d.setUint32(i * 4, x, true)); return b; };
export const be32 = (...v: number[]) => { const b = new Uint8Array(v.length * 4); const d = new DataView(b.buffer); v.forEach((x, i) => d.setUint32(i * 4, x, false)); return b; };

export function asarRaw(files: Record<string, unknown> | string, body: Uint8Array): Uint8Array {
  const json = strToU8(typeof files === "string" ? files : JSON.stringify({ files })); const pad = (4 - (json.length % 4)) % 4;
  return concat(le32(4, json.length + pad + 8, json.length + pad + 4, json.length), json, new Uint8Array(pad), body);
}
export function asar(files: Record<string, string | Uint8Array>): Uint8Array {
  const tree: any = {}; let off = 0; const chunks: Uint8Array[] = [];
  for (const [path, c] of Object.entries(files)) {
    const data = typeof c === "string" ? strToU8(c) : c; const parts = path.startsWith("..") ? [path] : path.split("/"); let dir = tree;
    for (const d of parts.slice(0, -1)) dir = (dir[d] ??= { files: {} }).files;
    dir[parts.at(-1)!] = { size: data.length, offset: String(off) }; off += data.length; chunks.push(data);
  }
  return asarRaw(tree, concat(...chunks));
}

/** Every truncation of the first 200 bytes, some later ones, and 300 seeded byte flips. Only `allowed` errors may escape. */
export function fuzz(good: Uint8Array, run: (b: Uint8Array) => unknown, allowed?: string): void {
  let s = 0x2545f491; const rnd = (n: number) => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return (s >>> 0) % n; };
  const cases: Uint8Array[] = [];
  for (let i = 0; i < Math.min(200, good.length); i++) cases.push(good.slice(0, i));
  for (let i = 0; i < 60; i++) cases.push(good.slice(0, rnd(good.length)));
  for (let i = 0; i < 300; i++) { const c = good.slice(); for (let k = 0; k <= rnd(4); k++) c[rnd(i % 2 ? c.length : Math.min(c.length, 256))] = rnd(3) ? rnd(256) : 0xff; cases.push(c); }
  const started = performance.now();
  for (const c of cases) { try { run(c); } catch (e) { if (!allowed || (e as Error).constructor.name !== allowed) throw new Error(`case of ${c.length} bytes: ${(e as Error).stack}`); } }
  expect(performance.now() - started).toBeLessThan(20_000);
}
