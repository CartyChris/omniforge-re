import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { createProject, exportProject } from "@omniforge/core";
import { buildBackup, checkBackup, exportEverything, readBackup, restoreBackup, RestoreError } from "./backup";
import { db } from "./storage";
import { useApp, type ProjectIndexItem } from "./store";
import { journal } from "./trace";

const proj = (name: string) => createProject(name);
beforeEach(async () => { await useApp.getState().openProject("none"); /* finish a save left by the last test */ await db.set("projects:index", []); useApp.setState({ projects: [], project: null }); });

describe("backup", () => {
  it("restores the readable projects and says which one is damaged", async () => {
    const a = proj("Alpha"); const c = proj("Gamma");
    const zip = zipSync({ "a.omniforge.zip": exportProject(a), "b.omniforge.zip": strToU8("PK broken"), "c.omniforge.zip": exportProject(c) });
    await expect(restoreBackup(zip)).rejects.toThrow(/Restored 2 project\(s\).*b\.omniforge\.zip/);
    expect((await db.get<ProjectIndexItem[]>("projects:index"))!.map((i) => i.name).sort()).toEqual(["Alpha", "Gamma"]);
  });
  it("a truncated file changes nothing and says so", () => {
    const zip = zipSync({ "a.omniforge.zip": exportProject(proj("Alpha")) });
    expect(() => readBackup(zip.slice(0, zip.length - 40))).toThrow(/Nothing was changed/);
  });
  it("the check counts what is new, newer and already here, and changes nothing", async () => {
    const here = await useApp.getState().newProject("Here"); const old = await useApp.getState().newProject("Old");
    const later = { ...old, updatedAt: "2999-01-01T00:00:00.000Z", workspace: { ...old.workspace, files: { "a.txt": "1" } } };
    const run = { run: { id: "run_x" }, events: [], blobs: {} };
    const zip = zipSync({ "1.omniforge.zip": exportProject(here), "2.omniforge.zip": exportProject(later), "3.omniforge.zip": exportProject(proj("New")), "history/run_x.json": strToU8(JSON.stringify(run)), "history/bad.json": strToU8("{") });
    const c = await checkBackup(zip);
    expect(c.projects.map((p) => [p.name, p.state, p.files])).toEqual([["Here", "here", 0], ["Old", "newer", 1], ["New", "new", 0]]);
    expect(c).toMatchObject({ runs: 1, newRuns: 1, unreadable: ["history/bad.json"] });
    expect(useApp.getState().projects.map((p) => p.name)).toEqual(["Old", "Here"]);
  });
  it("an export holds projects another tab added, and names the ones it could not read", async () => {
    const other = proj("Other tab");
    await db.set(`project:${other.id}`, other); await db.set("projects:index", [{ id: other.id, name: other.name }, { id: "prj_gone", name: "Unreadable" }]);
    const b = await buildBackup();
    expect(readBackup(b.bytes).projects.map((p) => p.project.name)).toEqual(["Other tab"]);
    expect(b.missing).toEqual(["Unreadable"]);
  });
  it("does not replace the open project's newer, not yet saved edits", async () => {
    const p = { ...proj("Alpha"), updatedAt: "2026-01-02T00:00:00.000Z" };
    useApp.setState({ project: { ...p, name: "Edited", updatedAt: "2026-01-03T00:00:00.000Z" } });
    expect(await restoreBackup(zipSync({ "a.omniforge.zip": exportProject(p) }))).toMatchObject({ projects: 0, skipped: 1 });
    expect(useApp.getState().project!.name).toBe("Edited");
  });
});

