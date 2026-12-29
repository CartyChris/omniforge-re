/** The capped copy of a package analysis that is saved with the investigation, and everything that reads it: search, comparison of two versions. */
import { describe, expect, it } from "vitest";
import { emptyPackage, readUpload, type PackageAnalysis } from "../src/analyze/package/index";
import { mergePackageAnalysis } from "../src/analyze/package/merge";
import { PACKAGE_CAPS, packageOf, packagePassages, packageTitle, permissionsRead, summarizePackage, type PackageList } from "../src/analyze/package/summary";
import { CHANGE_AREAS, changeAreaLabel, whatChanged } from "../src/analyze/changes";
import { investigateSource } from "../src/analyze/sourceInvestigation";
import { CHUNK_TAB, investigationChunks, relevantContext, searchInvestigations } from "../src/ai/retrieval";
import { buildSections, renderHtml, renderMarkdown } from "../src/report/report";
import type { Investigation } from "../src/schema";
import { gardenApk } from "./samples";

const KEY = ["AKIA", "Z7Q2W4E6R3T5Y2U4"].join("");
const run = async (name: string, bytes: Uint8Array, startedAt = "2026-01-01T00:00:00.000Z"): Promise<Investigation> => { const u = await readUpload(name, bytes, { whole: true }); return { ...(await investigateSource(name, u.inputs, { kind: "archive", origin: name, package: u.package })), startedAt }; };
const pkg = (fill: (p: PackageAnalysis) => void): PackageAnalysis => { const p = emptyPackage("android", "Android app (APK)"); fill(p); return p; };
const base = await investigateSource("app.apk", [], {});
const texts = (r: ReturnType<typeof whatChanged>, area?: string) => r.items.filter((i) => !area || i.area === area).map((i) => i.text);

