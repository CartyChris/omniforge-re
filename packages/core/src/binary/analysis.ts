/** Format detection, address mapping, strings (ASCII + UTF-16LE), entropy and hashes for any binary. */
import { sha256 } from "@noble/hashes/sha2.js";
import { sha1, md5 } from "@noble/hashes/legacy.js";
import { isElf, parseElf } from "./elf.js";
import { isPe, parsePe } from "./pe.js";
import { machoMagic, parseMachO } from "./macho.js";
import { isWasm, parseWasm } from "./wasm.js";
import { BinaryParseError, type BinaryFormat, type BinaryInfo, type BinSection } from "./types.js";

export function detectFormat(b: Uint8Array): BinaryFormat {
  if (isElf(b)) return "elf";
  if (isPe(b)) return "pe";
  if (isWasm(b)) return "wasm";
  const m = machoMagic(b); if (m) return m === "fat" ? "macho-fat" : "macho";
  return "unknown";
}

/** Parse any supported binary. Throws BinaryParseError with a clear message for unsupported input. */
export function parseBinary(bytes: Uint8Array): BinaryInfo {
  const f = detectFormat(bytes);
  if (f === "elf") return parseElf(bytes);
  if (f === "pe") return parsePe(bytes);
  if (f === "wasm") return parseWasm(bytes);
  if (f === "macho" || f === "macho-fat") return parseMachO(bytes);
  const head = Array.from(bytes.subarray(0, 4), (x) => x.toString(16).padStart(2, "0")).join(" ");
  throw new BinaryParseError(`Unrecognised file format (first bytes: ${head || "empty file"}). Supported: ELF, PE/COFF (.exe/.dll), Mach-O (incl. universal) and WebAssembly.`);
}

/* ---------------- address ↔ file offset ---------------- */

/** File offset (within the whole file) of a virtual address, or undefined if it is not backed by file bytes. */
export function vaToOffset(info: BinaryInfo, va: number): number | undefined {
  const pick = (list: { addr: number; offset: number; fileSize: number; size: number }[]) => list.find((s) => s.fileSize > 0 && s.addr > 0 && va >= s.addr && va < s.addr + Math.min(s.size || s.fileSize, s.fileSize));
  const s = pick(info.sections.filter((x) => x.perms.r || x.perms.x)) ?? pick(info.segments.filter((x) => x.type !== "PHDR"));
  return s ? info.fileOffset + s.offset + (va - s.addr) : undefined;
}
export function offsetToVa(info: BinaryInfo, off: number): number | undefined {
  const rel = off - info.fileOffset;
  const s = info.sections.find((x) => x.fileSize > 0 && x.addr > 0 && rel >= x.offset && rel < x.offset + x.fileSize) ?? info.segments.find((x) => x.fileSize > 0 && rel >= x.offset && rel < x.offset + x.fileSize);
  return s ? s.addr + (rel - s.offset) : undefined;
}
export const sectionAt = (info: BinaryInfo, va: number): BinSection | undefined => info.sections.find((s) => s.addr > 0 && va >= s.addr && va < s.addr + s.size);
export const executableSections = (info: BinaryInfo) => info.sections.filter((s) => s.perms.x && s.fileSize > 0 && s.addr > 0);
/** Bytes of a section as stored in the file. */
export const sectionBytes = (bytes: Uint8Array, info: BinaryInfo, s: BinSection) => bytes.subarray(info.fileOffset + s.offset, info.fileOffset + s.offset + s.fileSize);

/* ---------------- strings ---------------- */

export interface FoundString { offset: number; va?: number; encoding: "ascii" | "utf16le"; text: string; section?: string }

/** Printable runs of at least `min` characters: ASCII (incl. tab) and UTF-16LE (ASCII range). Capped at `limit` results. */
export function extractStrings(bytes: Uint8Array, o: { min?: number; limit?: number; info?: BinaryInfo; encodings?: ("ascii" | "utf16le")[] } = {}): FoundString[] {
  const min = Math.max(2, o.min ?? 4), limit = o.limit ?? 50_000, enc = o.encodings ?? ["ascii", "utf16le"]; const out: FoundString[] = [];
  const ok = (c: number) => (c >= 0x20 && c < 0x7f) || c === 9;
  if (enc.includes("ascii")) {
    let s = -1;
    for (let i = 0; i <= bytes.length && out.length < limit; i++) {
      const c = i < bytes.length ? bytes[i]! : 0;
      if (ok(c)) { if (s < 0) s = i; continue; }
      if (s >= 0 && i - s >= min) out.push({ offset: s, encoding: "ascii", text: latin(bytes, s, i) });
      s = -1;
    }
  }
  if (enc.includes("utf16le")) {
    for (const par of [0, 1]) {
      let s = -1; const cap = out.length + limit; // its own allowance, so many ASCII strings can't hide the UTF-16 ones
      for (let i = par; i + 1 <= bytes.length && out.length < cap; i += 2) {
        const lo = i + 1 < bytes.length ? bytes[i]! : 0, hi = i + 1 < bytes.length ? bytes[i + 1]! : 1;
        if (hi === 0 && ok(lo)) { if (s < 0) s = i; continue; }
        if (s >= 0 && (i - s) / 2 >= min) { let t = ""; for (let k = s; k < i; k += 2) t += String.fromCharCode(bytes[k]!); out.push({ offset: s, encoding: "utf16le", text: t }); }
        s = -1;
      }
    }
  }
  out.sort((a, b) => a.offset - b.offset); if (out.length > limit) out.length = limit;
  if (o.info) for (const f of out) { f.va = offsetToVa(o.info, f.offset); if (f.va !== undefined) f.section = sectionAt(o.info, f.va)?.name; }
  return out;
}
const latin = (b: Uint8Array, s: number, e: number) => { let t = ""; for (let i = s; i < e; i++) t += String.fromCharCode(b[i]!); return t; };