/** Everything a restore can change, as it is stored. */
const everything = async () => {
  const kv: Record<string, unknown> = {}; for (const k of (await db.keys()).sort()) if (k === "projects:index" || k.startsWith("project:")) kv[k] = await db.get(k);
  const runs = await Promise.all((await journal.list()).map((r) => journal.exportRun(r.id)));
  return structuredClone({ kv, runs, listed: useApp.getState().projects, open: useApp.getState().project });
};
const aRun = (id: string) => ({ run: { id, kind: "chat", title: id, scope: "x", status: "done", startedAt: 1, chunks: 1, events: 1, bytes: 0, files: 0, tools: 0 }, events: [{ g: 1, t: 1, type: "start" }], blobs: {} });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("damaged backups", () => {
  const damaged = (name = "Alpha") => zipSync({ "a.omniforge.zip": exportProject(proj(name)), "b.omniforge.zip": strToU8("PK broken") });
  it("names the damaged items before anything is written; saying no changes nothing", async () => {
    await useApp.getState().newProject("Mine"); const before = await everything(); let asked: string[] = [];
    await expect(restoreBackup(damaged(), { confirmDamaged: async (b) => { asked = b.unreadable; expect(await everything()).toEqual(before); return false; } })).rejects.toThrow("Restore cancelled. Nothing was changed.");
    expect(asked).toEqual(["b.omniforge.zip"]); expect(await everything()).toEqual(before);
  });
  it("does not ask twice about a backup whose check was already shown", async () => {
    const zip = damaged(); await checkBackup(zip); const ask = vi.fn(async () => true);
    await expect(restoreBackup(zip, { confirmDamaged: ask })).rejects.toThrow(/Restored 1 project/); expect(ask).not.toHaveBeenCalled();
    await expect(restoreBackup(damaged(), { confirmDamaged: ask })).rejects.toThrow(/Restored 1 project/); expect(ask).toHaveBeenCalledTimes(1);
  });
  it("a backup with nothing readable says so and changes nothing", async () => {
    const before = await everything();
    await expect(restoreBackup(zipSync({ "b.omniforge.zip": strToU8("PK") }))).rejects.toThrow(/Everything in this backup is damaged.*Nothing was changed/);
    expect(await everything()).toEqual(before);
  });
});

