import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { createProject, exportProject, importProject, importWarning, ProjectImportError, PROJECT_LIMITS, writeFile } from "../src/project/project.js";
import { projectZipEntries } from "../src/report/zipstream.js";

const withFile = (content: string) => writeFile(createProject("Big"), "a.txt", content);
const json = (p: unknown) => JSON.stringify(p, null, 2);

describe("what can be exported can be imported", () => {
  it("a project over the old 100 MB limit comes back", () => {
    const text = json(withFile("x".repeat(101_000_000)));
    const back = importProject(zipSync({ "project.json": [strToU8(text), { level: 0 }] }));
    expect(back.workspace.files["a.txt"]!.length).toBe(101_000_000); expect(importWarning(text, 1)).toBeNull();
  }, 60_000);
  it("export warns exactly when import refuses, counting bytes and not characters", () => {
    for (const c of ["x", "é", "€", "😀"]) {
      const p = withFile(c.repeat(1000)); const size = strToU8(json(p)).length; const zip = exportProject(p); const raw = strToU8(json(p));
      expect(importWarning(json(p), 1, { totalBytes: size }), c).toBeNull(); expect(importProject(zip, { totalBytes: size }).id).toBe(p.id); expect(importProject(raw, { totalBytes: size }).id).toBe(p.id);
      expect(importWarning(json(p), 1, { totalBytes: size - 1 }), c).toMatch(/can't be imported again/);
      for (const f of [zip, raw]) expect(() => importProject(f, { totalBytes: size - 1 }), c).toThrow(/too large/);
    }
  });
  it("says when an import would drop files", () => {
    const files = Object.fromEntries(Array.from({ length: PROJECT_LIMITS.files + 1 }, (_, i) => [`f${i}.txt`, ""]));
    const p = createProject("Many"); const many = { ...p, workspace: { ...p.workspace, files } };
    expect(projectZipEntries(many)[0]!.warning).toMatch(/5,001 files.*first 5,000/); expect(projectZipEntries(p)[0]!.warning).toBeUndefined();
    expect(Object.keys(importProject(exportProject(many)).workspace.files)).toHaveLength(PROJECT_LIMITS.files);
  });
  it("refuses a bomb by its ratio, but only above the size an honest small file can have", () => {
    const p = withFile("x".repeat(1_000_000)); const zip = exportProject(p);
    expect(() => importProject(zip, { ratioFrom: 500_000 })).toThrow(/ZIP bomb/); expect(importProject(zip).id).toBe(p.id);
  });
  it("a claimed size is not trusted: an entry that unpacks to more than it says is not read past it", () => {
    const zip = exportProject(withFile("x".repeat(1_000_000))); const v = new DataView(zip.buffer, zip.byteOffset);
    for (let i = 0; i + 4 < zip.length; i++) if (v.getUint32(i, true) === 0x02014b50) { v.setUint32(i + 24, 50, true); break; } // the first central record is project.json
    expect(() => importProject(zip)).toThrow(ProjectImportError);
  });
});
