/**
 * Java archives (JAR, WAR, EAR) and Minecraft mods/plugins: manifest, class-file headers (names, supertypes, methods, the Java
 * version they were compiled for), bundled libraries and entry points. Bytecode is not decompiled.
 */
import { Reader, utf8 } from "../../binary/bytes.js";
import { readZip, type ArchiveEntry } from "../archive.js";
import { addDependency, addFact, clip, findUrls, parseJson, peekZip, plural, record, str, strings, textOf } from "./shared.js";
import { emptyPackage, type PackageAnalysis, type PackageOptions, type PackageSdk } from "./types.js";

/* ---------------- class files ---------------- */

export interface ClassFile { name: string; superName?: string; interfaces: string[]; methods: string[]; /** Java release the class needs, e.g. 17. */ java: number; annotations: string[]; urls: string[] }

const MAX_METHODS = 2000, MAX_CLASSES = 60_000;

/** Read a class file's header and member names. Throws BinaryParseError on anything malformed. */
export function parseClassFile(b: Uint8Array): ClassFile {
  const r = new Reader(b, false);
  if (r.u32(0) !== 0xcafebabe) throw new Error("Not a class file");
  const java = r.u16(6) - 44, count = r.u16(8); const text = new Array<string | undefined>(count), refs = new Uint32Array(count); const urls: string[] = [];
  if (java < 1 || java > 100) throw new Error("Not a class file version"); // 45 = Java 1.1; a universal Mach-O starts with the same four bytes
  let o = 10;
  for (let i = 1; i < count; i++) {
    const tag = r.u8(o);
    if (tag === 1) { const n = r.u16(o + 1); const s = utf8(r.slice(o + 3, n)); text[i] = s; if (n > 10 && n < 2000 && s.includes("://")) urls.push(...findUrls(s, 5)); o += 3 + n; }
    else if (tag === 7 || tag === 8 || tag === 16 || tag === 19 || tag === 20) { refs[i] = r.u16(o + 1); o += 3; }
    else if (tag === 15) o += 4;
    else if (tag === 5 || tag === 6) { o += 9; i++; } // long and double take two slots
    else if (tag === 3 || tag === 4 || (tag >= 9 && tag <= 12) || tag === 17 || tag === 18) o += 5;
    else throw new Error(`Unknown constant type ${tag}`);
  }
  const cls = (i: number) => text[refs[i] ?? 0] ?? "";
  const name = cls(r.u16(o + 2)), superName = cls(r.u16(o + 4)) || undefined, ni = r.u16(o + 6); o += 8;
  const interfaces: string[] = []; for (let i = 0; i < ni; i++, o += 2) interfaces.push(cls(r.u16(o)));
  const methods: string[] = []; const annotations: string[] = [];
  const attributes = (each?: (n: string, at: number) => void) => { const n = r.u16(o); o += 2; for (let i = 0; i < n; i++) { const len = r.u32(o + 2); r.slice(o + 6, len); each?.(text[r.u16(o)] ?? "", o + 6); o += 6 + len; } };
  for (const members of [undefined, methods]) { const n = r.u16(o); o += 2; for (let i = 0; i < n; i++) { const m = text[r.u16(o + 2)] ?? ""; o += 6; attributes(); if (members && members.length < MAX_METHODS) members.push(m); } }
  attributes((n, at) => { if (n === "RuntimeVisibleAnnotations") { const total = r.u16(at); let q = at + 2; for (let i = 0; i < Math.min(total, 50); i++) { annotations.push((text[r.u16(q)] ?? "").replace(/^L|;$/g, "")); q = skipAnnotation(r, q, 0); } } });
  return { name, superName, interfaces, methods, java, annotations, urls: [...new Set(urls)] };
}

function skipAnnotation(r: Reader, o: number, depth: number): number {
  const n = r.u16(o + 2); o += 4;
  for (let i = 0; i < n; i++) o = skipValue(r, o + 2, depth + 1);
  return o;
}
function skipValue(r: Reader, o: number, depth: number): number {
  if (depth > 16) throw new Error("Annotation nested too deeply");
  const tag = String.fromCharCode(r.u8(o++));
  if (tag === "e") return o + 4;
  if (tag === "@") return skipAnnotation(r, o, depth);
  if (tag === "[") { const n = r.u16(o); o += 2; for (let i = 0; i < n; i++) o = skipValue(r, o, depth + 1); return o; }
  return o + 2;
}

