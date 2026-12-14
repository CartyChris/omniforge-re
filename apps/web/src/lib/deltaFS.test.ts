import { describe, expect, it } from "vitest";
import { deltaFS } from "./deltaFS";

type Files = Record<string, string>;
/** two projects, one open at a time, like the app's store */
function world() {
  const w = { open: "a", projects: { a: { "index.html": "<h1>A</h1>", "notes.md": "a" } as Files, b: { "readme.md": "b" } as Files }, failNext: false };
  const fsFor = (id: "a" | "b") => deltaFS({
    current: () => (w.open === id ? w.projects[id] : undefined),
    apply: async (fn) => { if (w.failNext) { w.failNext = false; throw new Error("quota"); } w.projects[id] = fn(w.projects[id]); },
    delayMs: 10_000,
  });
  return { w, fsFor };
}

describe("deltaFS (agent runs write only their own changes)", () => {
  it("keeps an edit the user made while the run was going", async () => {
    const { w, fsFor } = world();
    const fs = fsFor("a");
    fs.write("app.js", "run");
    w.projects.a = { ...w.projects.a, "notes.md": "user edit", "user.txt": "new" };
    await fs.flush();
    expect(w.projects.a).toEqual({ "index.html": "<h1>A</h1>", "notes.md": "user edit", "user.txt": "new", "app.js": "run" });
  });

  it("reads see the project's current files plus the run's pending changes", () => {
    const { w, fsFor } = world();
    const fs = fsFor("a");
    w.projects.a = { ...w.projects.a, "late.txt": "x" };
    fs.write("app.js", "run"); fs.remove("notes.md");
    expect(fs.read("late.txt")).toBe("x");
    expect(fs.read("app.js")).toBe("run");
    expect(fs.read("notes.md")).toBeUndefined();
    expect(fs.list()).toEqual(["app.js", "index.html", "late.txt"]);
    expect(fs.pending()).toBe(2);
  });

  it("writes go to the project the run started in, even after switching project", async () => {
    const { w, fsFor } = world();
    const fs = fsFor("a");
    fs.write("app.js", "one");
    w.open = "b";
    fs.write("more.js", "two");
    expect(fs.read("app.js")).toBe("one"); // still readable while another project is open
    expect(fs.read("index.html")).toBe("<h1>A</h1>");
    await fs.flush();
    expect(w.projects.b).toEqual({ "readme.md": "b" });
    expect(w.projects.a["app.js"]).toBe("one");
    expect(w.projects.a["more.js"]).toBe("two");
  });

  it("removes only what the run removed", async () => {
    const { w, fsFor } = world();
    const fs = fsFor("a");
    fs.remove("notes.md");
    w.projects.a = { ...w.projects.a, "index.html": "<h1>user</h1>" };
    await fs.flush();
    expect(w.projects.a).toEqual({ "index.html": "<h1>user</h1>" });
  });

  it("a change applied once is not re-applied over later user edits", async () => {
    const { w, fsFor } = world();
    const fs = fsFor("a");
    fs.write("app.js", "run"); await fs.flush();
    w.projects.a = { ...w.projects.a, "app.js": "user fixed it" };
    fs.write("other.js", "x"); await fs.flush();
    expect(w.projects.a["app.js"]).toBe("user fixed it");
  });

  it("a save that fails is kept and retried on the next flush", async () => {
    const { w, fsFor } = world();
    const fs = fsFor("a");
    fs.write("app.js", "run");
    w.failNext = true;
    await fs.flush();
    expect(w.projects.a["app.js"]).toBeUndefined();
    expect(fs.pending()).toBe(1);
    await fs.flush();
    expect(w.projects.a["app.js"]).toBe("run");
    expect(fs.pending()).toBe(0);
  });
});
