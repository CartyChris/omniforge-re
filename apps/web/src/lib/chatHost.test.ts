import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Investigation } from "@omniforge/core";

const h = vi.hoisted(() => ({ files: {} as Record<string, string>, runs: [] as string[][], fail: "", asked: 0, state: { jobs: {} as Record<string, any>, project: { investigations: [] as any[] }, settings: { localOnly: false } } }));
vi.mock("./store", () => ({ useApp: { getState: () => h.state, subscribe: () => () => {} } }));
vi.mock("./analyze", () => ({
  analyzeWebsites: async () => "", analyzeFiles: async (picked: { path: string }[], name: string) => {
    const id = `inv${h.runs.push(picked.map((p) => p.path))}`; const bad = name === h.fail;
    if (!bad) h.state.project.investigations.push({ id, name });
    h.state.jobs[id] = bad ? { status: "error", error: "damaged" } : { status: "done", investigationId: id }; return id;
  },
}));
vi.mock("./repoSnapshot", () => ({ fetchRepoSnapshot: async () => ({ files: [] }) }));
vi.mock("./approvals", () => ({ requestApproval: async () => { h.asked++; return false; } }));
vi.mock("./ai", () => ({ runPlan: async () => [], projectFS: () => { const waiting: Record<string, string> = {}; return { read: (p: string) => h.files[p], write: (p: string, c: string) => { waiting[p] = c; }, list: () => Object.keys(h.files), remove: () => {}, flush: async () => { Object.assign(h.files, waiting); } }; } }));
vi.mock("./teams", () => ({ teamsHost: () => undefined }));
vi.mock("./packs", () => ({ usePacks: { getState: () => ({ packs: [], load: async () => {} }) } }));
vi.mock("./specialists", () => ({ specialistFetch: () => undefined }));
vi.mock("./runtimes/godbolt", () => ({ hasRemoteConsent: () => false }));
const { chatHost } = await import("./chatHost"); // after the mocks

const host = (...paths: string[]) => chatHost(paths.map((path) => ({ path, file: new File(["x"], path) })));
beforeEach(() => { h.files = {}; h.runs = []; h.fail = ""; h.asked = 0; h.state.jobs = {}; h.state.project.investigations = []; });

describe("chat attachments", () => {
  it("analyses each app package on its own and the other files together", async () => {
    const r = (await host("app.apk", "spec.pdf", "traffic.har").analyzeAttachments!({})) as Investigation[];
    expect(h.runs).toEqual([["app.apk"], ["spec.pdf", "traffic.har"]]); expect(r.map((i) => i.name)).toEqual(["app.apk", "2 attached files"]);
  });
  it("says which one failed, and still analyses the rest", async () => {
    h.fail = "app.apk"; await expect(host("app.apk", "spec.pdf").analyzeAttachments!({})).rejects.toThrow("app.apk: damaged. The other attachments were analysed: inv2");
    expect(h.runs).toEqual([["app.apk"], ["spec.pdf"]]);
  });
});

it("a file from api_spec is in the workspace when the tool returns, without a question", async () => {
  await host().saveFile!("api-kit/x/openapi.json", "{}"); expect(h.files).toEqual({ "api-kit/x/openapi.json": "{}" }); expect(h.asked).toBe(0);
});