/* ---------------- manifest and pom.properties ---------------- */

/** The main section of MANIFEST.MF: lines are cut at 72 bytes and go on after a leading space. */
export function parseJarManifest(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.replace(/\r\n?/g, "\n").replace(/\n /g, "").split("\n\n", 1)[0]!.split("\n").slice(0, 500)) { const i = line.indexOf(": "); if (i > 0 && !Object.hasOwn(out, line.slice(0, i))) out[line.slice(0, i)] = line.slice(i + 2).trim(); }
  return out;
}
const property = (text: string, key: string) => new RegExp(`^[ \\t]*${key}[ \\t]*=[ \\t]*([^\\r\\n]{1,200})`, "m").exec(text)?.[1]?.trim();
const POM = /^META-INF\/maven\/([^/]+)\/([^/]+)\/pom\.properties$/;

/* ---------------- libraries known by their packages ---------------- */

/** `maven`: a group whose parts are all released with one version, or `group:artifact` where only that artifact's version is the library's. */
type Lib = [prefix: string, name: string, category: PackageSdk["category"], maven?: string];
const LIBS: Lib[] = [
  ["org/springframework/boot/", "Spring Boot", "framework", "org.springframework.boot"], ["org/springframework/", "Spring", "framework", "org.springframework"], ["io/quarkus/", "Quarkus", "framework", "io.quarkus"], ["io/micronaut/", "Micronaut", "framework", "io.micronaut"],
  ["io/vertx/", "Vert.x", "framework", "io.vertx"], ["io/helidon/", "Helidon", "framework"], ["io/dropwizard/", "Dropwizard", "framework"], ["io/ktor/", "Ktor", "framework"], ["play/api/", "Play Framework", "framework"], ["org/apache/struts2/", "Apache Struts 2", "framework"],
  ["jakarta/servlet/", "Jakarta Servlet", "framework"], ["javax/servlet/", "Java Servlet", "framework", "javax.servlet:javax.servlet-api"], ["org/apache/catalina/", "Tomcat", "networking"], ["org/eclipse/jetty/", "Jetty", "networking", "org.eclipse.jetty"], ["io/undertow/", "Undertow", "networking"], ["io/netty/", "Netty", "networking", "io.netty"],
  ["okhttp3/", "OkHttp", "networking", "com.squareup.okhttp3:okhttp"], ["retrofit2/", "Retrofit", "networking"], ["org/apache/http/", "Apache HttpClient", "networking", "org.apache.httpcomponents:httpclient"], ["org/apache/hc/", "Apache HttpClient 5", "networking", "org.apache.httpcomponents.client5:httpclient5"], ["io/grpc/", "gRPC", "networking"], ["org/apache/kafka/", "Apache Kafka", "networking"], ["com/rabbitmq/", "RabbitMQ client", "networking"],
  ["org/hibernate/", "Hibernate", "database"], ["org/postgresql/", "PostgreSQL driver", "database"], ["com/mysql/", "MySQL driver", "database"], ["org/mariadb/", "MariaDB driver", "database"], ["com/mongodb/", "MongoDB driver", "database"], ["org/h2/", "H2", "database"], ["org/sqlite/", "SQLite driver", "database"], ["redis/clients/jedis/", "Jedis (Redis)", "database"], ["io/lettuce/", "Lettuce (Redis)", "database"], ["com/zaxxer/hikari/", "HikariCP", "database"], ["org/flywaydb/", "Flyway", "database"],
  ["com/fasterxml/jackson/", "Jackson", "other", "com.fasterxml.jackson.core"], ["com/google/gson/", "Gson", "other", "com.google.code.gson:gson"], ["com/google/common/", "Guava", "other", "com.google.guava:guava"], ["com/google/protobuf/", "Protocol Buffers", "other", "com.google.protobuf:protobuf-java"], ["org/apache/commons/", "Apache Commons", "other"], ["org/apache/logging/log4j/", "Log4j 2", "other", "org.apache.logging.log4j"], ["org/apache/log4j/", "Log4j 1", "other"], ["ch/qos/logback/", "Logback", "other", "ch.qos.logback"], ["org/slf4j/", "SLF4J", "other", "org.slf4j"],
  ["org/bouncycastle/", "Bouncy Castle", "security"], ["io/jsonwebtoken/", "JJWT", "auth"], ["org/keycloak/", "Keycloak", "auth"], ["com/stripe/", "Stripe", "payments"], ["io/sentry/", "Sentry", "crash-reporting"], ["com/google/firebase/", "Firebase", "other"], ["software/amazon/awssdk/", "AWS SDK", "other"], ["com/amazonaws/", "AWS SDK 1", "other"],
  ["javafx/", "JavaFX", "ui"], ["org/eclipse/swt/", "SWT", "ui"], ["com/formdev/flatlaf/", "FlatLaf", "ui"], ["androidx/compose/", "Compose", "ui"], ["org/lwjgl/", "LWJGL", "game-engine"], ["com/badlogic/gdx/", "libGDX", "game-engine"], ["net/minecraft/", "Minecraft", "game-engine"], ["org/spongepowered/asm/", "Mixin", "other"],
  ["kotlinx/coroutines/", "Kotlin coroutines", "other"], ["kotlin/", "Kotlin", "language", "org.jetbrains.kotlin"], ["scala/", "Scala", "language"], ["groovy/lang/", "Groovy", "language"], ["clojure/lang/", "Clojure", "language"], ["android/support/", "Android support library", "ui"], ["androidx/", "AndroidX", "ui"],
];
const LIB_JAR = /(?:^|\/)([A-Za-z][\w.-]{0,120}?)-(\d[\w.+-]{0,60}?)\.jar$/;

