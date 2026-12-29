import { afterEach, describe, expect, it, vi } from "vitest";
import type { Investigation, ModelInfo } from "@omniforge/core";

// only the parts used here, from their own files: the whole index is not needed to read a picture
vi.mock("@omniforge/core", async () => {
  const remake = await import("../../../../packages/core/src/remake/remake"), att = await import("../../../../packages/core/src/ai/attachments"), collect = await import("../../../../packages/core/src/ai/types"), content = await import("../../../../packages/core/src/ai/orchestrator"), util = await import("../../../../packages/core/src/util/index");
  return { ...remake, ...att, ...collect, ...content, ...util, investigateSource: async () => ({}) };
});
const h = vi.hoisted(() => ({ models: [] as unknown[], localOnly: false, saved: [] as unknown[], jobs: {} as Record<string, any>, replies: [] as (string | Error)[], asked: [] as any[], toasts: [] as string[], colour: [10, 127, 90, 255] }));
vi.mock("sonner", () => ({ toast: { success: (m: string) => h.toasts.push(m), info: (m: string) => h.toasts.push(m) } }));
vi.mock("./repoSnapshot", () => ({ fetchRepoSnapshot: async () => ({}) }));
vi.mock("./github", () => ({ ghToken: async () => undefined }));
vi.mock("./store", () => {
  const state = {
    get models() { return h.models; }, get settings() { return { localOnly: h.localOnly }; }, saveInvestigation: (i: unknown) => h.saved.push(i),
    startJob: (j: any) => { h.jobs[j.id] = { ...j, status: "running", log: [] }; }, patchJob: (id: string, p: object) => Object.assign(h.jobs[id], p), logJob: (id: string, m: string) => h.jobs[id].log.push(m),
  };
  return { useApp: { getState: () => state } };
});
vi.mock("./ai", () => ({
  pickModel: () => { const m = (h.models as ModelInfo[]).find((x) => x.capabilities.includes("vision") && (!h.localOnly || x.local)); return m ? { model: m, reasons: [] } : null; },
  loadProviders: async () => ({ providers: [{ id: "p", async *chat(req: unknown) { h.asked.push(req); const r = h.replies.shift() ?? ""; if (r instanceof Error) throw r; yield { type: "text", text: r }; yield { type: "done", finish: "stop" }; } }] }),
}));
// imported here, not at the top: the modules above are replaced before anything real is loaded
const { analyzeScreenshots, isScreenshots, MAX_SCREENS } = await import("./visualAnalysis");
const { screenshotInvestigation } = await import("./remake");

const VISION = { id: "v1", name: "Vision One", provider: "p", capabilities: ["chat", "vision"], local: false };
const pic = (path: string, bytes = 100) => ({ path, file: new File([new Uint8Array(bytes)], path, { type: "image/png" }) });
const reply = (title: string, texts: string[] = []) => JSON.stringify({ title, summary: `${title} screen`, texts, features: [{ name: `Use ${title}`, description: "x" }] });
const done = async (id: string) => { await vi.waitFor(() => expect(h.jobs[id].status).not.toBe("running")); return { job: h.jobs[id], inv: h.saved.at(-1) as Investigation | undefined }; };

vi.stubGlobal("createImageBitmap", async (f: File) => { if (f.name.startsWith("bad")) throw new Error("decode"); return { width: 640, height: 480, close() {} }; });
vi.stubGlobal("document", { createElement: () => ({ width: 0, height: 0, getContext: () => ({ drawImage() {}, getImageData: (_x: number, _y: number, w: number, hh: number) => ({ data: Uint8ClampedArray.from({ length: w * hh * 4 }, (_, i) => h.colour[i % 4]!) }) }) }) });
afterEach(() => { h.models = []; h.localOnly = false; h.saved = []; h.jobs = {}; h.replies = []; h.asked = []; h.toasts = []; });

