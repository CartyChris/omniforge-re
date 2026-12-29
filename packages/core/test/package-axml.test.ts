/** Android binary XML and bundle (protobuf) XML, against files assembled in package-mobile-builders.ts from the format descriptions. */
import { describe, expect, it } from "vitest";
import { ANDROID_NS, androidAttr, AxmlError, childrenOf, formatValue, parseAxml, parseProtoXml, parseTextXml, plainAttr, readStringPool, xmlToText } from "../src/analyze/package/axml";
import { Reader } from "../src/binary/bytes";
import { axml, cat, damaged, ID, protoXml, stringPool, u16, u32, utf8, type El } from "./package-mobile-builders";

const MANIFEST: El = ["manifest", { "android:versionCode": 42, "android:versionName": "1.2.3-β", package: "com.example.app" }, [
  ["uses-sdk", { "android:minSdkVersion": 24, "android:targetSdkVersion": 34 }],
  ["application", { "android:label": { ref: 0x7f0a0001 }, "android:debuggable": true, "android:allowBackup": false }, [
    ["activity", { "android:name": ".Main", "android:exported": true }],
    ["meta-data", { "android:name": "a & <b>", "android:value": "line\n\"two\"" }],
  ]],
]];

describe("string pools", () => {
  const strings = ["", "plain", "Grüße 👋", "x".repeat(200), "ü".repeat(100), "y".repeat(40_000)];
  it("reads UTF-16 and UTF-8 pools, with one- and two-unit lengths", () => {
    for (const u8 of [false, true]) {
      const list = u8 ? strings.slice(0, 5) : strings; const b = stringPool(list, u8), p = readStringPool(new Reader(b), 0, b.length);
      expect(p.count).toBe(list.length);
      expect(list.map((_, i) => p.get(i))).toEqual(list);
      expect(p.get(list.length)).toBeUndefined(); expect(p.get(-1)).toBeUndefined();
    }
  });
  it("answers undefined for an offset or a length outside the file", () => {
    const b = stringPool(["abc", "def"]); const off = b.slice(); off.set(u32(0x7ffffff0), 28); const len = b.slice(); len.set(u16(0x7000), 36);
    expect(readStringPool(new Reader(off), 0, b.length).get(0)).toBeUndefined();
    expect(readStringPool(new Reader(len), 0, b.length).get(0)).toBeUndefined();
    expect(readStringPool(new Reader(len), 0, b.length).get(1)).toBe("def");
  });
  it("stops decoding when many entries point at the same long string", () => {
    const long = stringPool(["z".repeat(32_767)], true), n = 20_000, start = 28 + n * 4;
    const b = cat(u16(1, 28), u32(start + long.length, n, 0, 0x100, start, 0), new Uint8Array(n * 4), long.subarray(32));
    const p = readStringPool(new Reader(b), 0, b.length); let chars = 0; for (let i = 0; i < n; i++) chars += p.get(i)?.length ?? 0;
    expect(chars).toBeGreaterThan(1_000_000); expect(chars).toBeLessThanOrEqual(64_000_000);
  });
});

describe("typed values", () => {
  it("prints them the way aapt does", () => {
    expect([[0, 0], [1, 0x7f0a0001], [1, 0], [2, 0x7f010002], [0x10, 0xffffffff], [0x11, 0x1f], [0x12, 0xffffffff], [0x12, 0], [4, 0x3fc00000], [0x1c, 0xff336699], [0x55, 7]].map(([t, d]) => formatValue(t!, d!)))
      .toEqual(["@null", "@0x7f0a0001", "@null", "?0x7f010002", "-1", "0x1f", "true", "false", "1.5", "#ff336699", "(type 0x55) 0x7"]);
    // 16dp = mantissa 16, radix 23p0, unit 1; 0.5 px uses radix 0p23 (mantissa 0x400000); 50% = 0.5 as a fraction
    expect(formatValue(5, 16 << 8 | 1)).toBe("16dp");
    expect(formatValue(5, 0x400000 << 8 | 3 << 4)).toBe("0.5px");
    expect(formatValue(5, (-3 << 8 | 2) >>> 0)).toBe("-3sp");
    expect(formatValue(6, 0x400000 << 8 | 3 << 4)).toBe("50%");
  });
});

