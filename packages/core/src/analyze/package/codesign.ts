/**
 * Who signed a package, as the package itself says: Apple code signatures inside Mach-O files, CMS envelopes (provisioning profiles,
 * JAR signatures) and the APK Signing Block. Everything here is READ, NOT VERIFIED: no hash or signature is checked, so a tampered
 * package can name any signer. Layouts: Apple's cs_blobs.h, RFC 5280 / 5652 and AOSP's "APK Signature Scheme" pages.
 */
import { Reader } from "../../binary/bytes.js";
import { machoMagic } from "../../binary/macho.js";
import type { ArchiveEntry } from "../archive.js";
import { isDict, readPlist, type PlistDict } from "./bplist.js";
import type { PackageSigning } from "./types.js";

export class DerError extends Error { constructor(message: string) { super(message); this.name = "DerError"; } }

/* ---------------- DER, just enough to walk certificates ---------------- */

interface Der { /** Whole first byte: class, constructed bit and tag. */ id: number; start: number; /** Content. */ from: number; to: number; /** Offset after this value. */ end: number }
const MAX_DER_DEPTH = 32;
const MAX_DER_CHILDREN = 10_000;

/** Read one value at `off`. Indefinite lengths are allowed too: CMS made in streaming mode (codesign, openssl -stream) uses them. */
function der(b: Uint8Array, off: number, limit: number, depth = 0): Der {
  if (off + 2 > limit) throw new DerError("certificate data ends early");
  const id = b[off]!; let p = off + 1; if ((id & 0x1f) === 0x1f) throw new DerError("certificate data uses an unknown tag");
  const l = b[p++]!; let n = l;
  if (l === 0x80) {
    if (!(id & 0x20) || depth > MAX_DER_DEPTH) throw new DerError("certificate data is nested wrongly");
    let q = p; for (let i = 0; i <= MAX_DER_CHILDREN; i++) { if (b[q] === 0 && b[q + 1] === 0 && q + 2 <= limit) return { id, start: off, from: p, to: q, end: q + 2 }; q = der(b, q, limit, depth + 1).end; }
    throw new DerError("certificate data has too many parts");
  }
  if (l & 0x80) { const k = l & 0x7f; if (k > 4 || p + k > limit) throw new DerError("certificate data has an invalid length"); n = 0; for (let i = 0; i < k; i++) n = n * 256 + b[p++]!; }
  if (p + n > limit) throw new DerError("certificate data ends early");
  return { id, start: off, from: p, to: p + n, end: p + n };
}
function kids(b: Uint8Array, d: Der): Der[] { const out: Der[] = []; for (let p = d.from; p < d.to; ) { const c = der(b, p, d.to); if (out.push(c) > MAX_DER_CHILDREN) throw new DerError("certificate data has too many parts"); p = c.end; } return out; }
const expect = (d: Der | undefined, id: number): Der => { if (!d || d.id !== id) throw new DerError("certificate data has an unexpected shape"); return d; };
const oid = (b: Uint8Array, d: Der) => { const out: number[] = []; let v = 0; for (let i = d.from; i < Math.min(d.to, d.from + 64); i++) { v = v * 128 + (b[i]! & 0x7f); if (b[i]! & 0x80) continue; if (!out.length) { const a = Math.min(2, Math.floor(v / 40)); out.push(a, v - a * 40); } else out.push(v); v = 0; } return out.join("."); };
const derText = (b: Uint8Array, d: Der) => new TextDecoder(d.id === 0x1e ? "utf-16be" : d.id === 0x14 ? "latin1" : "utf-8").decode(b.subarray(d.from, Math.min(d.to, d.from + 1000))).replace(/[\u0000-\u001f\u007f]+/g, " ").trim();

export interface CertificateInfo { subject: string; issuer: string; validFrom?: string; validTo?: string; /** Single parts of the subject: CN, O, OU, C, L, ST, UID. */ names: Record<string, string> }
/** E-mail addresses are left out on purpose: they identify a person and add nothing about the package. */
const NAME_OIDS: Record<string, string> = { "2.5.4.3": "CN", "2.5.4.10": "O", "2.5.4.11": "OU", "2.5.4.7": "L", "2.5.4.8": "ST", "2.5.4.6": "C", "0.9.2342.19200300.100.1.1": "UID" };

