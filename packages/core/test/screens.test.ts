/** Screenshots without the rest of the remake tests' imports, so they also run where the crawler's packages are missing. */
import { describe, expect, it } from "vitest";
import { buildRemakePlan, dominantColors, investigationFromScreenshot, investigationFromScreenshots, parseScreenshotSpec, type ScreenInput } from "../src/remake/remake";

const rgba = (...px: [number, number, number, number, number][]) => Uint8ClampedArray.from(px.flatMap(([n, ...c]) => Array.from({ length: n }, () => c).flat()));
const SCREENS: ScreenInput[] = [
  { imageName: "home.png", model: "Vision X", width: 800, height: 600, colors: [{ value: "#ffffff", share: 0.8 }, { value: "#0a7f5a", share: 0.1 }], spec: { title: "Parcels – Overview", summary: "A list of parcels", components: ['Button "Settings"', "Parcel table"], colors: ["#FFFFFF", "#112233"], fonts: ["Inter"], texts: ["Parcels", "New parcel", "Help"], features: [{ name: "Search parcels", description: "Type to filter the list" }] } },
  { imageName: "settings.png", model: "Vision X", width: 800, height: 600, colors: [{ value: "#ffffff", share: 0.9 }], spec: { title: "Parcels – Settings page", summary: "Account settings", components: ["Parcel table"], colors: ["#ffffff"], fonts: ["Inter"], texts: ["Parcels", "Settings", "Overview"], features: [{ name: "search  Parcels", description: "The same box in the header" }, { name: "Change language", description: "Pick from a list" }] } },
  { imageName: "new.png", model: "Vision X", width: 400, height: 300, spec: { title: "New parcel", texts: ["Save", "Parcels"], features: [] } },
];

describe("colours of a picture", () => {
  it("groups shades, ignores transparency and gives shares", () => {
    const c = dominantColors(rgba([70, 255, 255, 255, 255], [5, 250, 250, 252, 255], [20, 10, 127, 90, 255], [5, 200, 0, 0, 255], [900, 1, 2, 3, 0]));
    expect(c.map((x) => x.share)).toEqual([0.75, 0.2, 0.05]); expect(c.slice(1).map((x) => x.value)).toEqual(["#0a7f5a", "#c80000"]); expect(c[0]!.value).toBe("#ffffff");
    expect(dominantColors(new Uint8Array(0))).toEqual([]); expect(dominantColors(rgba([1, 0, 0, 0, 255], [999, 255, 255, 255, 255]))).toHaveLength(1);
  });
});

