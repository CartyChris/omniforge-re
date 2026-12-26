import { beforeEach, describe, expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";
import { createProject, exportProject } from "@omniforge/core";
import { readBackup, restoreBackup } from "./backup";
import { db } from "./storage";
import { useApp, type ProjectIndexItem } from "./store";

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
  it("does not replace the open project's newer, not yet saved edits", async () => {
    const p = { ...proj("Alpha"), updatedAt: "2026-01-02T00:00:00.000Z" };
    useApp.setState({ project: { ...p, name: "Edited", updatedAt: "2026-01-03T00:00:00.000Z" } });
    expect(await restoreBackup(zipSync({ "a.omniforge.zip": exportProject(p) }))).toMatchObject({ projects: 0, skipped: 1 });
    expect(useApp.getState().project!.name).toBe("Edited");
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
