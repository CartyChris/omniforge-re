import { describe, expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";
import { analyzeJvm, parseClassFile, parseJarManifest } from "../src/analyze/package/jvm";
import { fuzz } from "./package-helpers";

/** `javac --release 11` of com.acme.Main: extends ArrayList, implements Runnable, @Deprecated and a nested @Tag, a long, a double and an API address. */
const CLASS = Uint8Array.from(atob("yv66vgAAADcAWAoAAgADBwAEDAAFAAYBABNqYXZhL3V0aWwvQXJyYXlMaXN0AQAGPGluaXQ+AQADKClWCQAIAAkHAAoMAAsADAEADWNvbS9hY21lL01haW4BAAFuAQABSQkADgAPBwAQDAARABIBABBqYXZhL2xhbmcvU3lzdGVtAQADb3V0AQAVTGphdmEvaW8vUHJpbnRTdHJlYW07EgAAABQMABUAFgEAF21ha2VDb25jYXRXaXRoQ29uc3RhbnRzAQAVKEkpTGphdmEvbGFuZy9TdHJpbmc7CgAYABkHABoMABsAHAEAE2phdmEvaW8vUHJpbnRTdHJlYW0BAAdwcmludGxuAQAVKExqYXZhL2xhbmcvU3RyaW5nOylWCgAIAAMKAAgAHwwAIAAGAQADcnVuBwAiAQASamF2YS9sYW5nL1J1bm5hYmxlAQADQVBJAQASTGphdmEvbGFuZy9TdHJpbmc7AQANQ29uc3RhbnRWYWx1ZQgAJwEAHWh0dHBzOi8vYXBpLmFjbWUuaW8vdjEvb3JkZXJzAQABTAEAAUoFAAAAAt/cHDUBAAFEBj/4AAAAAAAAAQAEQ29kZQEAD0xpbmVOdW1iZXJUYWJsZQEABG1haW4BABYoW0xqYXZhL2xhbmcvU3RyaW5nOylWAQAJU2lnbmF0dXJlAQA9TGphdmEvdXRpbC9BcnJheUxpc3Q8TGphdmEvbGFuZy9TdHJpbmc7PjtMamF2YS9sYW5nL1J1bm5hYmxlOwEAClNvdXJjZUZpbGUBAAlNYWluLmphdmEBAApEZXByZWNhdGVkAQAZUnVudGltZVZpc2libGVBbm5vdGF0aW9ucwEAFkxqYXZhL2xhbmcvRGVwcmVjYXRlZDsBABNMY29tL2FjbWUvTWFpbiRUYWc7AQAFbmFtZXMBAAFhAQABYgEABWlubmVyAQASTGNvbS9hY21lL01haW4kSW47AQAFdmFsdWUDAAAAAwEAC05lc3RNZW1iZXJzBwBEAQARY29tL2FjbWUvTWFpbiRUYWcHAEYBABBjb20vYWNtZS9NYWluJEluAQAQQm9vdHN0cmFwTWV0aG9kcwgASQEALGh0dHBzOi8vYXBpLmFjbWUuaW8vdjEvb3JkZXJzATEyMzQ1Njc4OTAxMS41DwYASwoATABNBwBODAAVAE8BACRqYXZhL2xhbmcvaW52b2tlL1N0cmluZ0NvbmNhdEZhY3RvcnkBAJgoTGphdmEvbGFuZy9pbnZva2UvTWV0aG9kSGFuZGxlcyRMb29rdXA7TGphdmEvbGFuZy9TdHJpbmc7TGphdmEvbGFuZy9pbnZva2UvTWV0aG9kVHlwZTtMamF2YS9sYW5nL1N0cmluZztbTGphdmEvbGFuZy9PYmplY3Q7KUxqYXZhL2xhbmcvaW52b2tlL0NhbGxTaXRlOwEADElubmVyQ2xhc3NlcwEAA1RhZwEAAkluBwBUAQAlamF2YS9sYW5nL2ludm9rZS9NZXRob2RIYW5kbGVzJExvb2t1cAcAVgEAHmphdmEvbGFuZy9pbnZva2UvTWV0aG9kSGFuZGxlcwEABkxvb2t1cAAhAAgAAgABACEABAAYACMAJAABACUAAAACACYAGAAoACkAAQAlAAAAAgAqABgALAAsAAEAJQAAAAIALQAAAAsADAAAAAMAAQAFAAYAAQAvAAAAJgACAAEAAAAKKrcAASoGtQAHsQAAAAEAMAAAAAoAAgAAAAMABAAHAAEAIAAGAAEALwAAACgAAgABAAAAELIADSq0AAe6ABMAALYAF7EAAAABADAAAAAGAAEAAAAIAAkAMQAyAAEALwAAACMAAgABAAAAC7sACFm3AB22AB6xAAAAAQAwAAAABgABAAAACQAHADMAAAACADQANQAAAAIANgA3AAAAAAA4AAAAIQACADkAAAA6AAIAO1sAAnMAPHMAPQA+QAA/AAEAQEkAQQBCAAAABgACAEMARQBHAAAACAABAEoAAQBIAFAAAAAaAAMAQwAIAFEmCABFAAgAUiYIAFMAVQBXABk="), (c) => c.charCodeAt(0));
const e = (path: string, data: string | Uint8Array = "") => { const d = typeof data === "string" ? strToU8(data) : data; return { path, data: d, bytes: d.length }; };
const facts = (p: { facts: { key: string; value: string }[] }) => Object.fromEntries(p.facts.map((f) => [f.key, f.value]));

describe("class files", () => {
  it("names, supertypes, methods, Java version, annotations and addresses", () => {
    expect(parseClassFile(CLASS)).toMatchObject({ name: "com/acme/Main", superName: "java/util/ArrayList", interfaces: ["java/lang/Runnable"], methods: ["<init>", "run", "main"], java: 11, annotations: ["java/lang/Deprecated", "com/acme/Main$Tag"], urls: ["https://api.acme.io/v1/orders"] });
  });
  it("a universal Mach-O (same first four bytes) is not a class", () => expect(() => parseClassFile(Uint8Array.from([0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 2, 1, 0, 0, 7, 0, 0]))).toThrow(/not a class file version/i));
  it("nested annotation values cannot recurse without end", () => {
    // replace the value of @Tag(names = …) with a run of nested arrays: "[" + count 1, over and over
    const u2 = (n: number) => [n >> 8, n & 255]; const utf = (s: string) => [1, ...u2(s.length), ...strToU8(s)];
    const value = Array.from({ length: 9000 }, () => [0x5b, 0, 1]).flat(); const body = [...u2(1), ...u2(5), ...u2(1), ...u2(5), ...value];
    const cls = Uint8Array.from([0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 55, ...u2(6), ...utf("A"), 7, ...u2(1), ...utf("RuntimeVisibleAnnotations"), 7, ...u2(1), ...utf("LT;"), ...u2(1), ...u2(2), ...u2(4), ...u2(0), ...u2(0), ...u2(0), ...u2(1), ...u2(3), 0, 0, ...u2(body.length), ...body]);
    expect(() => parseClassFile(cls)).toThrow(/nested too deeply/);
  });
  it("damaged classes only ever throw", () => fuzz(CLASS, (b) => { try { parseClassFile(b); } catch (x) { if (x instanceof RangeError) throw x; } }));
});

describe("jar", () => {
  it("joins manifest lines cut at 72 bytes and stops at the first section", () => {
    expect(parseJarManifest("Manifest-Version: 1.0\r\nMain-Class: com.acme.very.long.pack\r\n age.Main\r\n\r\nName: x\r\nSealed: true\r\n")).toEqual({ "Manifest-Version": "1.0", "Main-Class": "com.acme.very.long.package.Main" });
  });
  it("identity, entry point, class tree, library versions from coordinates", () => {
    const p = analyzeJvm("acme-tool-1.2.jar", [
      e("META-INF/MANIFEST.MF", "Main-Class: com.acme.Main\nImplementation-Title: Acme tool\nBuild-Jdk-Spec: 17\n"), e("META-INF/maven/com.acme/acme-tool/pom.properties", "groupId=com.acme\nartifactId=acme-tool\nversion=1.2\n"),
      e("META-INF/maven/com.google.code.gson/gson/pom.properties", "version=2.11.0\n"), e("com/acme/Main.class", CLASS), e("com/acme/Broken.class", "nope"), e("com/google/gson/Gson.class", CLASS), e("META-INF/ACME.RSA", "x"), e("native/libx.so", "x")]);
    expect(facts(p)).toMatchObject({ id: "com.acme:acme-tool", name: "Acme tool", version: "1.2", buildJdk: "17", javaVersion: "11", classes: "3 classes in 2 packages, 6 methods", native: "native/libx.so", annotations: "@Deprecated (2), @Main$Tag (2)" });
    expect(p.entryPoints).toEqual([{ kind: "main", name: "com.acme.Main", exposed: false, detail: "Starts with java -jar", source: "META-INF/MANIFEST.MF (Main-Class)" }]);
    expect(p.dependencies).toEqual([{ name: "com.google.code.gson:gson", version: "2.11.0", ecosystem: "maven", source: "META-INF/maven/com.google.code.gson/gson/pom.properties" }]);
    expect(p.sdks).toEqual([{ name: "Gson", category: "other", version: "2.11.0", confidence: "high", source: "com.google.gson classes" }]);
    expect(p.codeTree).toEqual([{ name: "com.acme", classes: 2 }, { name: "com.google.gson", classes: 1 }]);
    expect(p.urls).toEqual([{ url: "https://api.acme.io/v1/orders", source: "com/acme/Main.class (text constant)" }]);
    expect(p.signing[0]).toMatchObject({ scheme: "JAR signature", verified: false });
    expect(p.limitations.join(" ")).toMatch(/1 class file could not be read/);
  });
  it("Spring Boot fat JAR: bundled libraries by their own data, else by file name (said so)", () => {
    const inner = zipSync({ "META-INF/maven/org.springframework.boot/spring-boot/pom.properties": strToU8("version=3.4.1\n") });
    const p = analyzeJvm("shop.jar", [e("META-INF/MANIFEST.MF", "Main-Class: org.springframework.boot.loader.launch.JarLauncher\nStart-Class: com.shop.App\n"), e("BOOT-INF/lib/spring-boot-3.4.1.jar", inner), e("BOOT-INF/lib/commons-io-2.15.1.jar", "not a zip"), e("BOOT-INF/classes/com/shop/App.class", CLASS)]);
    expect(p.dependencies).toEqual([{ name: "org.springframework.boot:spring-boot", version: "3.4.1", ecosystem: "maven", source: "BOOT-INF/lib/spring-boot-3.4.1.jar/META-INF/maven/org.springframework.boot/spring-boot/pom.properties" }, { name: "commons-io", version: "2.15.1", ecosystem: "maven", source: "BOOT-INF/lib/commons-io-2.15.1.jar (from the file name)" }]);
    expect(p.sdks).toContainEqual(expect.objectContaining({ name: "Spring Boot", version: "3.4.1" }));
    expect(p.entryPoints.map((x) => x.name)).toEqual(["org.springframework.boot.loader.launch.JarLauncher", "com.shop.App"]);
    expect(p.codeTree).toEqual([{ name: "com.shop", classes: 1 }]);
    expect(p.limitations.join(" ")).toMatch(/named after the file/);
  });
  it("WAR and EAR: servlet paths, modules opened one level down", () => {
    const war = { "WEB-INF/web.xml": strToU8("<web-app><servlet-mapping><url-pattern>/api/*</url-pattern></servlet-mapping></web-app>"), "WEB-INF/classes/com/acme/Main.class": CLASS, "WEB-INF/lib/gson-2.10.jar": strToU8("x") };
    const w = analyzeJvm("a.war", Object.entries(war).map(([k, v]) => e(k, v)));
    expect(w.label).toMatch(/WAR/); expect(w.endpoints.map((x) => x.url)).toEqual(["/api/*"]);
    const p = analyzeJvm("a.ear", [e("META-INF/application.xml", "<application/>"), e("shop.war", zipSync(war)), e("lib/util-1.0.jar", "x")]);
    expect(p.label).toMatch(/EAR/); expect(facts(p).modules).toBe("shop.war");
    expect(p.codeTree).toEqual([{ name: "com.acme", classes: 1 }]);
    expect(p.dependencies.map((d) => [d.name, d.source])).toEqual([["gson", "shop.war/WEB-INF/lib/gson-2.10.jar (from the file name)"], ["util", "lib/util-1.0.jar (from the file name)"]]);
    expect(p.nestedFiles.map((f) => f.path)).toEqual(["shop.war/WEB-INF/web.xml"]);
  });
});

describe("Minecraft", () => {
  it("Fabric", () => {
    const p = analyzeJvm("m.jar", [e("fabric.mod.json", JSON.stringify({ id: "acme", name: "Acme Mod", version: "1.0", depends: { minecraft: "~1.21", fabricloader: ">=0.16" }, entrypoints: { main: ["com.acme.Mod"], client: [{ adapter: "kotlin", value: "com.acme.Client" }] } }))]);
    expect(p).toMatchObject({ label: "Minecraft mod (Fabric)", name: "Acme Mod" }); expect(facts(p)).toMatchObject({ id: "acme", version: "1.0" });
    expect(p.entryPoints.map((x) => [x.name, x.detail])).toEqual([["com.acme.Mod", "Runs at the main stage"], ["com.acme.Client", "Runs at the client stage"]]);
    expect(p.dependencies.map((d) => `${d.name} ${d.version}`)).toEqual(["minecraft ~1.21", "fabricloader >=0.16"]);
  });
  it("Forge / NeoForge mods.toml: own fields are not mixed up with a dependency's", () => {
    const p = analyzeJvm("m.jar", [e("META-INF/mods.toml", 'modLoader="javafml"\n[[mods]]\nmodId="acme"\nversion="${file.jarVersion}"\ndisplayName="Acme"\n[[dependencies.acme]]\n  modId="forge"\n  versionRange="[47,)"\n')]);
    expect(p.label).toBe("Minecraft mod (Forge)"); expect(facts(p)).toEqual({ id: "acme", name: "Acme" });
    expect(p.dependencies).toEqual([{ name: "forge", version: "[47,)", ecosystem: "other", source: "META-INF/mods.toml (dependencies)" }]);
  });
  it("Bukkit plugin.yml: commands one level deep only", () => {
    const p = analyzeJvm("m.jar", [e("plugin.yml", "name: Acme\nversion: '2.0'\nmain: com.acme.Plugin\napi-version: '1.20'\ncommands:\n  home:\n    description: Go home\n    usage: /home\n  sethome:\n    aliases: [sh]\npermissions:\n  acme.home: {}\n")]);
    expect(facts(p)).toMatchObject({ name: "Acme", version: "2.0" });
    expect(p.entryPoints.map((x) => x.name)).toEqual(["com.acme.Plugin", "/home", "/sethome"]);
    expect(p.sdks).toEqual([{ name: "Bukkit", category: "game-engine", version: "1.20", confidence: "high", source: "plugin.yml" }]);
  });
});
