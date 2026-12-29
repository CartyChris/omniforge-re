/** What real packages (Maven JARs, PyPI wheels and eggs, Ubuntu and Fedora packages, test APKs) showed the readers got wrong, rebuilt small. */
import { describe, expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";
import { analyzePackage, mergePackageAnalysis } from "../src/analyze/package/index";
import { ArscError, parseArsc } from "../src/analyze/package/arsc";
import { analyzeAndroid } from "../src/analyze/package/android";
import { analyzeDeb, analyzeRpm } from "../src/analyze/package/deb";
import { analyzeJvm } from "../src/analyze/package/jvm";
import { analyzePython } from "../src/analyze/package/pyzip";
import { fuzz } from "./package-helpers";
import { axml, entry as e, signApk, stringPool, u16, u32, zip } from "./package-mobile-builders";

const facts = (p: { facts: { key: string; value: string }[] }) => Object.fromEntries(p.facts.map((f) => [f.key, f.value]));
const pom = (id: string, version: string) => { const [g, a] = id.split(":"); return e(`META-INF/maven/${g}/${a}/pom.properties`, `groupId=${g}\nartifactId=${a}\nversion=${version}\n`); };
const sdk = (p: ReturnType<typeof analyzeJvm>, name: string) => p.sdks.find((s) => s.name === name);

describe("JARs that hold other libraries", () => {
  it("takes Guava's version from Guava, not from the small part released on its own", () => {
    const more = [e("com/google/common/base/Joiner.class", "x"), pom("org.acme:other", "1"), pom("com.google.guava:failureaccess", "1.0.3")];
    expect(sdk(analyzeJvm("app.jar", [...more, pom("com.google.guava:guava", "33.8.0-jre")]), "Guava")!.version).toBe("33.8.0-jre");
    expect(sdk(analyzeJvm("app.jar", more), "Guava")).toMatchObject({ confidence: "high", version: undefined }); // it is there; the version is not known
    expect(sdk(analyzeJvm("app.jar", [pom("org.acme:app", "1"), pom("ch.qos.logback:logback-core", "1.5.20")]), "Logback")!.version).toBe("1.5.20"); // every part of Logback has the same version
  });
  it("names itself after the longest fitting coordinates", () => {
    const parts = [pom("org.acme:tool", "7.0"), pom("org.acme:tool-cli", "7.1")];
    expect(facts(analyzeJvm("tool-cli-7.1.jar", parts))).toMatchObject({ id: "org.acme:tool-cli", version: "7.1" });
    expect(facts(analyzeJvm("tool-7.0.jar", parts))).toMatchObject({ id: "org.acme:tool", version: "7.0" });
  });
  it("finds libraries that were moved under the app's own name, and says so", () => {
    const p = analyzeJvm("mock.jar", [e("mock/com/google/common/collect/ImmutableList.class", "x"), e("mock/kotlin/Unit.class", "x"), e("com/fasterxml/jackson/core/A.class", "x"), e("mock/com/fasterxml/jackson/core/A.class", "x")]);
    expect(sdk(p, "Guava")).toEqual({ name: "Guava", category: "other", confidence: "medium", source: "mock.com.google.common classes (a copy under another name)" });
    expect(sdk(p, "Kotlin")).toBeUndefined(); // one short word proves nothing
    expect(p.sdks.filter((s) => s.name === "Jackson")).toEqual([expect.objectContaining({ confidence: "high", source: "com.fasterxml.jackson classes" })]);
  });
  it("warns when a merged JAR's manifest may speak for one of its libraries", () => {
    const parts = [pom("a:one", "1"), pom("a:two", "2"), pom("a:three", "3")], named = [e("META-INF/MANIFEST.MF", "Implementation-Title: Apache Commons Exec\nImplementation-Version: 3.1.0\n"), ...parts];
    expect(analyzeJvm("server.jar", named).limitations.join()).toMatch(/3 libraries were merged into this JAR/);
    expect(analyzeJvm("two-2.jar", named).limitations.join()).not.toMatch(/merged/); for (const files of [parts, named.slice(0, 3)]) expect(analyzeJvm("server.jar", files).limitations.join()).not.toMatch(/merged/); // no name to doubt, or too few to tell
  });
  it("tells the Java that built it from the tool that packed it", () => {
    const by = (v: string) => facts(analyzeJvm("a.jar", [e("META-INF/MANIFEST.MF", `Created-By: ${v}\n`)]));
    expect(by("singlejar")).toEqual({ packedBy: "singlejar" }); expect(by("1.8.0_144 (Oracle Corporation)")).toEqual({ buildJdk: "1.8.0_144 (Oracle Corporation)" });
  });
});

describe("Python packages from before Requires-Dist", () => {
  const REQUIRES = "defusedxml\nsix>=1.9\n\n# note\n[:python_version < \"3\"]\nenum34\n\n[docs]\nsphinx\n[tests:sys_platform == \"win32\"]\ncolorama==0.4\n";
  const list = (p: ReturnType<typeof analyzePython>) => p.dependencies.map((d) => [d.name, d.version, d.source.replace(/^[^;]*;? ?/, "")]);
  const want = [["defusedxml", undefined, ""], ["six", ">=1.9", ""], ["enum34", undefined, "only when python_version < \"3\""], ["sphinx", undefined, "only when extra == \"docs\""], ["colorama", "==0.4", "only when extra == \"tests\" and sys_platform == \"win32\""]];
  const none = new Uint8Array(0);
  it("reads what an egg and an old source package need", () => {
    expect(list(analyzePython("a.egg", none, [e("EGG-INFO/PKG-INFO", "Name: a\nVersion: 1\n"), e("EGG-INFO/requires.txt", REQUIRES)]))).toEqual(want);
    for (const dir of ["a-1/a.egg-info", "a-1/src/a.egg-info"]) expect(list(analyzePython("a.tar.gz", none, [e("a-1/PKG-INFO", "Name: a\nVersion: 1\n"), e("a-1/setup.py", ""), e(`${dir}/requires.txt`, REQUIRES)]))).toEqual(want);
  });
  it("does not list them twice, and leaves a test's own packages alone", () => {
    const now = "Name: a\nVersion: 1\nRequires-Dist: six>=1.9\n";
    expect(analyzePython("a.tar.gz", none, [e("a-1/PKG-INFO", now), e("a-1/setup.py", ""), e("a-1/a.egg-info/requires.txt", REQUIRES)]).dependencies).toHaveLength(1);
    expect(analyzePython("a.tar.gz", none, [e("a-1/PKG-INFO", "Name: a\n"), e("a-1/setup.py", ""), e("a-1/tests/data/deep/er/b.egg-info/requires.txt", REQUIRES)]).dependencies).toEqual([]);
  });
});

describe("Linux packages", () => {
  const ar = (name: string, body: string) => strToU8(`!<arch>\n${"debian-binary".padEnd(16)}${"0".padEnd(32)}${"4".padEnd(10)}\`\n2.0\n${name.padEnd(16)}${"0".padEnd(32)}${String(body.length).padEnd(10)}\`\n${body}`);
  it("a .deb whose control part cannot be read is still told apart by its file name, marked as such", async () => {
    const p = (await analyzePackage("hello_2.10-2ubuntu4_amd64.deb", ar("control.tar.zst", "xxxx")))!;
    expect(p.name).toBe("hello"); expect(p.facts.map((f) => [f.key, f.value, f.source])).toEqual([["id", "hello", "file name"], ["version", "2.10-2ubuntu4", "file name"], ["architecture", "amd64", "file name"]]);
    expect(p.limitations.join()).toMatch(/control\.tar\.zst could not be read/);
    expect(facts(analyzeDeb(ar("control.tar.zst", "xxxx"), {}, "tz_1%3a2.0-1_all.deb").analysis).version).toBe("1:2.0-1");
    expect(analyzeDeb(ar("control.tar.zst", "xxxx"), {}, "download.deb").analysis.facts).toEqual([]);
  });
  it("a source RPM installs nothing", () => {
    const lead = (type: number) => { const b = new Uint8Array(96); b.set([0xed, 0xab, 0xee, 0xdb, 3, 0, 0, type]); return b; };
    expect(analyzeRpm(lead(1)).analysis.label).toBe("RPM source package (.src.rpm)"); expect(analyzeRpm(lead(0)).analysis.label).toBe("RPM package (.rpm)");
  });
});

/* a certificate of the right form, without a real key or signature */
const der = (tag: number, ...parts: (number[] | Uint8Array)[]): number[] => { const b = parts.flatMap((p) => [...p]); return [tag, ...(b.length < 128 ? [b.length] : [0x82, b.length >> 8, b.length & 255]), ...b]; };
const text = (s: string) => [...strToU8(s)];
const certificate = (from: string) => {
  const name = der(0x30, ...([[6, "US"], [8, "California"], [7, "Mountain View"], [10, "Android"], [11, "Android"], [3, "Android"]] as [number, string][]).map(([id, v]) => der(0x31, der(0x30, [6, 3, 0x55, 4, id], der(0x13, text(v)))))), alg = der(0x30, [6, 3, 0x2a, 3, 4]);
  return Uint8Array.from(der(0x30, der(0x30, [2, 1, 1], alg, name, der(0x30, der(0x17, text(from)), der(0x17, text("350717013346Z"))), name, der(0x30, alg, [3, 2, 0, 0])), alg, [3, 2, 0, 0]));
};

describe("Android", () => {
  const app = (files: Record<string, Uint8Array> = {}) => ({ "AndroidManifest.xml": axml(["manifest", { package: "com.example.app" }]), ...files });
  const read = (apk: Uint8Array, files: Record<string, Uint8Array>) => analyzeAndroid(Object.entries(files).map(([k, v]) => e(k, v)), apk)!;
  it("a test APK's empty resource table is not damage", () => {
    const pool = stringPool([]), table = (packages: number) => Uint8Array.from([...u16(2, 12), ...u32(12 + pool.length, packages), ...pool]);
    expect(parseArsc(table(0)).packages).toEqual([]); expect(() => parseArsc(table(1))).toThrow(ArscError);
    const files = app({ "resources.arsc": table(0) }); expect(read(zip(files), files).limitations.join()).not.toMatch(/resources\.arsc/);
  });
  it("recognises the test key that is published with Android", () => {
    const files = app(), titles = (from: string) => read(signApk(zip(files), { 0x7109871a: certificate(from) }), files).findings.map((f) => f.title);
    expect(titles("080229013346Z")).toContain("Signed with Android's public test key"); expect(titles("100101000000Z").join()).not.toMatch(/test key/);
  });
});

it("does not list the names of XML parser switches as addresses the app contacts", async () => {
  const p = analyzeJvm("a.jar", []); const base = { endpoints: [], thirdParties: [], technologies: [], features: [], findings: [], evidence: [], dependencies: [], files: [], graph: { nodes: [], edges: [] }, coverage: { score: 0, checks: [] }, limitations: [], log: [], name: "a" };
  p.urls = ["http://javax.xml.XMLConstants/feature/secure-processing", "http://xml.org/sax/features/validation", "http://apache.org/xml/features/disallow-doctype-decl", "http://apache.org/xml/properties/x", "https://api.acme.io/v1"].map((url) => ({ url, source: "x" }));
  expect(mergePackageAnalysis(base as never, p).endpoints.map((x) => x.url)).toEqual(["https://api.acme.io/v1"]);
});

it("survives damage in what was added", () => {
  fuzz(zipSync({ "EGG-INFO/PKG-INFO": strToU8("Name: a\n"), "EGG-INFO/requires.txt": strToU8("[a:b]\nsix>=1\n") }), (b) => analyzePython("a.egg", b, [e("EGG-INFO/PKG-INFO", "Name: a"), e("EGG-INFO/requires.txt", b)]));
  fuzz(strToU8("hello_2.10-2ubuntu4_amd64.deb"), (b) => analyzeDeb(strToU8("!<arch>\n"), {}, new TextDecoder().decode(b)));
});
