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

describe("the agent settings the REA installer backed up", () => {
  const none = { list: () => [], resolve: async () => { throw new Error("no folder is approved"); } }; const H = (...p: string[]) => at("user", ...p);
  const configs = () => ({ home: H(), files: [".claude.json", ".claude/settings.json", ".codex/config.toml"].map((f) => H(f)) }); // rea.test.ts uses the installer's own list
  const put = (f: string, t: string) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, t); };
  const install = (...rel: string[]) => { for (const r of rel) put(H(r), `old ${r}`); const { dir, saved } = backupFiles(rel.map((r) => H(r))); record({ action: "backup", detail: "before REA install", backup: dir, files: saved }); for (const r of rel) put(H(r), "new"); return dir; };
  it("go back into the home folder, though it is never an approved folder, and so does one whose folder is gone", async () => {
    const dir = install(".claude.json", ".codex/config.toml"); fs.rmSync(H(".codex"), { recursive: true });
    await checkRestore(dir, none, configs()); restoreBackup(dir); expect([text(H(".claude.json")), text(H(".codex", "config.toml"))]).toEqual(["old .claude.json", "old .codex/config.toml"]);
    await checkRestore(dir, none, { ...configs(), home: `${H()}/` }); // HOME may end in a slash
    await expect(checkRestore(dir, none)).rejects.toMatchObject({ status: 403 }); // only the caller that names the files gets them
  });
  it("no other file in the home folder, alone or next to one of them", async () => {
    for (const rel of [[".zshrc"], [".claude.json", ".ssh/authorized_keys"], [".claude/settings.local.json"], [".claude.json.bak"]]) { const dir = install(...rel); await expect(checkRestore(dir, none, configs()), rel.join()).rejects.toMatchObject({ status: 403, message: expect.stringMatching(/agent settings/) }); fs.rmSync(dir, { recursive: true }); }
  });
  it("not when the backup's note names another place, or climbs", async () => {
    const dir = install(".claude.json"); const o = path.join(dir, fs.readdirSync(dir).find((n) => n.endsWith(".origin"))!);
    for (const to of [H(".zshrc"), `${H()}/.codex/../.claude.json`, `${H(".claude")}/../../user/.claude.json`, `${H()}//.claude.json`, ".claude.json", H(".codex", "config.toml")]) { fs.writeFileSync(o, to); await expect(checkRestore(dir, none, configs()), to).rejects.toMatchObject({ status: 403 }); }
  });
  it("not through a link, in the home folder or in the backup", async () => {
    const dir = install(".claude.json", ".codex/config.toml"); put(at("elsewhere", "config.toml"), "mine");
    fs.rmSync(H(".claude.json")); fs.symlinkSync(at("elsewhere", "config.toml"), H(".claude.json")); await expect(checkRestore(dir, none, configs())).rejects.toThrow(/link/);
    fs.rmSync(H(".claude.json")); await checkRestore(dir, none, configs());
    fs.rmSync(H(".codex"), { recursive: true }); fs.symlinkSync(at("elsewhere"), H(".codex")); await expect(checkRestore(dir, none, configs())).rejects.toThrow(/link/);
    fs.rmSync(H(".codex")); fs.symlinkSync(at("gone"), H(".codex")); await expect(checkRestore(dir, none, configs())).rejects.toThrow(/link/); // a dangling one too: a write would follow it
    fs.rmSync(H(".codex")); const kept = path.join(dir, fs.readdirSync(dir).find((n) => n.endsWith(".claude.json"))!); fs.rmSync(kept); fs.symlinkSync(at("elsewhere", "config.toml"), kept); await expect(checkRestore(dir, none, configs())).rejects.toMatchObject({ status: 403 });
  });
  it("not on the word of a forged record", async () => {
    const make = (name: string, file: string, to: string) => { const d = at("home", "backups", name); put(path.join(d, file), "bad"); fs.writeFileSync(path.join(d, `${file}.origin`), to); return d; }; const claude = H(".claude.json"); const real = claude.replace(/^\/+/, "").replace(/\//g, "__"); put(claude, "mine");
    const cases: [string, Parameters<typeof record>[0]][] = [
      ["a file the plan does not name", { action: "backup", detail: "", backup: make("a", "x", H(".zshrc")), files: [H(".zshrc")] }],
      ["a record that lists no files", { action: "backup", detail: "", backup: make("b", real, claude) }],
      ["a record of other files", { action: "backup", detail: "", backup: make("c", real, claude), files: [H(".codex", "config.toml")] }],
      ["a record of another action", { action: "agent-apply", detail: "", backup: make("d", real, claude), files: [claude] }],
      ["a copy saved under another file's name", { action: "backup", detail: "", backup: make("e", "evil", claude), files: [claude] }],
    ];
    for (const [why, r] of cases) { record(r); await expect(checkRestore(r.backup!, none, configs()), why).rejects.toMatchObject({ status: 403 }); }
    record({ action: "backup", detail: "", backup: make("f", real, claude), files: [claude] }); await checkRestore(at("home", "backups", "f"), none, configs()); // what a true one looks like
    await expect(checkRestore(at("home", "backups", "b"), none, configs())).rejects.toMatchObject({ status: 403 }); // and it says nothing about another backup
    make("f", "evil", claude); await expect(checkRestore(at("home", "backups", "f"), none, configs())).rejects.toMatchObject({ status: 403 }); // a second copy slipped in beside it
  });
});