describe("undoing a restore", () => {
  /** Two projects here (the second one open), and a backup with a newer version of both, a new one and two runs. */
  const setup = async () => {
    vi.stubGlobal("localStorage", (() => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), all: () => Object.fromEntries(m) }; })());
    await journal.remove((await journal.list()).map((r) => r.id));
    const one = await useApp.getState().newProject("One"); const two = await useApp.getState().newProject("Two");
    useApp.getState().mutate((p) => ({ ...p, workspace: { ...p.workspace, files: { "edit.txt": "not saved yet" } } }));
    const newer = (p: typeof one) => exportProject({ ...p, name: `${p.name} newer`, updatedAt: "2999-01-01T00:00:00.000Z" });
    const zip = zipSync({ "1.omniforge.zip": newer(one), "2.omniforge.zip": newer(two), "3.omniforge.zip": exportProject(proj("New")), "history/r1.json": strToU8(JSON.stringify(aRun("r1"))), "history/r2.json": strToU8(JSON.stringify(aRun("r2"))) });
    await useApp.getState().openProject(""); // finish the save
    return { one, two, zip, before: await everything(), marks: (localStorage as unknown as { all(): object }).all() };
  };
  const parts = () => (journal as unknown as { kv: { events: { keys(): Promise<string[]>; set(k: string, v: unknown): Promise<void> } } }).kv.events;
  const marks = () => (localStorage as unknown as { all(): object }).all();
  it("a write that fails midway offers an undo that puts back exactly the state before", async () => {
    const { zip, before, marks: had } = await setup(); const real = journal.importRuns.bind(journal);
    vi.spyOn(journal, "importRuns").mockImplementation(async (r) => { if (r[0]!.run.id === "r2" && r[0]!.events.length) { await parts().set("r2#000000", r[0]!.events); throw new Error("disk full"); } /* its events were written, its record was not */ return real(r); });
    const e = await restoreBackup(zip).then(() => null, (x) => x as RestoreError);
    expect(e).toBeInstanceOf(RestoreError); expect(e!.message).toMatch(/Restored 3 project\(s\) and 1 recorded run\(s\)\. Not restored: run history: disk full/);
    expect(useApp.getState().projects.map((p) => p.name).sort()).toEqual(["New", "One (before import)", "One newer", "Two (before import)", "Two newer"]);
    expect(await e!.undo!()).toEqual({ projects: 3, runs: 2, kept: [] });
    expect(await everything()).toEqual(before); expect(marks()).toEqual(had); expect(await parts().keys()).toEqual([]);
    await expect(e!.undo!()).rejects.toThrow(/already undone/);
  });
  it("a project that could not be written is named, the rest is restored, and undo works from there too", async () => {
    const { zip, before } = await setup(); const real = useApp.getState().importProjectFile; let n = 0;
    useApp.setState({ importProjectFile: async (b) => { if (++n === 2) throw new Error("no room"); return real(b); } });
    try {
      const e = await restoreBackup(zip).then(() => null, (x) => x as RestoreError);
      expect(e!.message).toMatch(/Restored 2 project\(s\) and 2 .*Two newer: no room/); await e!.undo!(); expect(await everything()).toEqual(before);
    } finally { useApp.setState({ importProjectFile: real }); }
  });
  it("leaves a project alone that was changed after the restore, and keeps every copy then", async () => {
    const { one, zip } = await setup(); const r = await restoreBackup(zip);
    await useApp.getState().openProject(one.id); useApp.getState().mutate((p) => ({ ...p, workspace: { ...p.workspace, files: { "later.txt": "new work" } } }));
    expect((await r.undo()).kept).toEqual(["One newer"]);
    expect((await db.get<typeof one>(`project:${one.id}`))!.workspace.files).toEqual({ "later.txt": "new work" });
    const names = useApp.getState().projects.map((p) => p.name); expect(names).toContain("One (before import)"); expect(names).toContain("Two"); expect(names).not.toContain("New");
  });
  it("undoes a backup that holds one project twice, and one restored with no project open", async () => {
    const { one, before } = await setup(); const at = (y: number) => exportProject({ ...one, name: `One ${y}`, updatedAt: `${y}-01-01T00:00:00.000Z` });
    const zip = zipSync({ "1.omniforge.zip": at(2990), "2.omniforge.zip": at(2991) });
    await (await restoreBackup(zip)).undo(); expect(await everything()).toEqual(before);
    localStorage.removeItem("omniforge.activeProject"); useApp.setState({ project: null }); const had = marks();
    await (await restoreBackup(zip)).undo(); expect(await everything()).toEqual({ ...before, open: null }); expect(marks()).toEqual(had);
  });
  it("keeps a project made after the restore", async () => {
    const { zip } = await setup(); const r = await restoreBackup(zip); await useApp.getState().newProject("Made later"); await r.undo();
    expect(useApp.getState().projects.map((p) => p.name)).toEqual(["Made later", "Two", "One"]); expect(useApp.getState().project!.name).toBe("Made later");
  });
  it("damage alone offers no undo: the user already agreed to it", async () => {
    const e = await restoreBackup(zipSync({ "a.omniforge.zip": exportProject(proj("A")), "b.omniforge.zip": strToU8("PK") })).then(() => null, (x) => x as RestoreError);
    expect(e!.undo).toBeUndefined();
  });
});