describe("binary XML", () => {
  it("reads elements, attributes and values from UTF-16 and UTF-8 files", () => {
    for (const o of [{}, { utf8: true }, { attrSize: 28 }]) {
      const { root, namespaces, notes } = parseAxml(axml(MANIFEST, o));
      expect(notes).toEqual([]);
      expect(namespaces).toEqual([{ prefix: "android", uri: ANDROID_NS }]);
      expect(root.name).toBe("manifest");
      expect(plainAttr(root, "package")).toBe("com.example.app");
      expect(androidAttr(root, "versionCode")).toMatchObject({ value: "42", type: "int", data: 42, id: 0x0101021b });
      expect(androidAttr(root, "versionName")?.value).toBe("1.2.3-β");
      const app = childrenOf(root, "application")[0]!;
      expect(androidAttr(app, "label")).toMatchObject({ type: "reference", value: "@0x7f0a0001", data: 0x7f0a0001 });
      expect([androidAttr(app, "debuggable")?.value, androidAttr(app, "allowBackup")?.value]).toEqual(["true", "false"]);
      expect(app.children.map((c) => c.name)).toEqual(["activity", "meta-data"]);
    }
  });
  it("names android: attributes by resource id when the file's names are stripped", () => {
    const { root } = parseAxml(axml(MANIFEST, { stripNames: true }));
    expect(androidAttr(root, "versionCode")?.value).toBe("42");
    expect(androidAttr(childrenOf(root, "application")[0]!, "debuggable")?.value).toBe("true");
  });
  it("does not take a look-alike attribute without Android's namespace for the real one", () => {
    const { root } = parseAxml(axml(["application", { debuggable: "false", "android:debuggable": true }]));
    expect(androidAttr(root, "debuggable")?.value).toBe("true");
    expect(plainAttr(root, "debuggable")).toBe("false");
  });
  it("writes text XML that cannot be broken out of", () => {
    const text = xmlToText(parseAxml(axml(MANIFEST)));
    expect(text).toContain('<manifest xmlns:android="http://schemas.android.com/apk/res/android" android:versionCode="42" android:versionName="1.2.3-β" package="com.example.app">');
    expect(text).toContain('    <meta-data android:name="a &amp; &lt;b&gt;" android:value="line&#10;&quot;two&quot;"/>');
    expect(text.trimEnd().endsWith("</manifest>")).toBe(true);
    expect(xmlToText(parseAxml(axml(['a"><script', { 'x="1" y': "v" }, ["text & more"]])))).toMatch(/^<a___script xmlns:android="[^"]+" x__1__y="v">text &amp; more<\/a___script>$/m);
    expect(xmlToText(parseAxml(axml(MANIFEST)), 200)).toContain("<!-- the rest was left out: too long -->");
  });
  it("skips unknown chunks and keeps what was read before the damage", () => {
    const b = axml(MANIFEST); const extra = cat(b.subarray(0, 8), u16(0x0999, 8), u32(12, 0), b.subarray(8));
    expect(parseAxml(extra).root.name).toBe("manifest");
    const cut = parseAxml(b.slice(0, b.length - 60)); // inside the last nodes
    expect(cut.root.name).toBe("manifest");
    const zero = parseAxml(cat(b, u16(0x0102, 16), u32(0))); // a chunk of size 0 would loop forever
    expect(zero.notes.join()).toMatch(/damaged chunk/);
    expect(() => parseAxml(utf8("<manifest/>"))).toThrow(AxmlError);
    expect(() => parseAxml(cat(u16(3, 8), u32(8)))).toThrow(/no XML element/);
  });
  it("limits nesting", () => {
    let deep: El = ["leaf"]; for (let i = 0; i < 600; i++) deep = ["n", {}, [deep]];
    const d = parseAxml(axml(deep)); let n = 0; for (let e = d.root; e; e = e.children[0]!) n++;
    expect(n).toBe(256); expect(d.notes.join()).toMatch(/deeper than 256/); expect(xmlToText(d).length).toBeGreaterThan(1000);
  });
  it("limits attributes that overlap in a small file", () => {
    const b = axml(["a", { "android:value": 1 }]); const at = b.length - 24 - 24 - 56 + 16 + 12; // the element's attributeCount
    expect([b[at], b[at - 2]]).toEqual([1, 20]);
    const el = b.slice(at - 28, at + 28); el.set(u16(0xffff), 28);
    expect(() => parseAxml(cat(b.subarray(0, at - 28), ...new Array(4000).fill(el)))).toThrow(/too many XML elements/);
  });
});

