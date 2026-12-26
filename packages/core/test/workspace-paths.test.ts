import { describe, expect, it } from "vitest";
import { deletesBeforeWrites, pathClash, workspacePath } from "../src/project/project";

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
