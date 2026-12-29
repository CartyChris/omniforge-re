/**
 * The standard security handler (ISO 32000-1, 7.6; ISO 32000-2 for AES-256), only for files that open without a password:
 * many PDFs are encrypted with an EMPTY user password so that readers show them to anyone. A file that needs a password is
 * reported as such; no password is ever guessed.
 */
import { md5 } from "@noble/hashes/legacy.js";
import { sha256, sha384, sha512 } from "@noble/hashes/sha2.js";
import { PdfName, PdfString, type PdfDict, type PdfObj } from "./objects.js";
import { PdfError } from "./types.js";

const PAD = new Uint8Array([0x28, 0xbf, 0x4e, 0x5e, 0x4e, 0x75, 0x8a, 0x41, 0x64, 0x00, 0x4e, 0x56, 0xff, 0xfa, 0x01, 0x08, 0x2e, 0x2e, 0x00, 0xb6, 0xd0, 0x68, 0x3e, 0x80, 0x2f, 0x0c, 0xa9, 0xfe, 0x64, 0x53, 0x69, 0x7a]);
const concat = (...xs: Uint8Array[]) => { const o = new Uint8Array(xs.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of xs) { o.set(x, i); i += x.length; } return o; };
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

export function rc4(key: Uint8Array, data: Uint8Array): Uint8Array {
  const s = new Uint8Array(256); for (let i = 0; i < 256; i++) s[i] = i;
  for (let i = 0, j = 0; i < 256; i++) { j = (j + s[i]! + key[i % key.length]!) & 255; const t = s[i]!; s[i] = s[j]!; s[j] = t; }
  const out = new Uint8Array(data.length);
  for (let k = 0, i = 0, j = 0; k < data.length; k++) { i = (i + 1) & 255; const a = s[i]!; j = (j + a) & 255; const b = s[j]!; s[i] = b; s[j] = a; out[k] = data[k]! ^ s[(a + b) & 255]!; }
  return out;
}

/* AES with byte tables built once: small, and fast enough for the text of a document */
const SBOX = new Uint8Array(256), INV = new Uint8Array(256);
const mul = (a: number, b: number) => { let r = 0; for (; b; b >>= 1) { if (b & 1) r ^= a; a = (a << 1) ^ (a & 128 ? 0x11b : 0); } return r & 255; };
for (let i = 0, p = 1, q = 1; i < 255; i++) { // p runs over all non-zero bytes, q is its inverse
  const x = q ^ (q << 1) ^ (q << 2) ^ (q << 3) ^ (q << 4), v = ((x >> 8) ^ (x & 255) ^ 0x63) & 255;
  SBOX[p] = v; INV[v] = p; p = p ^ ((p << 1) & 255) ^ (p & 128 ? 0x1b : 0); q ^= (q << 1) & 255; q ^= (q << 2) & 255; q ^= (q << 4) & 255; if (q & 128) q ^= 9;
}
SBOX[0] = 0x63; INV[0x63] = 0;
const table = (k: number) => Uint8Array.from({ length: 256 }, (_, i) => mul(i, k));
const M2 = table(2), M3 = table(3), M9 = table(9), M11 = table(11), M13 = table(13), M14 = table(14);

function expand(key: Uint8Array): Uint8Array {
  const nk = key.length, total = 16 * (nk / 4 + 7), w = new Uint8Array(total); w.set(key);
  for (let i = nk, rcon = 1; i < total; i += 4) {
    let a = w[i - 4]!, b = w[i - 3]!, c = w[i - 2]!, d = w[i - 1]!;
    if (i % nk === 0) { const t = a; a = SBOX[b]! ^ rcon; b = SBOX[c]!; c = SBOX[d]!; d = SBOX[t]!; rcon = M2[rcon]!; } else if (nk === 32 && i % nk === 16) { a = SBOX[a]!; b = SBOX[b]!; c = SBOX[c]!; d = SBOX[d]!; }
    w[i] = w[i - nk]! ^ a; w[i + 1] = w[i - nk + 1]! ^ b; w[i + 2] = w[i - nk + 2]! ^ c; w[i + 3] = w[i - nk + 3]! ^ d;
  }
  return w;
}

