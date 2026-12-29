/** Signatures as they are read (never verified): real openssl, jarsigner and ld64.lld output, and blobs assembled from cs_blobs.h. */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DerError, readApkSigning, readCertificate, readCms, readCodeSignature, readMachO } from "../src/analyze/package/codesign";
import { readPlist } from "../src/analyze/package/bplist";
import { be32, cat, damaged, entry, fatMacho, macho, signApk, superBlob, u64, utf8, zip } from "./package-mobile-builders";
import { CMS_DETACHED, DEBUG_CERT, JAR_SIGNATURE, PROFILE_BER, PROFILE_DER } from "./package-mobile-certs";

const fixture = (f: string) => new Uint8Array(fs.readFileSync(path.join(__dirname, "fixtures/binary", f)));
const plist = (body: string) => `<?xml version="1.0"?><plist version="1.0"><dict>${body}</dict></plist>`;

describe("certificates", () => {
  it("reads subject, issuer and both date formats", () => {
    expect(readCertificate(DEBUG_CERT)).toEqual({ subject: "CN=Android Debug, O=Android, C=US", issuer: "CN=Android Debug, O=Android, C=US", validFrom: "2026-12-29T13:49:58Z", validTo: "2056-12-21T13:49:58Z", names: { CN: "Android Debug", O: "Android", C: "US" } });
  });
  it("opens signed envelopes: attached, streamed in pieces, detached", () => {
    for (const cms of [PROFILE_DER, PROFILE_BER]) {
      const { certificates, content } = readCms(cms);
      expect(readPlist(content!)).toMatchObject({ TeamName: "Example GmbH", ExpirationDate: "2025-06-01T10:00:00Z" });
      expect(certificates.map((c) => c.names.CN).sort()).toEqual(["Apple Distribution: Exämple GmbH (ABCDE12345)", "Example Root CA"]);
      expect(JSON.stringify(certificates)).not.toContain("person@example.com"); // the certificate has it; it is nobody's business
    }
    expect(readCms(CMS_DETACHED).content).toBeUndefined(); expect(readCms(CMS_DETACHED).certificates).toHaveLength(2);
  });
  it("refuses what is not one", () => {
    for (const bad of [new Uint8Array(0), utf8("hello world"), new Uint8Array([0x30, 0x84, 0xff, 0xff, 0xff, 0xff]), new Uint8Array(400_000).fill(0x30).map((x, i) => (i % 2 ? 0x80 : x)) /* 200,000 levels deep */]) {
      expect(() => readCertificate(bad)).toThrow(DerError); expect(() => readCms(bad)).toThrow(DerError);
    }
    expect(() => readCertificate(new Uint8Array([0x30, 3, 0x30, 0x7f, 0, 0, 0, 0]))).toThrow(/ends early/); // a part longer than the whole
    expect(() => readCertificate(new Uint8Array([0x30, 0x85, 0, 0, 0, 0, 1, 0]))).toThrow(/invalid length/);
  });
});

describe("Mach-O", () => {
  it("reads a linker-signed file from ld64.lld and a universal one", () => {
    const [m] = readMachO(fixture("hello-arm64.macho"));
    expect(m).toMatchObject({ arch: "arm64", libraries: ["/usr/lib/libSystem.B.dylib"], encrypted: false, platform: "macOS", minOs: "11.0" });
    expect(m!.signature).toEqual({ identifier: "hello-arm64.macho", adHoc: true, hardenedRuntime: false, libraryValidation: false, derOnly: false, notes: [] });
    expect(new TextDecoder().decode(m!.section("__TEXT,__cstring")).split("\0")).toContain("Hello from an OmniForge Mach-O fixture");
    expect(readMachO(fixture("hello-universal.macho")).map((s) => s.arch)).toEqual(["x86_64", "arm64"]); // in the order lipo wrote them
    expect(readMachO(fixture("hello-x86_64.elf"))).toEqual([]);
  });
  it("reads identifier, team, flags, entitlements and signer", () => {
    const file = macho({ dylibs: ["@rpath/Alamofire.framework/Alamofire"], encrypted: true, sections: { __objc_classname: "Foo\0Bar\0" }, sign: { identifier: "com.example.app", team: "ABCDE12345", flags: 0x12000, entitlements: plist("<key>get-task-allow</key><true/>"), der: true, cms: CMS_DETACHED } });
    for (const bytes of [file, fatMacho([0x0100000c, file])]) {
      const [m] = readMachO(bytes);
      expect(m).toMatchObject({ libraries: ["@rpath/Alamofire.framework/Alamofire"], encrypted: true, platform: "iOS", minOs: "15.0", sdk: "18.0" });
      expect(new TextDecoder().decode(m!.section("__TEXT,__objc_classname"))).toBe("Foo\0Bar\0"); expect(m!.section("__TEXT,__nope")).toBeUndefined();
      expect(m!.signature).toMatchObject({ identifier: "com.example.app", teamId: "ABCDE12345", hardenedRuntime: true, libraryValidation: true, adHoc: false, derOnly: false, entitlements: { "get-task-allow": true } });
      expect(m!.signature!.certificate!.subject).toBe("CN=Apple Distribution: Exämple GmbH (ABCDE12345), OU=ABCDE12345, O=Exämple GmbH, C=DE"); // the leaf, not the CA
    }
  });
  it("leaves out sections, signatures and slices that a cut-off file no longer holds", () => {
    const file = macho({ sections: { __cstring: "abc" }, sign: { identifier: "a" } }), cut = file.slice(0, file.length - 4);
    expect(readMachO(file)[0]!.signature).toBeDefined(); expect(readMachO(cut)[0]!.signature).toBeUndefined();
    const less = readMachO(macho({ sections: { __cstring: "abcdef" } }).slice(0, -2))[0]!; expect(less.arch).toBe("arm64"); expect(less.section("__TEXT,__cstring")).toBeUndefined();
    expect(readMachO(fatMacho([12, file], [0x0100000c, file]).slice(0, -4))).toHaveLength(1);
  });
  it("says when entitlements are only there in DER form, and when a blob is damaged", () => {
    expect(readCodeSignature(superBlob({ identifier: "a", der: true }))).toEqual({ identifier: "a", adHoc: false, hardenedRuntime: false, libraryValidation: false, derOnly: true, notes: [] });
    expect(readCodeSignature(superBlob({ identifier: "a", entitlements: "not a plist" }))!.notes).toEqual(["Part of the code signature could not be read."]);
    expect(readCodeSignature(cat(be32(0xfade0cc0, 20, 0xffffffff), be32(0, 12)))).toMatchObject({ adHoc: false });
    expect(readCodeSignature(utf8("nothing like that"))).toBeUndefined();
  });
});

