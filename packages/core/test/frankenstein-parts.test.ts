import { describe, expect, it } from "vitest";
import { compatibility, conflicts, findParts, partsFromDevices, partsFromFiles, partsFromSpec, transplantPlan, viableTargets, type Spec } from "../src/index";

const spec = (o: Partial<Spec>): Spec => ({ name: "", goal: "", mustHave: [], avoid: [], targets: [], ...o });

describe("Frankenstein parts", () => {
  it("a must-have keeps its id when a line is added above it, and repeated lines stay separate", () => {
    const id = partsFromSpec(spec({ mustHave: ["Works offline"] }))[0]!.id;
    expect(partsFromSpec(spec({ mustHave: ["Dark mode", "Works offline"] }))[1]!.id).toBe(id);
    const twice = partsFromSpec(spec({ mustHave: ["Works offline", "Works offline"] }));
    expect(twice[0]!.id).not.toBe(twice[1]!.id);
  });
  it("names in any script are told apart", () => {
    const a = partsFromFiles("项目", { "项目/a.ts": "1" })[0]!, b = partsFromFiles("文档", { "文档/b.ts": "2" })[0]!;
    expect(a.id).not.toBe(b.id);
    expect(conflicts([a, b])).toEqual([]); // not "the same feature twice"
    const [x, y] = partsFromSpec(spec({ mustHave: ["オフライン", "ダークモード"] })); expect(x!.id).not.toBe(y!.id);
  });
  it("avoid matches whole words only", () => {
    const parts = partsFromSpec(spec({ mustHave: ["JavaScript plugins", "Email charts"] }));
    expect(conflicts(parts, spec({ avoid: ["Java", "AI"] }))).toEqual([]);
    expect(conflicts(parts, spec({ avoid: ["javascript", "chart"] })).map((c) => c.kind)).toEqual(["spec", "spec"]);
    expect(conflicts(partsFromSpec(spec({ mustHave: ["C++ (native) core"] })), spec({ avoid: ["C++", "("] }))).not.toEqual([]); // punctuation is literal
  });
  it("an empty selection runs nowhere, rather than everywhere", () => { expect(viableTargets(compatibility([]))).toEqual([]); });
  it("names a part once per adapter, and reads an imported device without scan details", () => {
    const dev = { id: "usb:1", name: "Board", kind: "hid", transport: "usb", modes: ["ADB"] } as never;
    const parts = partsFromDevices([dev]); expect(parts[0]!.evidence).toEqual([]);
    for (const s of transplantPlan(parts, "ios-safari" as never).filter((x) => x.kind === "adapter")) expect(s.detail.match(/Use Board/g)).toHaveLength(1);
  });
  it("finds parts by name, source or need, and sorts them", () => {
    const parts = [...partsFromSpec(spec({ mustHave: ["Zoom", "Flash firmware over USB serial", "About page"] })), ...partsFromFiles("src", { "src/a.html": "<p>" })];
    expect(findParts(parts, { q: "serial usb" }).map((p) => p.name)).toEqual(["Flash firmware over USB serial"]);
    expect(findParts(parts, { q: "src" }).map((p) => p.name)).toEqual(["src"]);
    expect(findParts(parts, { sort: "name" }).map((p) => p.name)).toEqual(["About page", "Flash firmware over USB serial", "src", "Zoom"]);
    expect(findParts(parts, { sort: "hardest" })[0]!.name).toBe("Flash firmware over USB serial");
    expect(parts[0]!.name).toBe("Zoom"); // the list passed in is not reordered
  });
});
