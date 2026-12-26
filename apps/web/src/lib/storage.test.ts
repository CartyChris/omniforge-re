import { beforeEach, describe, expect, it, vi } from "vitest";

/** A fake browser store: `data` is shared by every connection (as between tabs); a connection can be dropped. */
const fake = vi.hoisted(() => ({ data: new Map<string, unknown>(), dropped: 0, opened: 0 }));
vi.mock("idb-keyval", () => {
  const use = (s: { n: number }) => { if (s.n <= fake.dropped) throw Object.assign(new Error("The database connection is closing."), { name: "InvalidStateError" }); };
  return {
    createStore: () => ({ n: ++fake.opened }),
    get: async (k: string, s: { n: number }) => { use(s); return fake.data.get(k); },
    set: async (k: string, v: unknown, s: { n: number }) => { use(s); if (typeof v === "function") throw Object.assign(new Error("could not be cloned"), { name: "DataCloneError" }); fake.data.set(k, v); },
    update: async (k: string, fn: (v: unknown) => unknown, s: { n: number }) => { use(s); fake.data.set(k, fn(fake.data.get(k))); },
    del: async (k: string, s: { n: number }) => { use(s); fake.data.delete(k); },
    keys: async (s: { n: number }) => { use(s); return [...fake.data.keys()]; },
    values: async () => [], getMany: async () => [],
  };
});

const fresh = async () => { vi.resetModules(); return import("./storage"); };
beforeEach(() => { fake.data.clear(); vi.stubGlobal("indexedDB", {}); });

describe("db", () => {
  it("reconnects when the browser drops the connection, instead of keeping work in memory only", async () => {
    const { db, unsavedKeys } = await fresh();
    await db.set("a", 1);
    fake.dropped = fake.opened;
    await db.set("a", 2);
    expect(fake.data.get("a")).toBe(2);
    expect(db.persistent()).toBe(true); expect(unsavedKeys()).toEqual([]);
  });
  it("one value that can't be stored does not stop later saves", async () => {
    const { db } = await fresh();
    await db.set("bad", () => 1); await db.set("good", "x");
    expect(fake.data.get("good")).toBe("x"); expect(db.persistent()).toBe(true);
  });
  it("update keeps what another tab wrote", async () => {
    const a = await fresh(); const b = await fresh();
    await a.db.update<string[]>("list", (c) => [...(c ?? []), "a"]); await b.db.update<string[]>("list", (c) => [...(c ?? []), "b"]);
    expect(await a.db.get("list")).toEqual(["a", "b"]);
  });
});