export function analyzeJvm(name: string, entries: ArchiveEntry[], opts: PackageOptions = {}): PackageAnalysis {
  const paths = new Set(entries.map((e) => e.path)); const find = (path: string) => entries.find((e) => e.path === path);
  const ear = paths.has("META-INF/application.xml") || /\.ear$/i.test(name), war = !ear && (entries.some((e) => e.path.startsWith("WEB-INF/")) || /\.war$/i.test(name));
  const p = emptyPackage("java", ear ? "Java enterprise archive (EAR)" : war ? "Java web application (WAR)" : "Java archive (JAR)");
  if (/\.class$/i.test(name) && entries.length === 1) p.label = "Java class file";

  const mfPath = "META-INF/MANIFEST.MF"; const mf = parseJarManifest(textOf(find(mfPath)?.data ?? new Uint8Array(0)));
  const poms = entries.filter((e) => POM.test(e.path) && e.bytes < 100_000).map((e) => { const t = textOf(e.data), m = POM.exec(e.path)!; return { path: e.path, group: property(t, "groupId") ?? m[1]!, artifact: property(t, "artifactId") ?? m[2]!, version: property(t, "version") }; });
  const stem = name.replace(/^.*\//, "").toLowerCase();
  // the longest name that fits: "app-cli.jar" is app-cli, not the app library it also holds
  const self = poms.filter((x) => stem.startsWith(x.artifact.toLowerCase())).sort((a, b) => b.artifact.length - a.artifact.length)[0] ?? (poms.length === 1 ? poms[0] : undefined);
  const createdBy = mf["Created-By"]; // the Java version for the jar tool, else the name of another tool
  addFact(p, "id", "Maven coordinates", self && `${self.group}:${self.artifact}`, self?.path ?? "");
  addFact(p, "name", "Name", mf["Implementation-Title"] ?? mf["Bundle-Name"] ?? mf["Specification-Title"], mfPath);
  addFact(p, "version", "Version", self?.version ?? mf["Implementation-Version"] ?? mf["Bundle-Version"] ?? mf["Specification-Version"], self?.version ? self.path : mfPath);
  addFact(p, "vendor", "Vendor", mf["Implementation-Vendor"] ?? mf["Bundle-Vendor"], mfPath);
  addFact(p, "module", "Module name", mf["Automatic-Module-Name"] ?? mf["Bundle-SymbolicName"], mfPath);
  addFact(p, "buildJdk", "Built with Java", mf["Build-Jdk-Spec"] ?? mf["Build-Jdk"] ?? (/^\d/.test(createdBy ?? "") ? createdBy : undefined), mfPath);
  if (!/^\d/.test(createdBy ?? "")) addFact(p, "packedBy", "Packed by", createdBy, mfPath);
  if (poms.length > 2 && !self && p.facts.some((f) => f.key === "name" || f.key === "vendor" || f.key === "module")) p.limitations.push(`${plural(poms.length, "library", "libraries")} were merged into this JAR and none of them carries its name; the name, version and vendor in its manifest may belong to one of them.`);
  for (const [k, what] of [["Main-Class", "Starts with java -jar"], ["Start-Class", "The application class the Spring Boot launcher starts"], ["Premain-Class", "Java agent: changes other classes as they load"], ["Agent-Class", "Java agent that can attach to a running program"]] as const) if (mf[k]) p.entryPoints.push({ kind: "main", name: clip(mf[k], 200), exposed: false, detail: what, source: `${mfPath} (${k})` });
  for (const x of poms) if (x !== self) addDependency(p, { name: `${x.group}:${x.artifact}`, version: x.version, ecosystem: "maven", source: x.path });
  p.name = p.facts.find((f) => f.key === "name")?.value;

  // classes: an EAR's modules and a WAR inside it are opened one level down
  const classes: { path: string; data: Uint8Array; newer?: boolean }[] = [], jars: { path: string; data: Uint8Array }[] = []; let budget = opts.maxNestedBytes ?? 60_000_000;
  const collect = (list: ArchiveEntry[], module: string) => {
    for (const e of list) {
      if (/\.class$/i.test(e.path)) classes.push({ path: e.path.replace(/^(?:WEB-INF|BOOT-INF)\/classes\//, "").replace(/^META-INF\/versions\/\d+\//, ""), data: e.data, newer: e.path.startsWith("META-INF/versions/") });
      else if (!module && ear && (/\.war$/i.test(e.path) || (/\.jar$/i.test(e.path) && !e.path.startsWith("lib/"))) && e.bytes <= budget) {
        try { const z = readZip(e.data, { maxTotalBytes: budget, maxEntryBytes: 10_000_000 }); budget -= z.entries.reduce((n, x) => n + x.bytes, 0); collect(z.entries, `${e.path}/`); p.nestedFiles.push(...z.entries.filter((x) => /\.(?:xml|properties|ya?ml|json)$/i.test(x.path)).map((x) => ({ ...x, path: `${e.path}/${x.path}` }))); }
        catch { p.limitations.push(`${e.path} could not be opened.`); }
      } else if (/\.jar$/i.test(e.path)) jars.push({ path: module + e.path, data: e.data });
    }
  };
  collect(entries, "");
  // libraries carried as whole JARs: their own pom.properties when there is one, else the file name
  let named = 0;
  for (const j of jars.slice(0, 500)) {
    if (opts.signal?.aborted) break;
    const inner = (peekZip(j.data, /^META-INF\/maven\/[^/]+\/[^/]+\/pom\.properties$/) ?? []).map((e) => { const t = textOf(e.data), m = POM.exec(e.path)!; return { g: m[1]!, a: m[2]!, v: property(t, "version"), path: e.path }; });
    const file = j.path.split("/").pop()!, own = inner.find((x) => file.startsWith(x.a)) ?? (inner.length === 1 ? inner[0] : undefined), fromName = LIB_JAR.exec(j.path);
    if (own) addDependency(p, { name: `${own.g}:${own.a}`, version: own.v, ecosystem: "maven", source: `${j.path}/${own.path}` });
    else if (fromName) { named++; addDependency(p, { name: fromName[1]!, version: fromName[2], ecosystem: "maven", source: `${j.path} (from the file name)` }); }
  }
  if (named) p.limitations.push(`${plural(named, "bundled library", "bundled libraries")} without Maven data ${named === 1 ? "is" : "are"} named after the file, so the group is missing and an advisory lookup may not find ${named === 1 ? "it" : "them"}.`);

  if (ear) addFact(p, "modules", "Modules", entries.filter((e) => /\.(?:war|jar|rar)$/i.test(e.path) && !e.path.startsWith("lib/")).map((e) => e.path).join(", "), "file list");

  const tree = new Map<string, number>(); const annotations = new Map<string, number>(); let java = 0, methods = 0, broken = 0, read = 0; const urlSeen = new Set<string>();
  for (const c of classes) {
    const pkg = c.path.includes("/") ? c.path.slice(0, c.path.lastIndexOf("/")).replace(/\//g, ".") : "(no package)"; tree.set(pkg, (tree.get(pkg) ?? 0) + 1);
    if (read >= MAX_CLASSES || opts.signal?.aborted) continue;
    read++;
    try {
      const k = parseClassFile(c.data); if (!c.newer && !c.path.endsWith("module-info.class")) java = Math.max(java, k.java); methods += k.methods.length; // extra classes for newer releases do not raise the minimum
      for (const a of k.annotations) annotations.set(a, (annotations.get(a) ?? 0) + 1);
      for (const url of k.urls) if (urlSeen.size < 2000 && !urlSeen.has(url)) { urlSeen.add(url); p.urls.push({ url, source: `${c.path} (text constant)` }); }
    } catch { broken++; }
  }
  if (classes.length) {
    addFact(p, "classes", "Classes", `${plural(classes.length, "class", "classes")} in ${plural(tree.size, "package")}, ${plural(methods, "method")}${read < classes.length ? ` in the ${read.toLocaleString("en")} that were opened` : ""}`, "class files");
    if (java) addFact(p, "javaVersion", "Needs Java", java <= 8 ? `1.${java}` : java, "class files (highest version)");
    p.codeTree = [...tree].map(([n, k]) => ({ name: n, classes: k })).sort((a, b) => b.classes - a.classes || a.name.localeCompare(b.name)).slice(0, 200);
    p.limitations.push("Classes were read for names, versions and text only; the bytecode was not decompiled.");
  }
  if (broken) p.limitations.push(`${plural(broken, "class file")} could not be read.`);
  if (read < classes.length) p.limitations.push(`Only the first ${read.toLocaleString("en")} of ${classes.length.toLocaleString("en")} class files were opened; all are counted.`);

  // technologies: classes first (certain), then bundled JARs by coordinates
  const has = (n: string) => p.sdks.some((s) => s.name === n);
  const names = classes.map((c) => c.path), packages = [...tree.keys()].map((n) => `${n.replace(/\./g, "/")}/`);
  for (const [prefix, lib, category, maven] of LIBS) {
    const hit = names.find((n) => n.startsWith(prefix)), group = maven?.split(":")[0]; const deps = group ? p.dependencies.filter((d) => d.name.startsWith(`${group}:`)) : [];
    const exact = maven?.includes(":") ? deps.find((d) => d.name === maven) : deps[0], dep = exact ?? deps[0];
    if ((hit || dep) && !has(lib)) { p.sdks.push({ name: lib, category, version: exact?.version, confidence: "high", source: hit ? `${prefix.slice(0, -1).replace(/\//g, ".")} classes` : dep!.source }); continue; }
    // a copy moved under the app's own name ("wiremock.com.google.common"), so that it cannot clash with another version
    const moved = has(lib) || prefix.split("/").length < 4 ? undefined : packages.find((n) => n.includes(`/${prefix}`));
    if (moved) p.sdks.push({ name: lib, category, confidence: "medium", source: `${moved.slice(0, moved.indexOf(`/${prefix}`) + prefix.length).replace(/\//g, ".")} classes (a copy under another name)` });
  }
  if (!has("Kotlin") && annotations.has("kotlin/Metadata")) p.sdks.push({ name: "Kotlin", category: "language", confidence: "high", source: "kotlin.Metadata annotation in the classes" });
  if (!has("Spring") && [...annotations.keys()].some((a) => a.startsWith("org/springframework/"))) p.sdks.push({ name: "Spring", category: "framework", confidence: "high", source: "Spring annotations in the classes" });
  const top = [...annotations].filter(([a]) => a !== "kotlin/Metadata").sort((a, b) => b[1] - a[1]).slice(0, 12);
  addFact(p, "annotations", "Annotations on classes", top.map(([a, n]) => `@${top.some(([b]) => b !== a && b.split("/").pop() === a.split("/").pop()) ? a.replace(/\//g, ".") : a.split("/").pop()} (${n})`).join(", "), "class files");

  const web = find("WEB-INF/web.xml");
  if (web) for (const m of textOf(web.data, 500_000).matchAll(/<url-pattern>\s*([^<\s]{1,200})\s*<\/url-pattern>/g)) if (p.endpoints.length < 300 && !p.endpoints.some((x) => x.url === m[1])) p.endpoints.push({ url: m[1]!, kind: "unknown", foundIn: web.path, source: "WEB-INF/web.xml (url-pattern)" });
  const native = entries.filter((e) => /\.(?:so|dll|dylib|jnilib)$/i.test(e.path)).map((e) => e.path);
  addFact(p, "native", "Native libraries", native.slice(0, 40).join(", "), "file list");
  const sig = entries.find((e) => /^META-INF\/[^/]+\.(?:RSA|DSA|EC)$/i.test(e.path));
  if (sig) p.signing.push({ scheme: "JAR signature", verified: false, source: sig.path });
  minecraft(p, entries);
  return p;
}

/* ---------------- Minecraft mods and server plugins ---------------- */

const quoted = (text: string, key: string) => new RegExp(`^[ \\t]*${key}[ \\t]*=[ \\t]*["']([^"'\\r\\n]{1,300})["']`, "m").exec(text)?.[1];
const yamlValue = (text: string, key: string) => new RegExp(`^${key}:[ \\t]*['"]?([^'"\\r\\n#]{1,300})`, "m").exec(text)?.[1]?.trim();

function minecraft(p: PackageAnalysis, entries: ArchiveEntry[]): void {
  const get = (path: string) => entries.find((e) => e.path === path);
  const identity = (label: string, id: unknown, name: unknown, version: unknown, source: string) => {
    p.label = label; p.name = str(name) ?? str(id) ?? p.name; p.facts = p.facts.filter((f) => !["id", "name", "version"].includes(f.key));
    addFact(p, "id", "Mod id", id, source); addFact(p, "name", "Name", name, source); addFact(p, "version", "Version", version, source);
  };
  const fabric = get("fabric.mod.json"); const j = fabric ? parseJson(textOf(fabric.data)) : null;
  if (fabric && j) {
    identity("Minecraft mod (Fabric)", j.id, j.name, j.version, fabric.path); p.sdks.push({ name: "Fabric", category: "game-engine", confidence: "high", source: fabric.path });
    for (const [n, v] of Object.entries(record(j.depends)).slice(0, 100)) addDependency(p, { name: n, version: typeof v === "string" ? v : strings(v).join(" || ") || undefined, ecosystem: "other", source: `${fabric.path} (depends)` });
    for (const [stage, list] of Object.entries(record(j.entrypoints)).slice(0, 30)) for (const x of (Array.isArray(list) ? list : []).slice(0, 50)) { const cls = str(x) ?? str(record(x).value); if (cls) p.entryPoints.push({ kind: "main", name: clip(cls, 200), exposed: false, detail: `Runs at the ${clip(stage, 60)} stage`, source: `${fabric.path} (entrypoints)` }); }
    return;
  }
  const toml = get("META-INF/neoforge.mods.toml") ?? get("META-INF/mods.toml");
  if (toml) {
    const t = textOf(toml.data, 200_000), neo = toml.path.includes("neoforge"); const own = t.split(/^[ \t]*\[\[dependencies/m, 1)[0]!;
    identity(`Minecraft mod (${neo ? "NeoForge" : "Forge"})`, quoted(own, "modId"), quoted(own, "displayName"), quoted(own, "version")?.replace(/^\$\{.*\}$/, "") || undefined, toml.path);
    p.sdks.push({ name: neo ? "NeoForge" : "Forge", category: "game-engine", confidence: "high", source: toml.path });
    for (const block of t.split(/^[ \t]*\[\[dependencies/m).slice(1, 101)) { const id = quoted(block, "modId"); if (id) addDependency(p, { name: id, version: quoted(block, "versionRange"), ecosystem: "other", source: `${toml.path} (dependencies)` }); }
    return;
  }
  const yml = get("paper-plugin.yml") ?? get("plugin.yml"); const y = yml ? textOf(yml.data, 200_000) : "";
  if (yml && yamlValue(y, "main")) {
    identity("Minecraft server plugin (Bukkit/Paper)", yamlValue(y, "name"), yamlValue(y, "name"), yamlValue(y, "version"), yml.path);
    p.sdks.push({ name: yml.path.startsWith("paper") ? "Paper" : "Bukkit", category: "game-engine", version: yamlValue(y, "api-version"), confidence: "high", source: yml.path });
    p.entryPoints.push({ kind: "main", name: clip(yamlValue(y, "main")!, 200), exposed: false, detail: "Loaded when the server starts", source: `${yml.path} (main)` });
    let indent: string | undefined, inside = false; // the keys one level under `commands:`
    for (const line of y.split(/\r?\n/).slice(0, 5000)) {
      if (/^\S/.test(line)) { inside = line.startsWith("commands:"); continue; }
      const m = inside ? /^([ \t]+)([\w.-]{1,100}):/.exec(line) : null; if (!m) continue;
      indent ??= m[1]!; if (m[1] === indent) p.entryPoints.push({ kind: "command", name: `/${m[2]}`, exposed: true, detail: "Players can type this command (the plugin may check permissions)", source: `${yml.path} (commands)` });
    }
  }
}
