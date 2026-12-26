import { describe, expect, it } from "vitest";
import { deletesBeforeWrites, pathClash, searchFiles, workspacePath } from "../src/project/project";

describe("workspacePath", () => {
  it("tidies what a person types", () => {
    expect(workspacePath("  /src//app.ts ")).toBe("src/app.ts");
    expect(workspacePath("src\\ui\\App.tsx")).toBe("src/ui/App.tsx");
    expect(workspacePath("./a.ts")).toBe("a.ts");
  });
  it.each(["", "   ", "/", "../x.ts", "src/../../x.ts", "..\\x.ts", "C:/x.ts", "src/", "a\0b", "a".repeat(501)])("refuses %j", (p) => {
    expect(() => workspacePath(p)).toThrow("Use a relative path");
  });
});

describe("pathClash", () => {
  const files = ["src/app.ts", "README.md"];
  it("allows a free path", () => { expect(pathClash(files, "src/other.ts")).toBeNull(); });
  it("refuses the same file, a case-only copy, and a file/folder mix-up", () => {
    expect(pathClash(files, "README.md")).toBe("That file already exists");
    expect(pathClash(files, "src/App.ts")).toContain("src/app.ts already exists");
    expect(pathClash(files, "src")).toBe("src is already a folder");
    expect(pathClash(files, "README.md/x.ts")).toContain("README.md is a file");
  });
  it("lets a file change only its own capitals", () => { expect(pathClash(files, "src/App.ts", "src/app.ts")).toBeNull(); });
});

describe("deletesBeforeWrites", () => {
  it("puts the old name first only for a capitals-only rename", () => {
    expect(deletesBeforeWrites(new Map([["App.ts", "x"], ["app.ts", null], ["old.ts", null]]))).toEqual(["app.ts"]);
    expect(deletesBeforeWrites(new Map([["b.ts", "x"], ["a.ts", null]]))).toEqual([]);
  });
});

describe("searchFiles", () => {
  const files: Record<string, string> = { "a.ts": "one\r\nTwo Two\r\nthree", "b.ts": "nothing", "min.js": `${"x".repeat(300)}needle${"y".repeat(300)}` };
  const find = (q: string, limit?: number) => searchFiles(Object.keys(files), (p) => files[p], q, limit);
  it("finds text whatever its case, once per line, with the right line number", () => {
    expect(find("two")).toEqual({ matches: [{ path: "a.ts", line: 2, text: "Two Two" }], more: false });
  });
  it("keeps the match in view on a very long line", () => { const m = find("needle").matches[0]!; expect(m.text).toContain("needle"); expect(m.text.length).toBeLessThan(170); });
  it("treats special characters as text and an empty search as nothing", () => { expect(find(".*").matches).toEqual([]); expect(find("  ").matches).toEqual([]); });
  it("stops at the limit and says there is more", () => { const r = find("n", 1); expect(r.matches).toHaveLength(1); expect(r.more).toBe(true); });
});