describe("APK signing", () => {
  const apk = zip({ "AndroidManifest.xml": "x", "META-INF/CERT.EC": JAR_SIGNATURE, "META-INF/BAD.RSA": "junk" });
  const entries = [entry("META-INF/CERT.EC", JAR_SIGNATURE), entry("META-INF/BAD.RSA", "junk"), entry("assets/x.RSA", JAR_SIGNATURE)];
  it("finds v1, v2, v3 and v3.1 with the signer's certificate", () => {
    const s = readApkSigning(signApk(apk, { 0x7109871a: DEBUG_CERT, 0xf05368c0: DEBUG_CERT, 0x1b93ad61: utf8("not a certificate") }, { 0x2146444e: new Uint8Array(8) }), entries);
    expect(s.signing.map((x) => [x.scheme, x.subject, x.source])).toEqual([
      ["JAR signature (v1)", "CN=Release Key, O=Example, C=DE", "META-INF/CERT.EC"], ["JAR signature (v1)", undefined, "META-INF/BAD.RSA"],
      ["APK Signature Scheme v2", "CN=Android Debug, O=Android, C=US", "APK Signing Block"], ["APK Signature Scheme v3", "CN=Android Debug, O=Android, C=US", "APK Signing Block"], ["APK Signature Scheme v3.1", undefined, "APK Signing Block"],
    ]);
    expect(s.signing[0]).toMatchObject({ validFrom: "2026-12-29T13:49:59Z", validTo: "2051-08-20T13:49:59Z", verified: false });
    expect(s.signing.every((x) => x.verified === false)).toBe(true);
    expect(s.notes).toHaveLength(2); expect(s.playStamp).toBe(true);
  });
  it("finds no block in an unsigned APK, or one whose sizes do not agree", () => {
    expect(readApkSigning(apk, []).signing).toEqual([]); expect(readApkSigning(undefined, []).signing).toEqual([]);
    const ok = signApk(apk, { 0x7109871a: DEBUG_CERT }); expect(readApkSigning(ok, []).signing).toHaveLength(1);
    const at = Buffer.from(ok).indexOf("APK Sig Block 42"); for (const v of [0, 23, 9_000_000, 2 ** 52]) { const c = ok.slice(); c.set(u64(v), at - 8); expect(readApkSigning(c, []).signing).toEqual([]); }
    const size = Number(new DataView(ok.buffer).getBigUint64(at - 8, true)), head = at + 16 - size - 8, first = ok.slice(), pair = ok.slice();
    first.set(u64(size + 1), head); expect(readApkSigning(first, []).signing).toEqual([]); // the block states its size twice
    pair.set(u64(5000), head + 8); expect(readApkSigning(pair, []).signing).toEqual([]); // a pair longer than the block
  });
});

it("never throws from the file readers and never hangs on damaged input", () => {
  const t = performance.now(); const file = macho({ dylibs: ["a.dylib"], sections: { __cstring: "x" }, sign: { identifier: "i", team: "T", entitlements: plist("<key>a</key><true/>"), cms: PROFILE_BER } });
  for (const c of damaged(fatMacho([12, file], [0x0100000c, file]), 600)) expect(() => { for (const m of readMachO(c)) m.section("__TEXT,__cstring"); }).not.toThrow();
  for (const c of damaged(signApk(zip({ a: "b" }), { 0x7109871a: DEBUG_CERT }), 600)) expect(() => readApkSigning(c, [entry("META-INF/A.RSA", c)])).not.toThrow();
  for (const cms of [PROFILE_BER, PROFILE_DER]) for (const c of damaged(cms, 600)) { try { readCms(c); } catch (e) { expect(e).toBeInstanceOf(DerError); } }
  expect(performance.now() - t).toBeLessThan(10_000);
});
