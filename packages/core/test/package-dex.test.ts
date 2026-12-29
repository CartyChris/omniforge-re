/** Dalvik executables, against files assembled in package-mobile-builders.ts from AOSP's description of the format. */
import { describe, expect, it } from "vitest";
import { addressesIn, DexError, javaName, keyShaped, parseDex, redactList, summariseDex } from "../src/analyze/package/dex";
import { cat, damaged, dex, u32, utf8, type DexSpec } from "./package-mobile-builders";

const APP: DexSpec = {
  classes: [
    { name: "com.example.app.Main", superclass: "android.app.Activity", methods: [{ name: "onCreate", flags: 1 }, { name: "decrypt", flags: 0x101 }] },
    { name: "com.example.app.net.Api", flags: 0x11 }, { name: "okhttp3.OkHttpClient" }, { name: "NoPackage", superclass: "" },
  ],
  strings: ["https://api.example.com/v1/users?id=", "wss://live.example.com/socket", "see http://docs.example.com/a.", "http://schemas.android.com/apk/res/android", "https://", "cdn.example.net", "staging-api.example.com:8443", "com.example.app", "user.id", "java.io", "readme.txt", "exampleapp://pay/", "content://media/external", "Grüße 👋 https://emoji.example.com/x", "a\0b"],
};
const sum = (...specs: DexSpec[]) => summariseDex(specs.map((s, i) => ({ name: i ? `classes${i + 1}.dex` : "classes.dex", bytes: dex(s) })));

describe("dex tables", () => {
  it("reads the header, strings, types and classes", () => {
    const d = parseDex(dex(APP));
    expect([d.version, d.types, d.methods, d.classes]).toEqual(["035", 7, 2, 4]);
    expect(Array.from({ length: d.strings }, (_, i) => d.string(i))).toEqual(expect.arrayContaining([...APP.strings!, "onCreate", "Lcom/example/app/Main;"]));
    expect([0, 1, 3].map((i) => d.classAt(i))).toEqual([
      { name: "com.example.app.Main", superclass: "android.app.Activity", accessFlags: 1 }, { name: "com.example.app.net.Api", superclass: "java.lang.Object", accessFlags: 0x11 }, { name: "NoPackage", superclass: undefined, accessFlags: 1 },
    ]);
    expect(d.nativeMethods()).toBe(1);
    expect([d.string(-1), d.string(9999), d.type(9999), d.classAt(4)]).toEqual([undefined, undefined, undefined, undefined]);
  });
  it("writes type names as Java does", () => { expect(["I", "[[J", "[Lcom/a/B$C;", "V"].map(javaName)).toEqual(["int", "long[][]", "com.a.B$C[]", "void"]); });
  it("refuses other files and tables that do not fit", () => {
    expect(() => parseDex(utf8("dex\n035\0 but short"))).toThrow(/not a dex/);
    const b = dex(APP); b.set(u32(0x7fffffff), 0x60); expect(() => parseDex(b)).toThrow(/class table/);
    const cut = dex(APP); cut.set(u32(cut.length + 5), 0x70); expect(parseDex(cut).string(0)).toBeUndefined();
    const lost = dex(APP), defs = new DataView(lost.buffer).getUint32(0x64, true); lost.set(u32(lost.length - 1), defs + 32 + 24); expect(parseDex(lost).nativeMethods()).toBe(1); // the second class's data runs off the end
    const swapped = dex(APP); swapped.set(u32(0x78563412), 0x28); expect(() => parseDex(swapped)).toThrow(/byte order/);
  });
});