/** AES-CBC without padding, whole blocks only. */
export function aesCbc(key: Uint8Array, iv: Uint8Array, data: Uint8Array, encrypt: boolean): Uint8Array {
  const w = expand(key), last = w.length - 16, n = data.length & ~15, out = new Uint8Array(n);
  const s = new Uint8Array(16), t = new Uint8Array(16);
  for (let o = 0; o < n; o += 16) {
    if (encrypt) {
      for (let i = 0; i < 16; i++) s[i] = data[o + i]! ^ (o ? out[o - 16 + i]! : iv[i]!) ^ w[i]!;
      for (let r = 16; r <= last; r += 16) {
        for (let i = 0; i < 16; i++) t[i] = SBOX[s[(i + 4 * (i & 3)) & 15]!]!;
        for (let c = 0; c < 16; c += 4) {
          const a = t[c]!, b = t[c + 1]!, d = t[c + 2]!, e = t[c + 3]!;
          if (r === last) { s[c] = a; s[c + 1] = b; s[c + 2] = d; s[c + 3] = e; } else { s[c] = M2[a]! ^ M3[b]! ^ d ^ e; s[c + 1] = a ^ M2[b]! ^ M3[d]! ^ e; s[c + 2] = a ^ b ^ M2[d]! ^ M3[e]!; s[c + 3] = M3[a]! ^ b ^ d ^ M2[e]!; }
        }
        for (let i = 0; i < 16; i++) s[i]! ^= w[r + i]!;
      }
      out.set(s, o);
    } else {
      for (let i = 0; i < 16; i++) s[i] = data[o + i]! ^ w[last + i]!;
      for (let r = last - 16; r >= 0; r -= 16) {
        for (let i = 0; i < 16; i++) t[i] = INV[s[(i - 4 * (i & 3)) & 15]!]! ^ w[r + i]!;
        for (let c = 0; c < 16; c += 4) {
          const a = t[c]!, b = t[c + 1]!, d = t[c + 2]!, e = t[c + 3]!;
          if (r === 0) { s[c] = a; s[c + 1] = b; s[c + 2] = d; s[c + 3] = e; } else { s[c] = M14[a]! ^ M11[b]! ^ M13[d]! ^ M9[e]!; s[c + 1] = M9[a]! ^ M14[b]! ^ M11[d]! ^ M13[e]!; s[c + 2] = M13[a]! ^ M9[b]! ^ M14[d]! ^ M11[e]!; s[c + 3] = M11[a]! ^ M13[b]! ^ M9[d]! ^ M14[e]!; }
        }
      }
      for (let i = 0; i < 16; i++) out[o + i] = s[i]! ^ (o ? data[o - 16 + i]! : iv[i]!);
    }
  }
  return out;
}

/** The hardened hash of revision 6 (ISO 32000-2, algorithm 2.B) for an empty password. */
function hash6(salt: Uint8Array): Uint8Array {
  let k: Uint8Array = sha256(salt);
  for (let i = 0; i < 2_000; i++) {
    const k1 = new Uint8Array(k.length * 64); for (let j = 0; j < 64; j++) k1.set(k, j * k.length);
    const e = aesCbc(k.subarray(0, 16), k.subarray(16, 32), k1, true);
    const m = e.subarray(0, 16).reduce((n, x) => n + x, 0) % 3;
    k = (m === 0 ? sha256 : m === 1 ? sha384 : sha512)(e);
    if (i >= 63 && e[e.length - 1]! <= i - 31) break;
  }
  return k.slice(0, 32);
}

export class NeedsPassword extends PdfError {}
type Method = "none" | "rc4" | "aes";

export class Decryptor {
  private constructor(private readonly key: Uint8Array, private readonly v5: boolean, private readonly strings: Method, private readonly streams: Method, /** False when the author asks programs not to copy text. */ readonly mayCopy: boolean) {}