describe("bundle XML", () => {
  it("reads the same tree from protobuf", () => {
    const root = parseProtoXml(protoXml(MANIFEST)).root;
    expect(plainAttr(root, "package")).toBe("com.example.app");
    expect(androidAttr(root, "versionCode")).toMatchObject({ value: "42", id: ID.versionCode });
    expect(childrenOf(root, "application")[0]!.children.map((c) => androidAttr(c, "name")?.value)).toEqual([".Main", "a & <b>"]);
    expect(xmlToText(parseProtoXml(protoXml(MANIFEST)))).toContain('android:versionName="1.2.3-β"');
  });
  it("refuses other data", () => { for (const bad of [utf8("<manifest/>"), new Uint8Array(0), axml(MANIFEST), new Uint8Array(50).fill(255), /* a name longer than the element around it */ cat([0x0a, 3, 0x1a, 5], utf8("abcde"))]) expect(() => parseProtoXml(bad)).toThrow(AxmlError); });
});

it("gives a tree or an AxmlError for damaged files, in bounded time", () => {
  const t = performance.now(); let trees = 0, refused = 0;
  for (const [file, parse] of [[axml(MANIFEST), parseAxml], [axml(MANIFEST, { utf8: true }), parseAxml], [protoXml(MANIFEST), parseProtoXml]] as const) {
    for (const c of damaged(file, 400)) { try { xmlToText(parse(c)); trees++; } catch (e) { expect(e).toBeInstanceOf(AxmlError); refused++; } }
  }
  expect(trees + refused).toBe(1200); expect(trees).toBeGreaterThan(100); expect(refused).toBeGreaterThan(100);
  expect(performance.now() - t).toBeLessThan(10_000);
});

describe("ordinary XML text", () => {
  const tree = (s: string) => parseTextXml(utf8(s)).root;
  it("attributes with their namespace, entities once, comments and declarations skipped", () => {
    const root = tree(`<?xml version="1.0"?><!DOCTYPE m [<!ENTITY e "boom">]><m xmlns:a="${ANDROID_NS}" a:name='x > y' b="&amp;lt;&#65;&#x42;&e;"><!-- <no/> --><k a:value="1"/><k></k></m>`);
    expect(androidAttr(root, "name")?.value).toBe("x > y"); expect(plainAttr(root, "b")).toBe("&lt;AB&e;"); expect(childrenOf(root, "k").map((k) => k.attributes.length)).toEqual([1, 0]); expect(root.children).toHaveLength(2);
    expect(() => tree("no tags")).toThrow(AxmlError);
  });
  it("text made to be slow is read in a moment", () => {
    const t = performance.now(); for (const part of ["<a ", "<!", "<a b", "<a b='", "<a \"", "a", "<!--", "<a b=\"\"", "&#1;"]) for (const head of ["", "<", "<m "]) for (const tail of ["", ">"]) try { tree(head + part.repeat(1_000_000 / part.length) + tail); } catch (e) { expect(e).toBeInstanceOf(AxmlError); }
    expect(performance.now() - t).toBeLessThan(10_000);
  });
});