describe("summary of an app's dex files", () => {
  it("adds up classes, packages, native methods and addresses over several files", () => {
    const s = sum(APP, { classes: [{ name: "com.example.app.Second" }, { name: "retrofit2.Retrofit" }], strings: ["https://api.example.com/v1/users?id=", "https://second.example.com/"] });
    expect(s.files).toEqual([{ name: "classes.dex", version: "035", classes: 4, methods: 2 }, { name: "classes2.dex", version: "035", classes: 2, methods: 0 }]);
    expect([s.classes, s.nativeMethods]).toEqual([6, 1]);
    expect(Object.fromEntries(s.packages)).toEqual({ "com.example.app": 2, "com.example.app.net": 1, okhttp3: 1, retrofit2: 1, "(no package)": 1 });
    expect(s.tree[0]).toEqual({ name: "com.example.app", classes: 3 });
    expect(s.urls.map((u) => u.value).sort()).toEqual(["http://docs.example.com/a", "https://api.example.com/v1/users?id=", "https://emoji.example.com/x", "https://second.example.com/", "wss://live.example.com/socket"]);
    expect(s.urls.find((u) => u.value.includes("second"))!.source).toBe("classes2.dex");
    expect(s.hosts.map((h) => h.value).sort()).toEqual(["cdn.example.net", "staging-api.example.com:8443"]);
    expect(s.deepLinks).toEqual([{ value: "exampleapp://pay/", source: "classes.dex" }]);
  });
  it("estimates renamed code from the share of one- and two-letter class names", () => {
    const many = (f: (i: number) => string) => ({ classes: Array.from({ length: 100 }, (_, i) => ({ name: f(i) })) });
    const renamed = sum(many((i) => (i < 60 ? `a.b${i}.${String.fromCharCode(97 + (i % 26))}` : `com.example.Screen${i}`))).obfuscation;
    expect(renamed).toMatchObject({ shortNames: 60, classes: 100, share: 0.6, likely: true });
    expect(sum(many((i) => `com.example.Screen${i}`)).obfuscation.likely).toBe(false);
    expect(sum({ classes: [{ name: "a.a" }, { name: "a.b" }] }).obfuscation).toMatchObject({ share: 1, likely: false }); // too few classes to say
    expect(sum({ classes: [{ name: "com.a.R$id" }, { name: "com.a.R" }] }).obfuscation.classes).toBe(0); // generated, never renamed evidence
  });
  it("turns an unreadable file into a note and reads the others", () => {
    const s = summariseDex([{ name: "classes.dex", bytes: utf8("garbage") }, { name: "classes2.dex", bytes: dex(APP) }]);
    expect(s.notes).toEqual(["classes.dex could not be read: not a dex file."]); expect(s.classes).toBe(4);
  });
  it("stops scanning when a small file lists one long string many times", () => {
    const n = 300_000, head = 0x70 + n * 4, body = utf8("x".repeat(19_990));
    const b = cat(utf8("dex\n035\0"), new Uint8Array(24), u32(0, 0x70, 0x12345678, 0, 0, 0, n, 0x70, ...new Array(12).fill(0)), new Uint8Array(new Uint32Array(n).fill(head).buffer), [1], body, [0]);
    let looked = 0; const t = performance.now(); for (const _ of parseDex(b).stringsWhere((_b, from, to) => { looked += to - from; return false; })) void _;
    expect(looked).toBeGreaterThan(100_000_000); expect(looked).toBeLessThanOrEqual(128_000_000); expect(performance.now() - t).toBeLessThan(8000);
  });
  it("counts native methods up to a limit when classes share one huge member list", () => {
    const b = dex({ classes: Array.from({ length: 200 }, (_, i) => ({ name: `a.B${i}` })) }), defs = new DataView(b.buffer).getUint32(0x64, true), members = 100_000;
    const list = cat([0, 0, 0xa0, 0x8d, 0x06, 0], new Uint8Array(members * 4).map((_, i) => [0, 0x80, 0x02, 0][i % 4]!)); // no fields, 100,000 direct native methods
    const c = cat(b, list); for (let i = 0; i < 200; i++) c.set(u32(b.length), defs + i * 32 + 24);
    expect(parseDex(c).nativeMethods()).toBe(5_000_000); // 200 classes would make 20 million
  });
  it("reads a 30 MB file quickly", () => {
    const base = dex({ classes: Array.from({ length: 20_000 }, (_, i) => ({ name: `com.big.p${i % 300}.Class${i}` })), strings: Array.from({ length: 80_000 }, (_, i) => `some.message ${i}`) });
    const b = cat(base, new Uint8Array(30_000_000 - base.length)); const t = performance.now(); const s = summariseDex([{ name: "classes.dex", bytes: b }]);
    expect(s.classes).toBe(20_000); expect(s.packages.size).toBe(300); expect(performance.now() - t).toBeLessThan(3000);
  });
});

describe("strings in compiled code", () => {
  it("cuts the sentence around an address, in linear time", () => {
    expect(addressesIn("(see https://a.example.com/x?y=1). app://go; file:///etc http://schemas.android.com/x")).toEqual({ urls: ["https://a.example.com/x?y=1"], links: ["app://go"] });
    const t = performance.now(); addressesIn(`x://${")".repeat(1990)}a `.repeat(5000)); expect(performance.now() - t).toBeLessThan(2000);
  });
  it("picks key-shaped strings by length and characters", () => {
    const key = (s: string) => { const b = utf8(s); return keyShaped(b, 0, b.length); };
    expect(["a1".repeat(10), "a1".repeat(200), "-----BEGIN PRIVATE KEY-----\nMIIE\n"].map(key)).toEqual([true, true, true]);
    expect(["a1".repeat(9), "a1".repeat(201), "-".repeat(4001), "Lcom/example/Class123456789;", "abcdefghijklmnopqrstuvwxyz", "a1 a1 a1 a1 a1 a1 a1 a1"].map(key)).toEqual([false, false, false, false, false, false]);
  });
  it("keeps a list's length when a secret spans lines", () => { const l = ["-----BEGIN PRIVATE KEY-----", "MIIEvQIBADANBgkqhkiG9w0", "-----END PRIVATE KEY-----", "https://u:passw0rd@x.example.com/"]; const r = redactList(l); expect(r).toHaveLength(4); expect(r.join()).not.toContain("passw0rd"); });
});

it("gives a file or a DexError for damaged input, in bounded time", () => {
  const t = performance.now(); let read = 0, refused = 0; const good = dex(APP);
  for (const c of damaged(good, 800)) { try { parseDex(c); read++; } catch (e) { expect(e).toBeInstanceOf(DexError); refused++; } expect(() => summariseDex([{ name: "classes.dex", bytes: c }])).not.toThrow(); }
  expect(read).toBeGreaterThan(200); expect(refused).toBeGreaterThan(100); expect(performance.now() - t).toBeLessThan(10_000);
});
