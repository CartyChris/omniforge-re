import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createProject, exportProject, type Project } from "@omniforge/core";

/** One browser: a store and localStorage shared by every tab (each tab is a fresh copy of the modules). */
const idb = vi.hoisted(() => ({ data: new Map<string, unknown>(), full: (_k: string): boolean => false }));
vi.mock("idb-keyval", () => ({
  createStore: (name: string) => ({ name }),
  get: async (k: string, s: { name: string }) => structuredClone(idb.data.get(`${s.name}/${k}`)),
  set: async (k: string, v: unknown, s: { name: string }) => { if (idb.full(k)) throw Object.assign(new Error("full"), { name: "QuotaExceededError" }); idb.data.set(`${s.name}/${k}`, structuredClone(v)); },
  update: async (k: string, fn: (v: unknown) => unknown, s: { name: string }) => { idb.data.set(`${s.name}/${k}`, structuredClone(fn(structuredClone(idb.data.get(`${s.name}/${k}`))))); },
  del: async (k: string, s: { name: string }) => { idb.data.delete(`${s.name}/${k}`); },
  keys: async (s: { name: string }) => [...idb.data.keys()].filter((k) => k.startsWith(`${s.name}/`)).map((k) => k.slice(s.name.length + 1)),
  values: async (s: { name: string }) => [...idb.data.entries()].filter(([k]) => k.startsWith(`${s.name}/`)).map(([, v]) => structuredClone(v)),
  getMany: async (ks: string[], s: { name: string }) => ks.map((k) => structuredClone(idb.data.get(`${s.name}/${k}`))),
}));

const tab = async () => { vi.resetModules(); return (await import("./store")).useApp; };
const stored = (id: string) => idb.data.get(`omniforge/project:${id}`) as Project | undefined;
const list = () => (idb.data.get("omniforge/projects:index") as { id: string; name: string }[]).map((i) => i.name);
const describeAs = (d: string) => (p: Project) => { vi.setSystemTime(Date.now() + 1000); return { ...p, description: d }; };
/** Save now (switching to a project that doesn't exist only flushes). */
const save = async (t: Awaited<ReturnType<typeof tab>>) => { await t.getState().openProject("none"); };

beforeEach(() => {
  idb.data.clear(); idb.full = () => false;
  const m = new Map<string, string>();
  vi.stubGlobal("indexedDB", {});
  vi.stubGlobal("localStorage", { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) });
  vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2026-01-01T00:00:00Z") });
});

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("two tabs with the same project open", () => {
  it("keeps both versions, in one copy however often they take turns", async () => {
    const a = await tab(); const p = await a.getState().newProject("Work");
    const b = await tab(); await b.getState().openProject(p.id);
    b.getState().mutate(describeAs("b1")); await save(b);
    a.getState().mutate(describeAs("a1")); await save(a);
    expect(stored(p.id)!.description).toBe("a1");
    expect(list().sort()).toEqual(["Work", "Work (from another tab)"]);
    b.getState().mutate(describeAs("b2")); await save(b);
    a.getState().mutate(describeAs("a2")); await save(a);
    a.getState().mutate(describeAs("a3")); await save(a);
    expect(list().length).toBe(3); // the project, plus one copy per tab
    const texts = [...idb.data.entries()].filter(([k]) => k.startsWith("omniforge/project:")).map(([, v]) => (v as Project).description).sort();
    expect(texts).toEqual(["a1", "a3", "b2"]);
  });
  it("does not replace the other tab's version when there is no room to keep it", async () => {
    const a = await tab(); const p = await a.getState().newProject("Work");
    const b = await tab(); await b.getState().openProject(p.id);
    b.getState().mutate(describeAs("b1")); await save(b);
    idb.full = (k) => k.startsWith("project:");
    a.getState().mutate(describeAs("a1")); await save(a);
    expect(stored(p.id)!.description).toBe("b1");
    expect(a.getState().project!.description).toBe("a1");
    await a.getState().openProject("none"); await a.getState().openProject(p.id);
    expect(a.getState().project!.description).toBe("a1"); // still here after switching away and back
    idb.full = () => false;
    a.getState().mutate(describeAs("a2")); await save(a);
    expect(stored(p.id)!.description).toBe("a2"); expect(list()).toContain("Work (from another tab)");
    expect([...idb.data.values()].some((v) => (v as Project).description === "b1")).toBe(true);
  });
  it("never writes over a copy the user has started editing", async () => {
    const a = await tab(); const p = await a.getState().newProject("Work");
    const b = await tab(); await b.getState().openProject(p.id);
    b.getState().mutate(describeAs("b1")); await save(b);
    a.getState().mutate(describeAs("a1")); await save(a);
    const c = await tab(); const copy = a.getState().projects.find((i) => i.name.includes("another tab"))!;
    await c.getState().openProject(copy.id); c.getState().mutate(describeAs("edited copy")); await save(c);
    b.getState().mutate(describeAs("b2")); await save(b);
    a.getState().mutate(describeAs("a2")); await save(a);
    expect(stored(copy.id)!.description).toBe("edited copy");
  });
  it("one tab saving again and again makes no copies", async () => {
    const a = await tab(); await a.getState().newProject("Work");
    for (const d of ["1", "2", "3"]) { a.getState().mutate(describeAs(d)); await save(a); }
    expect(list()).toEqual(["Work"]);
  });
});

describe("importing and deleting", () => {
  it("importing an older export keeps the version that is here", async () => {
    const a = await tab(); const p = await a.getState().newProject("Work"); const old = exportProject(p);
    a.getState().mutate(describeAs("later work"));
    await a.getState().importProjectFile(old);
    expect(stored(p.id)!.description).toBe("");
    const copy = a.getState().projects.find((i) => i.name === "Work (before import)")!;
    expect(stored(copy.id)!.description).toBe("later work");
  });
  it("after deleting the open project, new edits are saved even when the next project can't be read", async () => {
    const a = await tab(); const gone = await a.getState().newProject("Gone"); const p = await a.getState().newProject("Work");
    idb.data.delete(`omniforge/project:${gone.id}`);
    await a.getState().deleteProject(p.id);
    const now = a.getState().project!; expect(now.id).not.toBe(p.id);
    a.getState().mutate(describeAs("new")); await save(a);
    expect(stored(now.id)!.description).toBe("new");
  });
});

describe("start-up", () => {
  it("brings back a stored project that fell off the list, and opens a readable one", async () => {
    const lost = createProject("Lost"); const ok = createProject("Fine");
    idb.data.set(`omniforge/project:${lost.id}`, lost); idb.data.set(`omniforge/project:${ok.id}`, ok);
    idb.data.set("omniforge/projects:index", [{ id: "prj_unreadable", name: "Unreadable", updatedAt: "" }, { id: ok.id, name: "Fine", updatedAt: ok.updatedAt }]);
    vi.stubGlobal("location", { origin: "http://localhost", search: "", hash: "", hostname: "localhost" });
    vi.stubGlobal("document", { documentElement: { dataset: {}, style: { setProperty() {}, removeProperty() {} }, classList: { toggle() {}, add() {}, remove() {} }, setAttribute() {}, removeAttribute() {} }, querySelector: () => null, addEventListener() {} });
    const a = await tab(); await a.getState().init();
    expect(list()).toEqual(["Unreadable", "Fine", "Lost"]);
    expect(a.getState().project!.name).toBe("Fine");
  });
});
