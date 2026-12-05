import { describe, expect, it } from "vitest";
import { addTag, allTags, buildActivity, deriveQuickStart, filterInvestigations, isShipAction, normalizeTag, quickStartProgress, relTime, removeTag, sortPinnedFirst } from "../src/index.js";

const fresh = { models: 0, providers: 0, investigations: [], featuresOpened: false, aiChats: 0, workspaceFiles: 0, deployments: 0, exported: false };

describe("quick-start checklist", () => {
  it("is 0 of 6 on a fresh profile, with the first step next", () => {
    const p = quickStartProgress(deriveQuickStart(fresh));
    expect(p).toMatchObject({ done: 0, total: 6, ratio: 0, complete: false });
    expect(p.next?.id).toBe("model");
  });
  it("derives each step from real state", () => {
    const s = deriveQuickStart({ ...fresh, investigations: [{ status: "running" }] });
    expect(s.find((x) => x.id === "analyse")!.done).toBe(false); // only a finished analysis counts
    const all = deriveQuickStart({ models: 2, providers: 1, investigations: [{ status: "done" }], featuresOpened: true, aiChats: 1, workspaceFiles: 3, deployments: 0, exported: true });
    expect(quickStartProgress(all)).toMatchObject({ done: 6, complete: true, ratio: 1, next: undefined });
    expect(deriveQuickStart({ ...fresh, deployments: 1 }).find((x) => x.id === "ship")!.done).toBe(true);
    for (const st of all) expect(st.to).toMatch(/^\//);
  });
  it("recognises export/deploy audit actions", () => {
    expect(isShipAction("project exported")).toBe(true);
    expect(isShipAction("netlify deploy ready")).toBe(true);
    expect(isShipAction("analysis started")).toBe(false);
  });
});

describe("pin + tag", () => {
  const invs = [
    { id: "a", name: "Alpha", startedAt: "2026-01-01", tags: ["shop"] },
    { id: "b", name: "Beta", startedAt: "2026-03-01" },
    { id: "c", name: "Gamma", startedAt: "2026-02-01", pinned: true, tags: ["shop", "client-x"] },
  ];
  it("normalises and de-duplicates tags", () => {
    expect(normalizeTag("  Client  X ")).toBe("client-x");
    expect(normalizeTag("   ")).toBeNull();
    expect(addTag(["shop"], "Shop")).toEqual(["shop"]);
    expect(addTag(undefined, "new")).toEqual(["new"]);
    expect(removeTag(["a", "b"], "a")).toEqual(["b"]);
  });
  it("sorts pinned first, then newest", () => {
    expect(sortPinnedFirst(invs).map((i) => i.id)).toEqual(["c", "b", "a"]);
    expect(invs.map((i) => i.id)).toEqual(["a", "b", "c"]); // not mutated
  });
  it("filters by tag and query", () => {
    expect(filterInvestigations(invs, { tag: "shop" }).map((i) => i.id)).toEqual(["c", "a"]);
    expect(filterInvestigations(invs, { tag: "client-x" }).map((i) => i.id)).toEqual(["c"]);
    expect(filterInvestigations(invs, { q: "bet" }).map((i) => i.id)).toEqual(["b"]);
    expect(filterInvestigations(invs, { q: "client" }).map((i) => i.id)).toEqual(["c"]);
    expect(filterInvestigations(invs, { tag: null }).length).toBe(3);
  });
  it("lists tags by use", () => {
    expect(allTags(invs)).toEqual([{ tag: "shop", count: 2 }, { tag: "client-x", count: 1 }]);
  });
});

describe("activity timeline", () => {
  it("merges audit entries and finished jobs, newest first, capped", () => {
    const audit = Array.from({ length: 20 }, (_, i) => ({ t: 1000 + i, action: i % 2 ? "analysis started" : "project exported", detail: `d${i}` }));
    const jobs = [{ id: "j1", label: "example.com", status: "done", endedAt: 5000, investigationId: "inv1" }, { id: "j2", label: "x", status: "running" }];
    const out = buildActivity(audit, jobs, 15);
    expect(out).toHaveLength(15);
    expect(out[0]).toMatchObject({ kind: "job", title: "Analysis complete", ok: true, to: "/investigations/inv1" });
    expect(out[1]).toMatchObject({ kind: "analysis", title: "Analysis started", t: 1019 });
    expect(out.some((x) => x.detail === "x")).toBe(false); // running jobs are not listed
    expect(new Set(out.map((x) => x.id)).size).toBe(15);
  });
  it("formats relative times", () => {
    const now = 10_000_000;
    expect(relTime(now - 5_000, now)).toBe("just now");
    expect(relTime(now - 120_000, now)).toBe("2 min ago");
    expect(relTime(now - 3 * 3600_000, now)).toBe("3 h ago");
    expect(relTime(now - 2 * 86400_000, now)).toBe("2 d ago");
  });
});
