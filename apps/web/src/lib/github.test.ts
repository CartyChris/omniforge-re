import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ createRepo: vi.fn(), commitFiles: vi.fn(), asked: [] as string[] }));
vi.mock("@omniforge/core", () => ({ github: { createRepo: m.createRepo, commitFiles: m.commitFiles }, vercel: {} }));
vi.mock("./vault", () => ({ vault: { get: async () => "tok" } }));
vi.mock("./net", () => ({ smartFetch: () => fetch }));
vi.mock("./store", () => ({ useApp: { getState: () => ({}) } }));
vi.mock("./approvals", () => ({ requestApproval: async (r: { title: string }) => { m.asked.push(r.title); return true; } }));
vi.mock("./audit", () => ({ audit: async () => undefined }));

const files = [{ path: "a.txt", data: "a" }];
let publish: typeof import("./github").publishToGitHub;
beforeEach(async () => { vi.resetModules(); m.createRepo.mockReset().mockResolvedValue({ full_name: "me/app" }); m.commitFiles.mockReset(); m.asked.length = 0; publish = (await import("./github")).publishToGitHub; });

describe("publishToGitHub", () => {
  it("a commit that fails after the repository was created says so, and the retry fills that repository", async () => {
    m.commitFiles.mockRejectedValueOnce(new Error("offline")).mockResolvedValue({ sha: "s" });
    await expect(publish("app", files)).rejects.toThrow(/me\/app was created, but the files were not committed: offline/);
    expect(await publish("app", files)).toMatchObject({ repo: "me/app" });
    expect(m.createRepo).toHaveBeenCalledTimes(1);
    expect(m.asked).toEqual(["Create GitHub repository “app”?", "Commit to me/app?"]);
  });
  it("starts over when that repository is gone, and creates a new one after a success", async () => {
    m.commitFiles.mockRejectedValueOnce(Object.assign(new Error("gone"), { status: 404 })).mockResolvedValue({ sha: "s" });
    await expect(publish("app", files)).rejects.toThrow(/gone/);
    await publish("app", files); await publish("app", files);
    expect(m.createRepo).toHaveBeenCalledTimes(3);
  });
});
