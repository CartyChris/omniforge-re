import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { backupFiles, readChanges, restoreBackup } from "../src/bridge/changelog.js";

let tmp: string; const at = (...p: string[]) => path.join(tmp, ...p); const text = (p: string) => fs.readFileSync(p, "utf8");
beforeEach(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), "changelog-")); process.env.OMNIFORGE_HOME = at("home"); });
afterEach(() => { vi.restoreAllMocks(); delete process.env.OMNIFORGE_HOME; fs.rmSync(tmp, { recursive: true, force: true }); });

/** Three files backed up; since then one changed, one was deleted with its folder, and the last one's place was taken by a folder, so copying it fails. */
const broken = () => {
  fs.mkdirSync(at("w", "deep", "er"), { recursive: true });
  const [a, b, c] = [at("w", "a.txt"), at("w", "deep", "er", "b.txt"), at("w", "z.txt")] as const;
  for (const f of [a, b, c]) fs.writeFileSync(f, `old ${path.basename(f)}`);
  const { dir } = backupFiles([a, b, c]);
  fs.writeFileSync(a, "new a"); fs.rmSync(at("w", "deep"), { recursive: true });
  return { a, b, c, dir };
};
const leftovers = () => fs.readdirSync(at("home")).filter((n) => n.startsWith("restore-"));

describe("restoring files on this computer", () => {
  it("restores every file, records it and leaves nothing behind", () => {
    const { a, b, c, dir } = broken(); expect(restoreBackup(dir).sort()).toEqual([a, b, c].sort());
    expect([text(a), text(b)]).toEqual(["old a.txt", "old b.txt"]); expect(readChanges()[0]).toMatchObject({ action: "restore", backup: dir }); expect(leftovers()).toEqual([]);
  });
  it("puts back the files already copied when one copy fails, and records that", () => {
    const { a, b, c, dir } = broken(); const real = fs.copyFileSync;
    vi.spyOn(fs, "copyFileSync").mockImplementation((s, d, m) => { if (d === c && String(s).startsWith(dir)) { fs.writeFileSync(c, "hal"); throw new Error("ENOSPC: no space left"); } real(s, d, m); });
    expect(() => restoreBackup(dir)).toThrow(/ENOSPC.*Every file is as it was before/);
    expect(text(a)).toBe("new a"); expect(text(c)).toBe("old z.txt"); expect(fs.existsSync(b)).toBe(false); expect(fs.existsSync(at("w", "deep"))).toBe(false);
    expect(readChanges()[0]).toMatchObject({ action: "restore failed", files: expect.arrayContaining([a, b, c]) }); expect(leftovers()).toEqual([]);
  });
  it("copies nothing when a file here can't be set aside first", () => {
    const { a, c, dir } = broken(); fs.rmSync(c); fs.mkdirSync(c); // a folder now has that name
    expect(() => restoreBackup(dir)).toThrow(/as it was before/); expect(text(a)).toBe("new a");
  });
  it("undoes the copies when the change can't be recorded", () => {
    const { a, dir } = broken(); vi.spyOn(fs, "appendFileSync").mockImplementation(() => { throw new Error("read-only"); });
    expect(() => restoreBackup(dir)).toThrow(/read-only/); expect(text(a)).toBe("new a");
  });
  it("says where the previous versions are when putting one back fails too", () => {
    const { a, c, dir } = broken(); const real = fs.copyFileSync; let broke = false;
    vi.spyOn(fs, "copyFileSync").mockImplementation((s, d, m) => { if (d === c) { broke = true; throw new Error("I/O error"); } if (broke && d === a) throw new Error("a is locked"); real(s, d, m); });
    expect(() => restoreBackup(dir)).toThrow(/could not be put back.*a is locked.*previous versions are in/);
    const [kept] = leftovers(); expect(fs.readdirSync(at("home", kept!)).map((n) => text(at("home", kept!, n)))).toContain("new a");
  });
});