describe("several screenshots as one investigation", () => {
  const inv = investigationFromScreenshots({ name: "Parcels", screens: SCREENS });
  it("keeps a page per screen and merges features by name", () => {
    expect(inv.pages.map((p) => [p.url, p.title])).toEqual([["screenshot:home.png", "Parcels – Overview"], ["screenshot:settings.png", "Parcels – Settings page"], ["screenshot:new.png", "New parcel"]]);
    expect(inv.features.map((f) => f.name)).toEqual(["Search parcels", "Change language", "New parcel", "Moving between screens"]);
    const search = inv.features[0]!; expect(search.pages).toEqual([inv.pages[0]!.id, inv.pages[1]!.id]); expect(search.evidence).toHaveLength(2); expect(search.description).toBe("Type to filter the list On settings.png: The same box in the header");
    expect(inv.components!.map((c) => `${c.name} @ ${c.source}`)).toEqual(['Button "Settings" @ screenshot:home.png', "Parcel table @ screenshot:home.png", "Parcel table @ screenshot:settings.png"]);
  });
  it("finds ways between screens only where a label is another screen's own title", () => {
    const [home, settings, fresh] = inv.pages.map((p) => p.id);
    expect(inv.graph.edges.filter((e) => e.type === "links").map((e) => [e.source, e.target])).toEqual([[home, fresh], [home, settings], [settings, home]]); // "Parcels" is on every screen and in two titles: no way
    const flow = inv.evidence.filter((e) => e.method === "label-match"); expect(flow).toHaveLength(3); expect(flow.every((e) => e.kind === "inferred" && e.confidence < 0.4)).toBe(true);
    expect(inv.features.at(-1)!.spec.transitions).toContain("“Settings” on home.png probably opens settings.png");
  });
  it("merges the palette, measured colours first", () => {
    expect(inv.designTokens!.colors).toEqual([{ value: "#ffffff", count: 2 }, { value: "#0a7f5a", count: 1 }, { value: "#112233", count: 1 }]); expect(inv.designTokens!.fonts).toEqual([{ value: "Inter", count: 2 }]);
  });
  it("labels what a model said as inferred, names the model, and calls only pixels observed", () => {
    expect(new Set(inv.evidence.filter((e) => e.kind === "observed").map((e) => e.method))).toEqual(new Set(["image-pixels"]));
    expect(inv.evidence.filter((e) => e.method === "vision-model").every((e) => e.kind === "inferred" && /Vision X/.test(e.summary))).toBe(true);
    expect(inv.features.every((f) => f.provenance === "inferred")).toBe(true); expect(inv.limitations[0]).toMatch(/^3 screenshot\(s\) described by Vision X/);
    expect(buildRemakePlan({ inv, stackId: "single-html", fidelity: "functional" }).tasks.length).toBeGreaterThan(2);
  });
  it("without a model: size and colours, and a plain statement of what is missing", () => {
    const m = investigationFromScreenshots({ name: "x", screens: [{ imageName: "a.png", width: 10, height: 20, colors: [{ value: "#000000", share: 1 }] }, { imageName: "a.png", error: "it could not be opened as a picture" }] });
    expect(m.features).toEqual([]); expect(m.pages.map((p) => p.url)).toEqual(["screenshot:a.png", "screenshot:a.png (2)"]); expect(m.evidence.map((e) => e.summary)).toEqual(["a.png: 10 × 20 pixels; most of it is #000000 (100%)"]);
    expect(m.limitations).toEqual([expect.stringMatching(/Only the size and the main colours.*needs a vision model/), "a.png (2): it could not be opened as a picture"]);
    expect(m.coverage.checks.map((c) => c.status)).toEqual(["partial", "skipped", "skipped"]); expect(m.pages[0]!.text).toBe("Picture size: 10 × 20 pixels");
  });
  it("keeps no secret that a screen shows, for one picture or many", () => {
    const key = "AKIA" + "IOSFODNN7EXAMPLQ", spec = parseScreenshotSpec(JSON.stringify({ title: `Key ${key}`, summary: key, layout: key, components: [key], texts: [`Access key ${key}`], features: [{ name: key, description: key }] }));
    expect(JSON.stringify(investigationFromScreenshots({ name: "k", screens: [{ imageName: "k.png", spec, model: "m" }] }))).not.toContain(key);
    expect(JSON.stringify(investigationFromScreenshot({ name: "k", imageName: "k.png", spec, model: "m" }))).not.toContain(key);
  });
  it("one screenshot still gives the same investigation as before", () => {
    const one = investigationFromScreenshot({ name: "Todo", imageName: "todo.png", spec: { title: "Todo", summary: "A list", layout: "header", components: ["Row"], colors: ["#ff0000"], fonts: ["Inter"], texts: ["Add"], features: [] }, model: "m", now: "2026-01-01T00:00:00.000Z" });
    expect(one.pages[0]).toMatchObject({ url: "screenshot:todo.png", title: "Todo", text: "Summary: A list\n\nLayout: header\n\nComponents: Row\n\nVisible text:\n- Add" });
    expect(one.features).toMatchObject([{ name: "Todo", description: "A list", pages: [], provenance: "inferred", confidence: 0.4 }]); expect(one.coverage).toEqual({ score: 0, checks: [] }); expect(one.designTokens).toEqual({ variables: {}, colors: [{ value: "#ff0000", count: 1 }], fonts: [{ value: "Inter", count: 1 }] });
    expect(one.limitations).toEqual(["Built from a single screenshot described by m: layout and copy are as described by the model; behaviour is inferred, not observed."]);
  });
});
