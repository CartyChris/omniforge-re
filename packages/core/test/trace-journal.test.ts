import { describe, expect, it } from "vitest";
import { capText, coalesceText, describeEvent, fileChanges, filesAt, hashText, lineDiff, rewindPlan, textAt, textDelta, usageLevel, type FileEventRef, type TraceEvent } from "../src/trace/journal.js";

const ev = (g: number, p: Partial<TraceEvent>): TraceEvent => ({ g, t: g, type: "text", ...p });

describe("trace journal: text", () => {
  it("textDelta appends when the new text extends the old, replaces otherwise, and skips no-ops", () => {
    expect(textDelta("Hello", "Hello world")).toEqual({ add: " world" });
    expect(textDelta("Hello", "Bye")).toEqual({ set: "Bye" });
    expect(textDelta("same", "same")).toBeNull();
    expect(textDelta("", "x")).toEqual({ add: "x" });
  });

  it("textAt replays appends and replacements up to any point", () => {
    const evs = [ev(1, { add: "Hel" }), ev(2, { type: "tool", name: "x" }), ev(3, { add: "lo" }), ev(4, { set: "Restart" }), ev(5, { add: "ed" })];
    expect(textAt(evs, 0)).toBe("");
    expect(textAt(evs, 1)).toBe("Hel");
    expect(textAt(evs, 3)).toBe("Hello");
    expect(textAt(evs, 4)).toBe("Restart");
    expect(textAt(evs)).toBe("Restarted");
  });

  it("coalesceText merges adjacent text events without changing the replayed text", () => {
    const evs = [ev(1, { add: "a" }), ev(2, { add: "b" }), ev(3, { set: "X" }), ev(4, { add: "y" }), ev(5, { type: "tool", name: "t" }), ev(6, { add: "z" })];
    const merged = coalesceText(evs);
    expect(merged.map((e) => e.type)).toEqual(["text", "tool", "text"]);
    expect(textAt(merged)).toBe(textAt(evs));
    expect(textAt(merged)).toBe("Xyz");
    expect(merged[0]!.g).toBe(1);
    // appends only stay an append
    expect(coalesceText([ev(1, { add: "a" }), ev(2, { add: "b" })])).toEqual([{ g: 1, t: 1, type: "text", add: "ab" }]);
  });
});

describe("trace journal: files", () => {
  it("fileChanges reports created, changed and deleted files only", () => {
    const before = { "a.txt": "1", "b.txt": "2", "c.txt": "3" };
    const after = { "a.txt": "1", "b.txt": "22", "d.txt": "4" };
    expect(fileChanges(before, after)).toEqual([
      { path: "b.txt", before: "2", after: "22" },
      { path: "d.txt", before: undefined, after: "4" },
      { path: "c.txt", before: "3", after: undefined },
    ]);
    expect(fileChanges(before, before)).toEqual([]);
    expect(fileChanges({ "__proto__x": "1" }, { "__proto__x": "1" })).toEqual([]);
  });

  it("hashText is a stable sha-256 of the UTF-8 bytes", () => {
    expect(hashText("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(hashText("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(hashText("é")).not.toBe(hashText("e"));
  });

  it("rewindPlan restores each file to its content before the first change after the point", () => {
    const h = (s: string) => `h:${s}`;
    const files: FileEventRef[] = [
      { g: 10, runId: "r1", path: "index.html", before: null, after: h("v1") },
      { g: 20, runId: "r1", path: "app.js", before: null, after: h("a1") },
      { g: 30, runId: "r2", path: "index.html", before: h("v1"), after: h("v2") },
      { g: 40, runId: "r2", path: "index.html", before: h("v2"), after: h("v3") },
      { g: 50, runId: "r3", path: "style.css", before: h("s0"), after: null },
    ];
    // back to just after g=20: index.html had v1, style.css existed with s0, app.js untouched since
    const plan = rewindPlan(files, 20);
    expect([...plan.entries()]).toEqual([["index.html", h("v1")], ["style.css", h("s0")]]);
    // before everything: index.html and app.js did not exist yet
    expect(rewindPlan(files, 0).get("index.html")).toBeNull();
    expect(rewindPlan(files, 0).get("app.js")).toBeNull();
    // order of the input does not matter
    expect(rewindPlan([...files].reverse(), 20)).toEqual(plan);
    // nothing after the last event: nothing to change
    expect(rewindPlan(files, 50).size).toBe(0);
  });

  it("filesAt gives each path's content at a point", () => {
    const files: FileEventRef[] = [
      { g: 1, runId: "r", path: "a", before: null, after: "A1" },
      { g: 2, runId: "r", path: "a", before: "A1", after: "A2" },
      { g: 3, runId: "r", path: "b", before: null, after: "B1" },
      { g: 4, runId: "r", path: "b", before: "B1", after: null },
    ];
    expect(Object.fromEntries(filesAt(files, 2))).toEqual({ a: "A2" });
    expect(Object.fromEntries(filesAt(files, 4))).toEqual({ a: "A2", b: null });
  });

  it("lineDiff shows only the changed region with context", () => {
    const a = Array.from({ length: 20 }, (_, i) => `line ${i}`).join("\n");
    const b = a.replace("line 10", "line ten").replace("line 11\n", "");
    const d = lineDiff(a, b, { context: 2 });
    expect(d.filter((x) => x.kind === "-").map((x) => x.text)).toEqual(["line 10", "line 11"]);
    expect(d.filter((x) => x.kind === "+").map((x) => x.text)).toEqual(["line ten"]);
    expect(d[0]).toEqual({ kind: " ", text: "line 8" });
    expect(d.length).toBe(2 + 3 + 2);
    expect(lineDiff("same", "same")).toEqual([{ kind: " ", text: "same" }]);
  });
});

describe("trace journal: misc", () => {
  it("capText keeps short text and says how much was cut", () => {
    expect(capText("abc", 10)).toBe("abc");
    expect(capText("abcdef", 3)).toMatch(/^abc\n… \[3 more characters not kept/);
    expect(capText(undefined, 3)).toBeUndefined();
  });

  it("describeEvent names file creations, changes and deletions", () => {
    expect(describeEvent({ g: 1, t: 1, type: "file", path: "a.js", before: null, after: "x" })).toBe("Created a.js");
    expect(describeEvent({ g: 1, t: 1, type: "file", path: "a.js", before: "x", after: "y" })).toBe("Changed a.js");
    expect(describeEvent({ g: 1, t: 1, type: "file", path: "a.js", before: "y", after: null })).toBe("Deleted a.js");
    expect(describeEvent({ g: 1, t: 1, type: "tool_result", name: "analyze_url", ok: false, output: "Error: blocked" })).toBe("analyze_url failed: Error: blocked");
  });

  it("usageLevel crosses 80/90/95% thresholds", () => {
    expect(usageLevel(10, 100).level).toBe("ok");
    expect(usageLevel(80, 100)).toEqual({ level: "high", ratio: 0.8, threshold: 0.8 });
    expect(usageLevel(91, 100).level).toBe("critical");
    expect(usageLevel(96, 100).level).toBe("full");
    expect(usageLevel(5, 0).level).toBe("ok");
    expect(usageLevel(undefined, 100).level).toBe("ok");
  });
});