describe("screenshots on Analyze", () => {
  it("only takes over when everything picked is a picture", () => {
    expect(isScreenshots([pic("a.PNG"), pic("dir/b.jpeg")])).toBe(true); expect(isScreenshots([pic("a.png"), pic("index.html")])).toBe(false); expect(isScreenshots([])).toBe(false); expect(isScreenshots([pic("logo.svg")])).toBe(false);
  });
  it("describes each picture with the vision model and merges them into one investigation", async () => {
    h.models = [VISION]; h.replies = [reply("Home", ["Settings"]), reply("Settings")];
    const { job, inv } = await done(analyzeScreenshots([pic("home.png"), pic("settings.png")]));
    expect(job.status).toBe("done"); expect(h.saved).toHaveLength(1); expect(job.investigationId).toBe(inv!.id);
    expect(h.asked).toHaveLength(2); expect(JSON.stringify(h.asked[0])).toContain("Describe this user-interface screenshot");
    expect(inv!.pages.map((p) => p.title)).toEqual(["Home", "Settings"]); expect(inv!.features.map((f) => f.name)).toEqual(["Use Home", "Use Settings", "Moving between screens"]);
    expect(inv!.limitations[0]).toContain("Vision One"); expect(inv!.designTokens!.colors[0]).toEqual({ value: "#0a7f5a", count: 2 });
  });
  it("without a vision model: measures on the device, asks nobody, and says what to connect", async () => {
    h.models = [{ ...VISION, capabilities: ["chat"] }];
    const { job, inv } = await done(analyzeScreenshots([pic("home.png")]));
    expect(job.status).toBe("done"); expect(h.asked).toEqual([]); expect(inv!.features).toEqual([]);
    expect(inv!.evidence.map((e) => [e.kind, e.summary])).toEqual([["observed", "home.png: 640 × 480 pixels; most of it is #0a7f5a (100%)"]]);
    for (const t of [job.log[0], inv!.limitations.at(-1), h.toasts[0]]) expect(t).toMatch(/connect a vision-capable model in AI Studio → Providers/);
  });
  it("explains local-only mode instead of asking for a model that is already there", async () => {
    h.models = [VISION]; h.localOnly = true;
    const { inv } = await done(analyzeScreenshots([pic("home.png")])); expect(h.asked).toEqual([]); expect(inv!.limitations.at(-1)).toMatch(/local-only mode is on/);
  });
  it("goes on when one picture is broken or one answer fails, and names them", async () => {
    h.models = [VISION]; h.replies = [new Error("rate limit"), reply("Third")];
    const { job, inv } = await done(analyzeScreenshots([pic("bad.png"), pic("second.png"), pic("third.png")]));
    expect(job.status).toBe("done"); expect(inv!.limitations).toEqual(expect.arrayContaining(["bad.png: it could not be opened as a picture", "second.png: not described: rate limit"])); expect(inv!.pages[2]!.title).toBe("Third");
  });
  it("fails plainly when no picture opens, and caps how many are sent", async () => {
    const a = await done(analyzeScreenshots([pic("bad.png")])); expect(a.job).toMatchObject({ status: "error", error: "bad.png: it could not be opened as a picture" }); expect(h.saved).toEqual([]);
    h.models = [VISION]; h.replies = Array.from({ length: 30 }, (_, i) => reply(`S${i}`));
    const b = await done(analyzeScreenshots(Array.from({ length: 25 }, (_, i) => pic(`${i}.png`)))); expect(h.asked).toHaveLength(MAX_SCREENS); expect(b.inv!.limitations[0]).toBe("Only the first 20 of 25 pictures were analysed.");
  });
  it("saves nothing after Cancel", async () => {
    h.models = [VISION]; h.replies = [reply("Home"), reply("Two")];
    const id = analyzeScreenshots([pic("home.png"), pic("two.png")]); h.jobs[id].abort.abort(); h.jobs[id].status = "cancelled";
    await new Promise((r) => setTimeout(r, 20)); expect(h.saved).toEqual([]); expect(h.jobs[id].status).toBe("cancelled");
  });
  it("Remake's single screenshot still works on its own", async () => {
    await expect(screenshotInvestigation({ name: "a.png", dataUrl: "data:image/png;base64,AA==" })).rejects.toThrow(/needs a vision-capable model/);
    h.models = [VISION]; h.replies = [reply("Home")];
    const inv = await screenshotInvestigation({ name: "a.png", dataUrl: "data:image/webp;base64,AA==" }); expect(inv.name).toBe("Home (screenshot)"); expect(h.saved).toHaveLength(1); expect(JSON.stringify(h.asked[0])).toContain("image/webp");
  });
});