/** Read an X.509 certificate's subject, issuer and dates. Throws DerError when it is not one. */
export function readCertificate(b: Uint8Array): CertificateInfo {
  const tbs = expect(kids(b, expect(der(b, 0, b.length), 0x30))[0], 0x30);
  const f = kids(b, tbs); if (f[0]?.id === 0xa0) f.shift(); // version, absent in v1 certificates
  const name = (d: Der | undefined): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const set of kids(b, expect(d, 0x30))) for (const pair of kids(b, set)) { const [k, v] = kids(b, pair), key = k && NAME_OIDS[oid(b, k)]; if (key && v && !out[key]) out[key] = derText(b, v); }
    return out;
  };
  const time = (d: Der | undefined): string | undefined => {
    if (!d) return undefined;
    const m = /^(\d{2}|\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)?Z$/.exec(derText(b, d)); if (!m || (m[1]!.length === 4) !== (d.id === 0x18)) return undefined;
    const y = m[1]!.length === 4 ? m[1]! : `${Number(m[1]) >= 50 ? 19 : 20}${m[1]}`;
    return `${y}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6] ?? "00"}Z`;
  };
  const print = (n: Record<string, string>) => ["CN", "OU", "O", "L", "ST", "C"].filter((k) => n[k]).map((k) => `${k}=${n[k]}`).join(", ");
  const issuer = name(f[2]), [from, to] = kids(b, expect(f[3], 0x30)), subject = name(f[4]);
  return { subject: print(subject), issuer: print(issuer), validFrom: time(from), validTo: time(to), names: subject };
}

/** The signer's certificate among several: the one that did not issue another. */
const leaf = (list: CertificateInfo[]) => list.find((c) => c.subject && !list.some((o) => o !== c && o.issuer === c.subject)) ?? list[0];

/** Open a CMS / PKCS#7 signed envelope: the certificates in it and the content it wraps, if it is not detached. */
export function readCms(b: Uint8Array): { certificates: CertificateInfo[]; content?: Uint8Array } {
  const [type, wrapped] = kids(b, expect(der(b, 0, b.length), 0x30));
  if (oid(b, expect(type, 0x06)) !== "1.2.840.113549.1.7.2") throw new DerError("not signed data");
  const parts = kids(b, expect(kids(b, expect(wrapped, 0xa0))[0], 0x30)), certificates: CertificateInfo[] = [];
  for (const c of parts.filter((p) => p.id === 0xa0).slice(0, 1).flatMap((p) => kids(b, p)).slice(0, 50)) { try { certificates.push(readCertificate(b.subarray(c.start, c.end))); } catch { /* another kind of certificate */ } }
  const inner = kids(b, expect(parts[2], 0x30))[1]; if (!inner) return { certificates };
  const octets = kids(b, inner)[0]; if (!octets) return { certificates };
  if (octets.id === 0x04) return { certificates, content: b.subarray(octets.from, octets.to) };
  const chunks = octets.id === 0x24 ? kids(b, octets).filter((c) => c.id === 0x04) : [], out = new Uint8Array(chunks.reduce((n, c) => n + c.to - c.from, 0)); // streamed content comes in pieces
  let at = 0; for (const c of chunks) { out.set(b.subarray(c.from, c.to), at); at += c.to - c.from; }
  return { certificates, content: out };
}

/* ---------------- Mach-O ---------------- */

export interface CodeSignature {
  identifier?: string; teamId?: string; hardenedRuntime: boolean; adHoc: boolean; libraryValidation: boolean;
  entitlements?: PlistDict; /** Entitlements that are only there in DER form, which is not decoded here. */ derOnly: boolean;
  certificate?: CertificateInfo; notes: string[];
}
export interface MachOSlice {
  arch: string; /** Linked libraries, as the load commands name them. */ libraries: string[];
  /** FairPlay: the code and its strings are ciphertext. */ encrypted: boolean;
  platform?: string; minOs?: string; sdk?: string;
  /** Bytes of a section such as "__TEXT,__objc_classname". */ section(name: string): Uint8Array | undefined;
  signature?: CodeSignature;
}
const CPU: Record<number, string> = { 7: "i386", 0x01000007: "x86_64", 12: "armv7", 0x0100000c: "arm64", 0x0200000c: "arm64_32" };
const PLATFORM: Record<number, string> = { 1: "macOS", 2: "iOS", 3: "tvOS", 4: "watchOS", 6: "Mac Catalyst", 7: "iOS simulator", 8: "tvOS simulator", 9: "watchOS simulator", 11: "visionOS", 12: "visionOS simulator" };
const version = (v: number) => `${v >>> 16}.${v >>> 8 & 255}${v & 255 ? `.${v & 255}` : ""}`;