/* ---------------- entropy ---------------- */

/** Shannon entropy in bits per byte (0..8). */
export function entropy(b: Uint8Array): number {
  if (!b.length) return 0;
  const counts = new Uint32Array(256); for (const x of b) counts[x]!++;
  let h = 0; for (const c of counts) if (c) { const p = c / b.length; h -= p * Math.log2(p); }
  return h;
}
/** Entropy of consecutive windows (for a sparkline / heat strip). */
export function entropyWindows(b: Uint8Array, window = 1024): { offset: number; entropy: number }[] {
  const w = Math.max(64, window); const out: { offset: number; entropy: number }[] = [];
  for (let o = 0; o < b.length; o += w) out.push({ offset: o, entropy: entropy(b.subarray(o, o + w)) });
  return out;
}
export interface SectionEntropy { name: string; entropy: number; size: number; hint?: string }
const PACKER_NAMES = /^(UPX\d?|\.?upx\d?|\.aspack|\.adata|\.petite|\.nsp\d|MPRESS\d|\.MPRESS\d|\.themida|\.vmp\d|\.enigma\d|PEC2|\.packed|\.?pebundle)$/i;
/** Per-section entropy with packed/encrypted-code hints (high entropy in executable sections, known packer section names). */
export function sectionEntropy(bytes: Uint8Array, info: BinaryInfo): SectionEntropy[] {
  return info.sections.filter((s) => s.fileSize > 0).map((s) => {
    const e = entropy(sectionBytes(bytes, info, s)); let hint: string | undefined;
    if (PACKER_NAMES.test(s.name)) hint = `Section name matches a known packer (${s.name})`;
    else if (s.perms.x && e > 7.2 && s.fileSize >= 512) hint = "Executable section with near-random entropy: likely packed, compressed or encrypted code";
    else if (!s.perms.x && e > 7.5 && s.fileSize >= 4096) hint = "Very high entropy: compressed or encrypted data";
    return { name: s.name, entropy: e, size: s.fileSize, hint };
  });
}

/* ---------------- hashes ---------------- */

const hexs = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
export interface BinaryHashes { sha256: string; sha1: string; md5: string; imphash?: string }
export function binaryHashes(bytes: Uint8Array, info?: BinaryInfo): BinaryHashes {
  return { sha256: hexs(sha256(bytes)), sha1: hexs(sha1(bytes)), md5: hexs(md5(bytes)), imphash: info?.format === "pe" ? imphash(info) : undefined };
}
/** Same result as binaryHashes, but hashed in 4 MB steps with `pause` awaited between them, so a page stays usable on a very large file. Undefined when aborted. */
export async function binaryHashesAsync(bytes: Uint8Array, info?: BinaryInfo, o: { signal?: AbortSignal; pause?: () => Promise<void>; step?: number } = {}): Promise<BinaryHashes | undefined> {
  const step = o.step ?? 4 * 1024 * 1024, pause = o.pause ?? (() => new Promise<void>((r) => setTimeout(r, 0)));
  const a = sha256.create(), b = sha1.create(), c = md5.create();
  for (let i = 0; i < bytes.length; i += step) {
    const part = bytes.subarray(i, i + step); for (const h of [a, b, c]) h.update(part);
    await pause(); if (o.signal?.aborted) return undefined;
  }
  return { sha256: hexs(a.digest()), sha1: hexs(b.digest()), md5: hexs(c.digest()), imphash: info?.format === "pe" ? imphash(info) : undefined };
}
/** Mandiant's import hash: md5 of "dll.function" pairs (lower-case, extension dropped) in import-table order. */
export function imphash(info: BinaryInfo): string | undefined {
  const parts = info.imports.filter((i) => i.kind !== "delay").map((i) => `${(i.library ?? "").toLowerCase().replace(/\.(dll|ocx|sys)$/, "")}.${i.name.toLowerCase()}`);
  return parts.length ? hexs(md5(new TextEncoder().encode(parts.join(",")))) : undefined;
}