describe("what is kept", () => {
  it("the merge step keeps the app's structure and drops what is large or stored elsewhere", async () => {
    const inv = await run("garden.apk", gardenApk()), p = packageOf(inv)!;
    expect(Object.keys(inv.package!).sort()).toEqual(["codeTree", "entryPoints", "facts", "kind", "label", "limitations", "name", "permissions", "sdks", "signing"]); expect(packageTitle(p)).toBe("Pocket Garden 1.2.0");
    expect(p.facts.find((f) => f.key === "version")).toEqual({ key: "version", label: "Version", value: "1.2.0", source: "AndroidManifest.xml" }); expect(packageOf(JSON.parse(JSON.stringify(inv)))).toEqual(p);
  });
  it("an investigation of anything else has none", async () => { expect("package" in base).toBe(false); expect(packageOf(base)).toBeUndefined(); expect(investigationChunks(base).some((c) => c.kind === "app")).toBe(false); });
  it("secrets are gone before anything is cut, in every text", () => {
    const long = `${"x".repeat(150)} ${KEY}`; // the cut would leave the first half of the key
    const inv = mergePackageAnalysis(base, pkg((p) => {
      p.name = long; p.facts.push({ key: "id", label: long, value: `${"y".repeat(290)} ${KEY}`, source: long }); p.permissions.push({ name: long, meaning: long, reason: `${"z".repeat(290)} ${KEY}`, risk: "sensitive", source: long }); p.entryPoints.push({ kind: "activity", name: `${"n".repeat(190)} ${KEY}`, exposed: true, detail: long, source: long });
      p.sdks.push({ name: long, category: "ads", version: `1 ${KEY}`, confidence: "low", source: long }); p.signing.push({ scheme: long, subject: KEY, issuer: KEY, teamId: KEY, verified: false, source: KEY }); p.codeTree.push({ name: long, classes: 1 }); p.limitations.push(`${"l".repeat(290)} ${KEY}`);
    }));
    expect(inv.package!.permissions).toHaveLength(1); expect(JSON.stringify(inv.package)).not.toMatch(/AKIA/);
  });
  it("is capped in rows and in text, says how much is missing, and keeps the most telling rows", () => {
    const s = "s".repeat(10_000), n = 5000, i = (k: number) => `${k} ${s}`;
    const out = summarizePackage(pkg((p) => { for (let k = 0; k < n; k++) {
      p.facts.push({ key: i(k), label: s, value: s, source: s }); p.permissions.push({ name: i(k), meaning: s, risk: k === n - 1 ? "sensitive" : "normal", reason: s, source: s }); p.entryPoints.push({ kind: "activity", name: i(k), exposed: k === n - 1, detail: s, source: s });
      p.sdks.push({ name: i(k), category: "other", version: s, confidence: k === n - 1 ? "high" : "low", source: s }); p.signing.push({ scheme: i(k), subject: s, issuer: s, validFrom: s, validTo: s, teamId: s, verified: false, source: s }); p.codeTree.push({ name: i(k), classes: k }); p.limitations.push(i(k));
    } }));
    for (const key of Object.keys(PACKAGE_CAPS) as PackageList[]) { expect(out[key], key).toHaveLength(PACKAGE_CAPS[key]); expect(out.left![key], key).toBe(n - PACKAGE_CAPS[key]); }
    for (const first of [out.permissions[0]!.name, out.entryPoints[0]!.name, out.sdks[0]!.name, out.codeTree[0]!.name]) expect(first.startsWith("4999 ")).toBe(true);
    expect(JSON.stringify(out).length).toBeLessThan(600_000); expect(summarizePackage(out)).toEqual(out); // reading it again loses nothing and counts nothing twice
  });
  it("whatever a project file holds in its place is read without a throw", () => {
    for (const junk of [null, 1, "x", [], {}, { label: 5 }, { label: "" }]) expect(packageOf({ package: junk })).toBeUndefined();
    const p = packageOf({ package: { label: "App", kind: 7, facts: "no", permissions: [null, 3, { name: 4, risk: "worst" }], entryPoints: [{ exposed: "yes", kind: {} }], sdks: [{ name: "X", category: "constructor", confidence: 1 }], signing: {}, codeTree: [{ name: "a", classes: "many" }, { name: "b", classes: Infinity }], limitations: [1, "ok"], left: { sdks: -4, facts: "3" } } })!;
    expect(p.permissions).toEqual([{ name: "", meaning: "", risk: "normal", source: "" }]); expect(p.entryPoints[0]).toMatchObject({ exposed: false, kind: "" }); expect(p.sdks[0]).toMatchObject({ category: "other", confidence: "low" }); expect(p.codeTree.map((c) => c.classes)).toEqual([0, 0]); expect(p.limitations).toEqual(["ok"]); expect(p.left).toEqual({ facts: 3 });
    expect(() => packagePassages(p)).not.toThrow();
  });
  it("an empty permission list counts only when the file that lists them was read", () => {
    expect(permissionsRead(pkg(() => {}))).toBe(false); expect(permissionsRead(pkg((p) => p.facts.push({ key: "version", label: "Version", value: "1", source: "file name" })))).toBe(false); expect(permissionsRead(pkg((p) => p.facts.push({ key: "id", label: "App ID", value: "a.b", source: "AndroidManifest.xml" })))).toBe(true);
  });
});

describe("search", () => {
  it("a question about the app finds the permission, who can open it and who signed it, and the hit opens the App tab", async () => {
    const inv = await run("garden.apk", gardenApk()); const labels = (q: string) => relevantContext(inv, q).hits.filter((h) => h.kind === "app").map((h) => h.label);
    expect(labels("may the app take photos?")).toContain("Permission android.permission.CAMERA"); expect(labels("which deep link opens it from outside")).toContain("Entry point pocketgarden://plant"); expect(labels("who signed the certificate signature")).toContain("Signature (read, not verified)");
    expect(relevantContext(inv, "signature verified").text).toContain("not verified"); const hit = searchInvestigations([inv], "OkHttp networking library").find((h) => h.kind === "app")!; expect(hit.label).toBe("Built with OkHttp"); expect(CHUNK_TAB[hit.kind]).toBe("app");
  });
});