/** Load commands of every architecture in a Mach-O file. Unlike binary/macho.ts this skips the symbol table, so a 200 MB app is quick. */
export function readMachO(b: Uint8Array): MachOSlice[] {
  const kind = machoMagic(b); if (!kind) return [];
  if (kind === "thin") { const s = thin(b); return s ? [s] : []; }
  const r = new Reader(b, false), wide = r.u32(0) === 0xcafebabf, out: MachOSlice[] = [];
  for (let i = 0, n = r.u32(4); i < n; i++) {
    const at = 8 + i * (wide ? 32 : 20); if (!r.has(at, wide ? 32 : 20)) break;
    const off = wide ? r.u64(at + 8) : r.u32(at + 8), size = wide ? r.u64(at + 16) : r.u32(at + 12);
    if (!r.has(off, size) || machoMagic(b.subarray(off, off + size)) !== "thin") continue;
    const s = thin(b.subarray(off, off + size)); if (s) out.push(s);
  }
  return out;
}

function thin(b: Uint8Array): MachOSlice | undefined {
  const le = b[0] === 0xce || b[0] === 0xcf, wide = (le ? b[0] : b[3]) === 0xcf, r = new Reader(b, le), sections = new Map<string, [number, number]>();
  if (!r.has(0, 32)) return undefined;
  const cpu = r.u32(4), out: MachOSlice = { arch: cpu === 0x0100000c && (r.u32(8) & 0xff) === 2 ? "arm64e" : CPU[cpu] ?? `cpu ${cpu}`, libraries: [], encrypted: false, section: (name) => { const s = sections.get(name); return s && r.has(s[0], s[1]) ? b.subarray(s[0], s[0] + s[1]) : undefined; } };
  for (let i = 0, o = wide ? 32 : 28, n = Math.min(r.u32(16), 4096); i < n && r.has(o, 8); i++) {
    const cmd = r.u32(o), size = r.u32(o + 4); if (size < 8) break;
    try {
      if (cmd === 0x19 || cmd === 0x1) {
        const big = cmd === 0x19, count = Math.min(r.u32(o + (big ? 64 : 48)), 512);
        for (let j = 0, s = o + (big ? 72 : 56); j < count; j++, s += big ? 80 : 68) sections.set(`${r.fixed(s + 16, 16)},${r.fixed(s, 16)}`, [r.u32(s + (big ? 48 : 40)), big ? r.u64(s + 40) : r.u32(s + 36)]);
      }
      else if ([0xc, 0x20, 0x80000018, 0x8000001f, 0x80000023].includes(cmd)) { const at = r.u32(o + 8); if (at < size) out.libraries.push(r.cstr(o + at, size - at)); }
      else if (cmd === 0x21 || cmd === 0x2c) out.encrypted ||= r.u32(o + 16) !== 0;
      else if (cmd === 0x32) { out.platform = PLATFORM[r.u32(o + 8)]; out.minOs = version(r.u32(o + 12)); out.sdk = version(r.u32(o + 16)); }
      else if (cmd === 0x24 || cmd === 0x25) { out.platform = cmd === 0x24 ? "macOS" : "iOS"; out.minOs = version(r.u32(o + 8)); out.sdk = version(r.u32(o + 12)); }
      else if (cmd === 0x1d) { const at = r.u32(o + 8), len = r.u32(o + 12); if (r.has(at, len)) out.signature = readCodeSignature(b.subarray(at, at + len)); }
    } catch { /* a load command that points outside the file */ }
    o += size;
  }
  return out;
}

