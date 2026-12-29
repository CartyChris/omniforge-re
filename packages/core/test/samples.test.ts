/** The files behind "Or try a sample": what is committed is what samples.ts makes, small, ours, and each shows what it is there to show. */
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { packageOf } from "../src/analyze/package/summary";
import { readUpload } from "../src/analyze/package/index";
import { investigateSource } from "../src/analyze/sourceInvestigation";
import { SAMPLE_FILES } from "./samples";

const DIR = new URL("../../../apps/web/public/samples/", import.meta.url), MARK = "Sample made for OmniForge";
if (process.env.UPDATE_SAMPLES) { fs.mkdirSync(DIR, { recursive: true }); for (const [name, make] of Object.entries(SAMPLE_FILES)) fs.writeFileSync(new URL(name, DIR), make()); }
/** The same path an upload takes in the app. */
const analyse = async (name: string) => { const u = await readUpload(name, new Uint8Array(fs.readFileSync(new URL(name, DIR))), { whole: true }); return investigateSource(name, u.inputs, { kind: "archive", origin: name, package: u.package }); };

describe("the committed samples", () => {
  it("are exactly what the builder makes, and nothing else is there", () => {
    expect(fs.readdirSync(DIR).sort()).toEqual(Object.keys(SAMPLE_FILES).sort());
    for (const [name, make] of Object.entries(SAMPLE_FILES)) expect(Buffer.from(make()).equals(fs.readFileSync(new URL(name, DIR))), name).toBe(true);
  });
  it("are small and say that they are ours", () => {
    let total = 0;
    for (const name of Object.keys(SAMPLE_FILES)) { const b = fs.readFileSync(new URL(name, DIR)); total += b.length; expect(b.length, name).toBeLessThan(60_000); expect(b.includes(MARK), name).toBe(true); }
    expect(total).toBeLessThan(150_000);
  });
});

describe("what each sample shows", () => {
  it("Android app: identity, permissions, a link that opens it, libraries, signer and code", async () => {
    const p = packageOf(await analyse("pocket-garden.apk"))!; const fact = (k: string) => p.facts.find((f) => f.key === k)?.value;
    expect([p.kind, p.name, fact("id"), fact("version")]).toEqual(["android", "Pocket Garden", "example.pocketgarden", "1.2.0"]); expect(fact("minSdk")).toMatch(/^26\b/); expect(fact("targetSdk")).toMatch(/^35\b/);
    expect(p.permissions.filter((x) => x.risk === "sensitive").map((x) => x.name)).toEqual(expect.arrayContaining(["android.permission.CAMERA", "android.permission.ACCESS_COARSE_LOCATION"])); expect(p.permissions).toHaveLength(4);
    expect(p.entryPoints.filter((x) => x.exposed).map((x) => x.name)).toContain("pocketgarden://plant"); expect(p.sdks.map((s) => s.name)).toEqual(expect.arrayContaining(["OkHttp", "Room", "Sentry", "Kotlin"]));
    expect(p.signing).toEqual([expect.objectContaining({ subject: "CN=Sample made for OmniForge, O=OmniForge", validTo: "2051-12-23T15:25:18Z", verified: false })]); expect(p.codeTree.length).toBeGreaterThan(3);
  });
  it("Electron app: a risky window setting, the messages it takes and where updates come from", async () => {
    const inv = await analyse("recipe-box.zip"), p = packageOf(inv)!; expect([p.kind, p.name]).toEqual(["electron", "Recipe Box"]);
    expect(p.facts.map((f) => [f.key, f.value])).toEqual(expect.arrayContaining([["version", "2.4.1"], ["electronVersion", "33.2.0"], ["updateFeed", "https://updates.recipebox.example/stable"]]));
    expect(inv.findings.map((f) => f.title)).toEqual(expect.arrayContaining(["Web pages in this app can use Node.js", "Opens addresses that are worked out while it runs"])); expect(p.entryPoints.filter((x) => x.exposed).map((x) => x.name)).toEqual(["recipebox://"]);
    expect(inv.dependencies).toContainEqual(expect.objectContaining({ name: "recipe-units", version: "1.0.3" }));
  });
  it("API recording: endpoints with their shapes, and no token kept", async () => {
    const inv = await analyse("pocket-garden.har"); expect(packageOf(inv)).toBeUndefined();
    expect(inv.endpoints.map((e) => `${e.method} ${e.shape?.pathTemplate}`).sort()).toEqual(["DELETE /v1/plants/{plantId}", "GET /v1/plants", "GET /v1/plants/{plantId}", "GET /v1/schedule", "PATCH /v1/plants/{plantId}", "POST /v1/plants"]);
    expect(inv.endpoints.every((e) => e.shape?.auth === "bearer")).toBe(true); expect(JSON.stringify(inv)).not.toContain("sample-not-a-real-token");
  });
  it("requirements PDF: every numbered requirement and the user story", async () => {
    const inv = await analyse("pocket-garden-requirements.pdf"), told = inv.evidence.map((e) => `${e.summary} ${e.snippet ?? ""}`).join("\n");
    for (let i = 1; i <= 7; i++) expect(told).toContain(`REQ-${i}`); expect(told).toContain("As a frequent traveller"); expect(inv.features.map((f) => f.name)).toEqual(expect.arrayContaining(["Plants", "Reminders", "Quality"]));
  });
  it("minified script: valid code, and the addresses it calls", async () => {
    const inv = await analyse("watering.min.js"); expect(inv.files.map((f) => [f.path, f.language])).toEqual([["watering.min.js", "JavaScript"]]);
    const scope: Record<string, any> = {}; new Function("window", inv.files[0]!.content!)(scope); // our own file: does it really run?
    const garden = scope.PocketGarden; expect(garden.litresFor({ name: "Basil" }, 20)).toBe(0.2); expect(garden.litresFor({ name: "Fern" }, 30)).toBe(0.75); expect(garden.daysDry({ lastWatered: "2026-01-01T00:00:00Z" }, new Date("2026-01-04T00:00:00Z"))).toBe(3);
    expect(inv.endpoints.length).toBeGreaterThan(0);
  });
});
