import { describe, expect, it } from "vitest";
import { strFromU8, strToU8 } from "fflate";
import { isAsar, parseAsar, readAsarFiles } from "../src/analyze/package/asar";
import { asar, asarRaw, fuzz } from "./package-helpers";

describe("asar", () => {
  it("lists nested files and reads them byte for byte (offsets are strings)", () => {
    const a = asar({ "main.js": "console.log('hé')", "lib/deep/util.js": "module.exports=1" });
    expect(isAsar(a)).toBe(true);
    expect(parseAsar(a).entries.map((e) => [e.path, e.size])).toEqual([["main.js", 18], ["lib/deep/util.js", 16]]);
    expect(readAsarFiles(a).files.map((f) => [f.path, strFromU8(f.data)])).toEqual([["main.js", "console.log('hé')"], ["lib/deep/util.js", "module.exports=1"]]);
  });
  it("notes files stored outside the archive and leaves links out", () => {
    const a = asarRaw({ "addon.node": { size: 5, unpacked: true }, "l.js": { link: "/etc/passwd" }, "ok.js": { size: 1, offset: "0" } }, strToU8("1"));
    const r = readAsarFiles(a);
    expect(r.files.map((f) => f.path)).toEqual(["ok.js"]);
    expect(r.skipped).toEqual(["addon.node (unpacked; lives next to the .asar)"]);
  });
  it("refuses paths that leave the folder", () => {
    const r = readAsarFiles(asar({ "../../escape.js": "x", "ok.js": "1" }));
    expect(r.files.map((f) => f.path)).toEqual(["ok.js"]);
    expect(r.skipped).toEqual(["../../escape.js (unsafe path)"]);
  });
  it("refuses sizes and offsets that point outside the file", () => {
    const r = readAsarFiles(asarRaw({ a: { size: 10, offset: "0" }, b: { size: 1, offset: "99999" }, c: { size: -4, offset: "0" }, d: { size: 1, offset: "1e999" }, e: { size: 2, offset: "1" } }, strToU8("abc")));
    expect(r.files.map((f) => [f.path, strFromU8(f.data)])).toEqual([["e", "bc"]]);
    expect(r.skipped).toEqual(["a (truncated)", "b (truncated)", "c (bad size or offset)", "d (bad size or offset)"]);
  });
  it("stops at the per-file, count and total limits", () => {
    const a = asar({ a: "1234567890", b: "12", c: "12", d: "12" });
    expect(readAsarFiles(a, { maxFileBytes: 5 }).files.map((f) => f.path)).toEqual(["b", "c", "d"]);
    expect(readAsarFiles(a, { maxFiles: 2 }).files.map((f) => f.path)).toEqual(["a", "b"]);
    expect(readAsarFiles(a, { maxTotal: 13 }).files.map((f) => f.path)).toEqual(["a", "b"]);
  });
  it("does not follow folders without end", () => {
    // Written as text: JSON.stringify recurses, and runs out of stack at this depth under Node. JSON.parse, which the reader uses, does not.
    const depth = 3000, file = '"x.js":{"size":1,"offset":"0"}';
    expect(parseAsar(asarRaw('{"files":{"d":'.repeat(depth) + `{"files":{${file}}}` + "}}".repeat(depth), strToU8("1"))).entries).toEqual([]);
  });
  it("answers damaged files with an ArchiveError or a list, never anything else", () => {
    fuzz(asar({ "main.js": "console.log(1)", "a/b.json": "{}" }), (b) => { if (isAsar(b)) readAsarFiles(b); }, "ArchiveError");
  });
});