const FLAG_ADHOC = 0x2, FLAG_LIBRARY_VALIDATION = 0x2000, FLAG_RUNTIME = 0x10000;
/** The embedded signature (LC_CODE_SIGNATURE): a big-endian index of blobs. */
export function readCodeSignature(b: Uint8Array): CodeSignature | undefined {
  const r = new Reader(b, false); if (!r.has(0, 12) || r.u32(0) !== 0xfade0cc0) return undefined;
  const out: CodeSignature = { hardenedRuntime: false, adHoc: false, libraryValidation: false, derOnly: false, notes: [] }; let der = false, directory = false;
  for (let i = 0, n = Math.min(r.u32(8), 64); i < n; i++) {
    try {
      const at = r.u32(12 + i * 8 + 4), magic = r.u32(at), len = r.u32(at + 4), blob = r.slice(at, len), c = new Reader(blob, false);
      if (magic === 0xfade0c02 && !directory) { // the first CodeDirectory; later ones repeat it with other hashes
        directory = true; const ver = c.u32(8), flags = c.u32(12);
        out.identifier = c.cstr(c.u32(20), 512) || undefined;
        if (ver >= 0x20200) { const t = c.u32(48); if (t) out.teamId = c.cstr(t, 64) || undefined; }
        out.adHoc = (flags & FLAG_ADHOC) !== 0; out.hardenedRuntime = (flags & FLAG_RUNTIME) !== 0; out.libraryValidation = (flags & FLAG_LIBRARY_VALIDATION) !== 0;
      }
      else if (magic === 0xfade7171) { const p = readPlist(blob.subarray(8)); if (isDict(p)) out.entitlements = p; }
      else if (magic === 0xfade7172) der = true;
      else if (magic === 0xfade0b01 && len > 8) out.certificate = leaf(readCms(blob.subarray(8)).certificates);
    } catch { if (!out.notes.length) out.notes.push("Part of the code signature could not be read."); }
  }
  out.derOnly = der && !out.entitlements;
  return out;
}

/* ---------------- APK ---------------- */

const APK_MAGIC = "APK Sig Block 42";
const SCHEMES: [id: number, name: string][] = [[0x7109871a, "APK Signature Scheme v2"], [0xf05368c0, "APK Signature Scheme v3"], [0x1b93ad61, "APK Signature Scheme v3.1"]];
const signed = (scheme: string, source: string, c?: CertificateInfo): PackageSigning => ({ scheme, ...(c ? { subject: c.subject, issuer: c.issuer, validFrom: c.validFrom, validTo: c.validTo } : {}), verified: false, source });

/** The ID → value pairs of the APK Signing Block, which sits right before the ZIP's central directory. */
function signingBlock(b: Uint8Array): Map<number, Uint8Array> | undefined {
  const r = new Reader(b); let end = -1;
  for (let p = b.length - 22; p >= 0 && p >= b.length - 22 - 0xffff; p--) if (b[p] === 0x50 && r.u32(p) === 0x06054b50) { end = p; break; }
  if (end < 0) return undefined;
  const cd = r.u32(end + 16); if (cd < 32 || cd > end || new TextDecoder("latin1").decode(b.subarray(cd - 16, cd)) !== APK_MAGIC) return undefined;
  const size = r.u64(cd - 24), from = cd - size - 8; if (size < 24 || from < 0 || r.u64(from) !== size) return undefined;
  const out = new Map<number, Uint8Array>();
  for (let p = from + 8; p + 12 <= cd - 24 && out.size < 100; ) { const len = r.u64(p); if (len < 4 || p + 8 + len > cd - 24) break; out.set(r.u32(p + 8), b.subarray(p + 12, p + 8 + len)); p += 8 + len; }
  return out;
}
/** Bytes behind a 32-bit length. */
const lengthPrefixed = (b: Uint8Array): Uint8Array => { const r = new Reader(b); return r.slice(4, r.u32(0)); };

/** Signatures of an APK (schemes v1 to v3.1), or of a JAR or AAB (v1). `bytes` is the whole file, `entries` its unpacked files. */
export function readApkSigning(bytes: Uint8Array | undefined, entries: ArchiveEntry[]): { signing: PackageSigning[]; notes: string[]; /** Uploaded to and changed by Google Play. */ playStamp: boolean } {
  const signing: PackageSigning[] = [], notes: string[] = [];
  const block = bytes && signingBlock(bytes);
  for (const e of entries) {
    if (signing.length >= 10 || !/^META-INF\/[^/]+\.(?:RSA|DSA|EC)$/i.test(e.path)) continue;
    try { signing.push(signed("JAR signature (v1)", e.path, leaf(readCms(e.data).certificates))); }
    catch { signing.push(signed("JAR signature (v1)", e.path)); notes.push(`The certificate in ${e.path} could not be read.`); }
  }
  for (const [id, scheme] of SCHEMES) {
    const v = block?.get(id); if (!v) continue;
    try { // signers → first signer → signed data → digests, then certificates → the first is the signer's own
      const data = lengthPrefixed(lengthPrefixed(lengthPrefixed(v))), digests = lengthPrefixed(data);
      signing.push(signed(scheme, "APK Signing Block", readCertificate(lengthPrefixed(lengthPrefixed(data.subarray(4 + digests.length))))));
    } catch { signing.push(signed(scheme, "APK Signing Block")); notes.push(`The certificate of ${scheme} could not be read.`); }
  }
  return { signing, notes, playStamp: !!block?.has(0x2146444e) };
}
