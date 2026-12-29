import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { backupFiles, checkRestore, readChanges, record, restoreBackup } from "../src/bridge/changelog.js";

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

describe("which backups may be restored", () => {
  const roots = (writable = true, p = at("w")) => ({ list: () => [{ id: "r", path: p, label: "w", writable }], resolve: async (_: string, rel: string) => path.join(p, rel) });
  const recorded = () => { const b = broken(); record({ action: "agent-apply", detail: "x", backup: b.dir }); return b; };
  it("a recorded one whose files are in a folder approved for writing", async () => { const { dir } = recorded(); await checkRestore(dir, roots()); });
  it("not into a folder that is read-only, not approved, or only starts with the same letters", async () => {
    const { dir } = recorded();
    for (const r of [roots(false), roots(true, at("other")), roots(true, at("w").slice(0, -1) + "wx"), { ...roots(), list: () => [] }]) await expect(checkRestore(dir, r)).rejects.toMatchObject({ status: 403, message: expect.stringMatching(/not in a folder approved for writing/) });
  });
  it("one file outside refuses the whole backup, and so does a path that climbs out", async () => {
    const { dir } = recorded(); const o = path.join(dir, fs.readdirSync(dir).find((n) => n.endsWith("z.txt.origin"))!);
    for (const to of [at("elsewhere.txt"), `${at("w")}x/a.txt`, `${at("w")}/../elsewhere.txt`, "w/a.txt"]) { fs.writeFileSync(o, to); await expect(checkRestore(dir, roots()), to).rejects.toThrow(/not in a folder approved/); }
  });
  it("not a folder OmniForge did not record, a traversal to one, or a link", async () => {
    const { dir } = recorded(); fs.mkdirSync(at("evil")); fs.writeFileSync(at("evil", "x"), "bad"); fs.writeFileSync(at("evil", "x.origin"), at("w", "a.txt"));
    for (const d of [at("evil"), `${dir}/../../../evil`, `${dir}/`, `${dir}/../${path.basename(dir)}`, ""]) await expect(checkRestore(d, roots()), d).rejects.toThrow(/not a backup OmniForge recorded/);
    record({ action: "restore", detail: "a restore proves nothing", backup: at("home", "backups", "x") }); fs.cpSync(at("evil"), at("home", "backups", "x"), { recursive: true }); await expect(checkRestore(at("home", "backups", "x"), roots())).rejects.toThrow(/not a backup/);
    record({ action: "agent-apply", detail: "not in the backups folder", backup: at("evil") }); await expect(checkRestore(at("evil"), roots())).rejects.toThrow(/not a backup/);
    fs.rmSync(dir, { recursive: true }); fs.symlinkSync(at("evil"), dir); await expect(checkRestore(dir, roots())).rejects.toThrow(/not a backup/);
  });
  it("passes on the folder's own refusal of a link that leads out", async () => {
    const { dir } = recorded(); await expect(checkRestore(dir, { ...roots(), resolve: async () => { throw new Error("outside (symlink)"); } })).rejects.toThrow(/symlink/);
  });
});
