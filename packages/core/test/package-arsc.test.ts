/** resources.arsc, against tables assembled in package-mobile-builders.ts from ResourceTypes.h. */
import { describe, expect, it } from "vitest";
import { ArscError, parseArsc } from "../src/analyze/package/arsc";
import { arsc, cat, damaged, stringPool, u16, u32, utf8, type ResType } from "./package-mobile-builders";

const TYPES = (layout?: ResType["layout"]): ResType[] => [
  { name: "string", layout, keys: ["app_name", "api_base", "alias", "missing_in_default", "loop"], configs: { de: ["Beispiel", null, null, "nur Deutsch", null], "": ["Example", "https://api.example.com/v1", { ref: 0x7f010000 }, null, { ref: 0x7f010004 }], "pt-BR": ["Exemplo", null, null, null, null] } },
  { name: "xml", keys: ["network_security_config"], configs: { "": ["res/xml/network_security_config.xml"] } },
  { name: "bool", keys: ["on"], configs: { dpi480: [false], "": [true] } },
  { name: "style", keys: ["Theme"], configs: { "": [{ style: true }] } },
];

describe("resource table", () => {
  it("resolves references in every entry layout, preferring the default configuration", () => {
    for (const layout of [undefined, "sparse", "offset16", "compact"] as const) {
      const t = parseArsc(arsc(TYPES(layout)));
      expect(t.notes, layout).toEqual([]);
      expect(t.packages.map((p) => [p.id, p.name])).toEqual([[0x7f, "com.example.app"]]);
      expect(t.resolve(0x7f010000), layout).toBe("Example");
      expect(t.resolve(0x7f010002)).toBe("Example"); // through a reference
      expect(t.entry(0x7f010002)).toMatchObject({ name: "string/alias", type: "reference", ref: 0x7f010000 });
      expect(t.resolve(0x7f020000)).toBe("res/xml/network_security_config.xml");
      expect(t.entry(0x7f030000)).toMatchObject({ name: "bool/on", type: "boolean", value: "true", config: "" });
      expect(t.entry(0x7f010003)).toMatchObject({ value: "nur Deutsch", config: "de" }); // only a translation has it
      expect([...t.strings()]).toEqual([{ name: "string/app_name", value: "Example" }, { name: "string/api_base", value: "https://api.example.com/v1" }]);
      expect(t.locales).toEqual(["de", "pt-BR"]);
    }
  });
  it("gives nothing for styles, unknown ids and references that go round in circles", () => {
    const t = parseArsc(arsc(TYPES()));
    expect(t.entry(0x7f040000)).toMatchObject({ name: "style/Theme", type: "unknown" });
    for (const id of [0x7f040000, 0x7f010004, 0x7f010099, 0x7f090000, 0x01010001, 0]) expect(t.resolve(id)).toBeUndefined();
  });
  it("reads packed three-letter locales and split packages that number their types higher", () => {
    const t = parseArsc(arsc([{ name: "string", keys: ["a"], configs: { "fil-419": ["x"], "": ["y"] } }], { typeOffset: 8 }));
    expect(t.locales).toEqual(["fil-419"]);
    expect(t.entry(0x7f090000)).toMatchObject({ name: "string/a", value: "y" });
  });
  it("caps the listing", () => { expect([...parseArsc(arsc([{ name: "string", keys: Array.from({ length: 50 }, (_, i) => `k${i}`), configs: { "": Array.from({ length: 50 }, (_, i) => `v${i}`) } }])).strings(10)]).toHaveLength(10); });
  it("does not read an entry from the chunk after its own", () => {
    const b = arsc(TYPES("compact")), [c, next] = ["", "pt-BR"].map((x) => parseArsc(b).packages[0]!.chunks.get(1)!.find((k) => k.config === x)!) as [any, any];
    b.set(u32(next.entries - c.entries), c.off); // app_name now points at the Portuguese entry
    expect(parseArsc(b).entry(0x7f010000)).toMatchObject({ value: "Beispiel", config: "de" }); // the next configuration that has it
  });
  it("reports damage instead of looping or failing", () => {
    const b = arsc(TYPES()); const broken = cat(b, u16(0x0200, 288), u32(0)); // a chunk of size 0 would loop forever
    expect(parseArsc(broken).notes.join()).toMatch(/damaged chunk/);
    expect(() => parseArsc(utf8("not a table"))).toThrow(ArscError);
    const pool = stringPool(["a"]); expect(() => parseArsc(cat(u16(2, 12), u32(12 + pool.length, 1), pool))).toThrow(/no package/);
    const many = cat(u16(2, 12), u32(12, 1), b.subarray(12), ...new Array(120_000).fill(cat(u16(9, 8), u32(8)))); expect(parseArsc(many).notes.join()).toMatch(/too many chunks/);
  });
  it("gives a table or an ArscError for damaged files, in bounded time", () => {
    const t = performance.now(); let read = 0, refused = 0;
    for (const layout of [undefined, "sparse", "compact"] as const) for (const c of damaged(arsc(TYPES(layout)), 300)) {
      try { const x = parseArsc(c); for (const id of [0x7f010000, 0x7f010002, 0x7f010004, 0x7f020000]) x.resolve(id); [...x.strings()]; read++; } catch (e) { expect(e).toBeInstanceOf(ArscError); refused++; }
    }
    expect(read + refused).toBe(900); expect(read).toBeGreaterThan(100); expect(refused).toBeGreaterThan(50);
    expect(performance.now() - t).toBeLessThan(10_000);
  });
});