describe("export everything", () => {
  /** The file the export wrote through the browser's save dialog, or why there is none. */
  const dialog = (fail?: number) => {
    vi.stubGlobal("navigator", { storage: { estimate: async () => ({ usage: 5e9, usageDetails: { indexedDB: 1e9 } }) } });
    vi.stubGlobal("requestAnimationFrame", (f: (t: number) => void) => setTimeout(() => f(0), 0)); vi.stubGlobal("cancelAnimationFrame", clearTimeout); // toast.dismiss needs both, and Node has neither
    const s = { parts: [] as Uint8Array[], state: "open", asked: "" };
    vi.stubGlobal("showSaveFilePicker", async (o: { suggestedName: string }) => { s.asked = o.suggestedName; return { createWritable: async () => ({ write: async (c: Uint8Array) => { if (fail !== undefined && s.parts.length >= fail) throw new Error("disk full"); s.parts.push(c.slice()); }, close: async () => { s.state = "closed"; }, abort: async () => { s.state = "aborted"; } }) }; });
    return s;
  };
  it("writes projects and runs to the chosen file, and the result restores", async () => {
    const s = dialog(); await useApp.getState().newProject("One"); await useApp.getState().newProject("Two"); await journal.importRuns([aRun("r9") as never]);
    const r = await exportEverything(); expect(r.projects).toBe(2); expect(s.state).toBe("closed"); expect(s.asked).toMatch(/^omniforge-backup-\d{4}-\d\d-\d\d\.zip$/);
    const bytes = new Uint8Array(await new Blob(s.parts as BlobPart[]).arrayBuffer()); expect(r.size).toBe(bytes.length);
    const b = readBackup(bytes); expect(b.projects.map((p) => p.project.name)).toEqual(["Two", "One"]); expect(b.runs.map((x) => x.run.id)).toContain("r9"); expect(b.unreadable).toEqual([]);
    expect(strFromU8(unzipSync(bytes)["BACKUP.txt"]!)).toContain("2 project(s)");
  });
  it("reads projects one at a time", async () => {
    await useApp.getState().newProject("One"); await useApp.getState().newProject("Two"); await useApp.getState().newProject("Open");
    const s = dialog(); const real = db.get; const seen: number[] = [];
    vi.spyOn(db, "get").mockImplementation((k: string) => { if (k.startsWith("project:")) seen.push(s.parts.length); return real(k) as never; });
    await exportEverything(); expect(seen).toHaveLength(2); expect(seen[1]).toBeGreaterThan(seen[0]!);
  });
  it("a write that fails part-way leaves no file and names what was not exported", async () => {
    await useApp.getState().newProject("One"); await useApp.getState().newProject("Two"); const s = dialog(1);
    await expect(exportEverything()).rejects.toThrow(/no file was saved: disk full\. Not exported: Two, One\./); expect(s.state).toBe("aborted");
  });
  it("a project that can't be written is left out and named; the others are in the file", async () => {
    await useApp.getState().newProject("Fine"); const bad = { ...proj("Loop"), self: null as unknown }; bad.self = bad;
    await db.set(`project:${bad.id}`, bad); vi.spyOn(db, "get").mockImplementation((async (k: string) => (k === "projects:index" ? [{ id: bad.id, name: "Loop" }] : bad)) as never);
    const s = dialog(); await expect(exportEverything()).rejects.toThrow(/Exported 1 project\(s\).*not in the file: Loop/); expect(s.state).toBe("closed");
  });
});

describe("project saves", () => {
  it("keeps an edit made just before a new project is created and edited", async () => {
    const a = await useApp.getState().newProject("A");
    useApp.getState().mutate((p) => ({ ...p, name: "A edited" }));
    await useApp.getState().newProject("B");
    useApp.getState().mutate((p) => ({ ...p, name: "B edited" }));
    expect((await db.get<{ name: string }>(`project:${a.id}`))!.name).toBe("A edited");
  });
  it("a save still on its way does not bring a deleted project back", async () => {
    const a = await useApp.getState().newProject("A"); await useApp.getState().newProject("B");
    await useApp.getState().openProject(a.id);
    useApp.getState().mutate((p) => ({ ...p, name: "A edited" }));
    await useApp.getState().deleteProject(a.id);
    expect((await db.get<ProjectIndexItem[]>("projects:index"))!.map((i) => i.name)).toEqual(["B"]);
    expect(await db.get(`project:${a.id}`)).toBeUndefined();
  });
  it("keeps a project another tab added to the list", async () => {
    const other = { id: "p_other", name: "Other tab", updatedAt: "2026-01-01T00:00:00.000Z" } as ProjectIndexItem;
    await db.set("projects:index", [other]);
    await useApp.getState().newProject("Mine");
    expect((await db.get<ProjectIndexItem[]>("projects:index"))!.map((i) => i.name)).toEqual(["Mine", "Other tab"]);
  });
});