  static open(enc: PdfDict, id: Uint8Array, get: (o: PdfObj | undefined) => PdfObj): Decryptor {
    const n = (k: string, d = 0) => { const v = get(enc.get(k)); return typeof v === "number" ? v : d; };
    const str = (k: string) => { const v = get(enc.get(k)); return v instanceof PdfString ? v.bytes : new Uint8Array(0); };
    const filter = get(enc.get("Filter")), V = n("V"), R = n("R"), P = n("P");
    if (!(filter instanceof PdfName) || filter.name !== "Standard" || ![1, 2, 4, 5].includes(V)) throw new PdfError("it is encrypted with a method this reader does not know");
    let strings: Method = "rc4", streams: Method = "rc4";
    if (V >= 4) {
      const cf = get(enc.get("CF"));
      const method = (k: string): Method => {
        const name = get(enc.get(k)); if (!(name instanceof PdfName) || name.name === "Identity") return "none";
        const f = cf instanceof Map ? get(cf.get(name.name)) : null, m = f instanceof Map ? get(f.get("CFM")) : null;
        return m instanceof PdfName ? (m.name === "V2" ? "rc4" : /^AESV[23]$/.test(m.name) ? "aes" : "none") : "none";
      };
      strings = method("StrF"); streams = method("StmF");
    }
    const mayCopy = R < 3 || (P & 16) !== 0;
    const O = str("O"), U = str("U");
    if (V === 5) {
      if (U.length < 48) throw new PdfError("its encryption data is damaged");
      const h = R >= 6 ? hash6 : (s: Uint8Array) => sha256(s);
      if (!same(h(U.subarray(32, 40)), U.subarray(0, 32))) throw new NeedsPassword("it needs a password");
      const ue = str("UE"); if (ue.length < 32) throw new PdfError("its encryption data is damaged");
      return new Decryptor(aesCbc(h(U.subarray(40, 48)), new Uint8Array(16), ue.subarray(0, 32), false), true, strings, streams, mayCopy);
    }
    const bits = V === 1 ? 40 : V === 4 ? 128 : n("Length", 40), len = Math.min(16, Math.max(5, bits >> 3));
    const p = new Uint8Array([P & 255, (P >> 8) & 255, (P >> 16) & 255, (P >> 24) & 255]);
    let key: Uint8Array = md5(concat(PAD, O.subarray(0, 32), p, id, R >= 4 && get(enc.get("EncryptMetadata")) === false ? new Uint8Array([255, 255, 255, 255]) : new Uint8Array(0)));
    if (R >= 3) for (let i = 0; i < 50; i++) key = md5(key.subarray(0, len));
    key = key.slice(0, len);
    let check: Uint8Array;
    if (R >= 3) { check = md5(concat(PAD, id)); for (let i = 0; i < 20; i++) check = rc4(key.map((x) => x ^ i), check); } else check = rc4(key, PAD);
    if (!same(check, U.subarray(0, check.length))) throw new NeedsPassword("it needs a password");
    return new Decryptor(key, false, strings, streams, mayCopy);
  }

  private run(m: Method, data: Uint8Array, num: number, gen: number): Uint8Array {
    if (m === "none") return data;
    let key = this.key;
    if (!this.v5) key = md5(concat(key, new Uint8Array([num & 255, (num >> 8) & 255, (num >> 16) & 255, gen & 255, (gen >> 8) & 255]), m === "aes" ? new Uint8Array([0x73, 0x41, 0x6c, 0x54]) : new Uint8Array(0))).slice(0, Math.min(16, key.length + 5));
    if (m === "rc4") return rc4(key, data);
    if (data.length < 32) return new Uint8Array(0);
    const out = aesCbc(key, data.subarray(0, 16), data.subarray(16), false), pad = out[out.length - 1]!;
    return pad >= 1 && pad <= 16 ? out.subarray(0, out.length - pad) : out;
  }
  string(b: Uint8Array, num: number, gen: number) { return this.run(this.strings, b, num, gen); }
  stream(b: Uint8Array, num: number, gen: number) { return this.run(this.streams, b, num, gen); }
}