describe("the report", () => {
  it("has a section on the app with everything the tab shows, each row with its file", async () => {
    const inv = await run("garden.apk", gardenApk()); const s = buildSections(inv); expect(s.map((x) => x.n)).toEqual(Array.from({ length: 21 }, (_, i) => i + 1)); const md = s[20]!.md;
    for (const row of ["| App ID | example.pocketgarden | AndroidManifest.xml |", "| android.permission.CAMERA | Take photos and record video | yes |  | AndroidManifest.xml (uses-permission) |", "| pocketgarden://plant | deep link |", "| OkHttp | Networking | unknown |", "by CN=Sample made for OmniForge, O=OmniForge, valid until 2051-12-23T15:25:18Z", "**Signed by (read, not verified)**", "**Code by package**"]) expect(md, row).toContain(row);
    expect(renderMarkdown(inv)).toContain("## 21. App package"); expect(renderHtml(inv)).toContain('<h2 id="s21">21. App package</h2>');
  });
  it("an investigation of anything else keeps its 20 sections", () => { expect(buildSections(base)).toHaveLength(20); expect(renderMarkdown(base)).not.toContain("section 21"); });
  it("an empty list says why, a cut one how much is missing, and markup in names stays text", () => {
    const evil = `<img src=x onerror=alert(1)>|**b**`; const inv = mergePackageAnalysis(base, pkg((p) => { p.name = evil; p.sdks.push({ name: evil, category: "ads", confidence: "low", source: evil }); for (let i = 0; i < 350; i++) p.entryPoints.push({ kind: "activity", name: `A${i}`, exposed: i < 320, source: "m" }); p.limitations.push(evil); }));
    const md = buildSections(inv)[20]!.md; expect(md).toContain("The file that lists them could not be read."); expect(md).toContain("… 250 more not listed here."); expect(md).toContain("\\<img src=x onerror=alert(1)\\>\\|"); expect(md).not.toMatch(/(?<!\\)<img/); expect(renderHtml(inv)).not.toContain("<img"); expect(renderHtml(inv)).toContain("&lt;img");
    const few = mergePackageAnalysis(base, pkg((p) => { for (let i = 0; i < 350; i++) p.entryPoints.push({ kind: "activity", name: `A${i}`, exposed: i < 5, source: "m" }); })); expect(buildSections(few)[20]!.md).not.toContain("more not listed");
  });
});

describe("comparing two versions of an app", () => {
  const later = "2026-02-01T00:00:00.000Z";
  it("version, oldest system, permissions and libraries come from the structure, each once", async () => {
    const a = await run("garden-1.2.0.apk", gardenApk()), b = await run("garden-2.0.0.apk", gardenApk({ version: "2.0.0", code: 20, minSdk: 29, permissions: ["INTERNET", "CAMERA", "RECORD_AUDIO", "POST_NOTIFICATIONS"], libraries: ["okhttp3.OkHttpClient", "androidx.room.RoomDatabase", "kotlin.jvm.internal.Intrinsics", "com.adjust.sdk.Adjust"] }), later);
    const r = whatChanged(b, a); expect(r.sameTarget).toBe(true);
    expect(texts(r, "app")).toEqual(["Version changed: 1.2.0 → 2.0.0", expect.stringMatching(/^Oldest Android version \(API level\) changed: 26\b.* → 29\b/), "Version number changed: 12 → 20"]);
    expect(texts(r, "permission")).toEqual(["New permission: android.permission.RECORD_AUDIO", "Permission gone: android.permission.ACCESS_COARSE_LOCATION"]);
    expect(texts(r, "technology")).toEqual(["New built-in library: Adjust", "Built-in library no longer found: Sentry"]); expect(r.items.find((i) => i.text.endsWith("Adjust"))).toMatchObject({ level: "high", after: expect.stringMatching(/^Analytics; found by /) });
    // every one of them leads to the record it came from, in the right run
    const has = (inv: Investigation, ids: string[]) => ids.length > 0 && ids.every((id) => inv.evidence.some((e) => e.id === id));
    for (const i of r.items.filter((x) => /app|permission|technology/.test(x.area))) { if (i.action !== "added") expect(has(a, i.evidence.before), i.text).toBe(true); if (i.action !== "removed") expect(has(b, i.evidence.after), i.text).toBe(true); }
    expect(CHANGE_AREAS).toContain("app"); expect(changeAreaLabel("app", 1)).toBe("app detail");
  });
  it("the same app twice: nothing changed", async () => { expect(whatChanged(await run("a.apk", gardenApk()), await run("a.apk", gardenApk(), later)).items).toEqual([]); });
  it("an older saved run without the structure is compared by its evidence, as before", async () => {
    const { package: _none, ...a } = await run("garden.apk", gardenApk()); const b = await run("garden.apk", gardenApk({ version: "2.0.0", permissions: ["INTERNET", "CAMERA", "ACCESS_COARSE_LOCATION", "POST_NOTIFICATIONS", "READ_CONTACTS"], libraries: ["okhttp3.OkHttpClient"] }), later);
    const r = whatChanged(a, b); expect(texts(r, "permission")).toEqual(["New permission: android.permission.READ_CONTACTS"]); expect(texts(r, "app")).toEqual([]); expect(texts(r, "technology")).toContain("Technology no longer detected: Sentry");
  });
  const two = (x: (p: PackageAnalysis) => void, y: (p: PackageAnalysis) => void) => { const at = (f: typeof x, startedAt: string): Investigation => ({ ...mergePackageAnalysis(base, pkg(f)), startedAt }); return whatChanged(at(x, "2026-01-01T00:00:00.000Z"), at(y, later)); };
  const id = (p: PackageAnalysis) => { p.facts.push({ key: "id", label: "App ID", value: "a.b", source: "AndroidManifest.xml" }, { key: "minSdk", label: "Oldest Android version", value: "26", source: "AndroidManifest.xml" }); };
  const may = (name: string) => (p: PackageAnalysis) => { p.permissions.push({ name, meaning: "Read your contacts", risk: "sensitive", source: "AndroidManifest.xml" }); };
  const has = (name: string) => (p: PackageAnalysis) => { p.sdks.push({ name, category: "ads", confidence: "high", source: "classes.dex" }); };
  const all = (...fs: ((p: PackageAnalysis) => void)[]) => (p: PackageAnalysis) => { for (const f of fs) f(p); };
  it("a manifest or code that one run could not read removes nothing; the comparison says so", () => {
    const r = two(all(id, may("x.permission.A"), has("AdLib")), () => {}); expect(texts(r)).toEqual([]); expect(r.limits.join()).toMatch(/3 other things were found only where one of the runs did not look/);
    expect(texts(two(all(id, may("x.permission.A"), has("AdLib")), all(id, has("Other"))), "permission")).toEqual(["Permission gone: x.permission.A"]);
  });
  it("a list that was cut does not make the rest look new or gone", () => {
    const many = (n: number) => (p: PackageAnalysis) => { for (let i = 0; i < n; i++) p.sdks.push({ name: `Lib ${i}`, category: "other", confidence: "high", source: "classes.dex" }); };
    const r = two(all(id, has("AdLib"), many(600)), all(id, many(600), has("AdLib"))); // last in the second: past the cap, and past the 500 technologies that are listed
    expect(texts(r).filter((t) => t.includes("AdLib"))).toEqual([]); expect(r.limits.join()).toMatch(/found only where one of the runs did not look/);
    const grants = (n: number) => (p: PackageAnalysis) => { for (let i = 0; i < n; i++) p.permissions.push({ name: `x.permission.P${i}`, meaning: "m", risk: "normal", source: "AndroidManifest.xml" }); };
    expect(texts(two(all(id, grants(PACKAGE_CAPS.permissions + 5)), all(id, grants(PACKAGE_CAPS.permissions + 4))), "permission")).toEqual([`Permission gone: x.permission.P${PACKAGE_CAPS.permissions + 4}`]); // from the evidence, which has them all
  });
  it("a library's new version is told once, and a fact only one version states is not called a change of value", () => {
    const v = (version: string) => (p: PackageAnalysis) => { p.sdks.push({ name: "AdLib", category: "ads", version, confidence: "high", source: "META-INF/x" }); };
    const r = two(all(id, v("1.4")), all((p) => { p.facts.push({ key: "id", label: "App ID", value: "a.b", source: "AndroidManifest.xml" }); }, v("2.0"))); expect(texts(r, "technology")).toEqual(["AdLib changed version: 1.4 → 2.0"]); expect(texts(r, "app")).toEqual(["Oldest Android version is no longer stated: 26"]);
  });
});
