/**
 * .NET assemblies (the CLI metadata inside a PE file, ECMA-335 partition II) and NuGet packages. Reads names, versions,
 * references, native calls and text constants; the IL code itself is not decompiled.
 */
import { Reader, utf8 } from "../../binary/bytes.js";
import { isPe, parsePe } from "../../binary/pe.js";
import type { ArchiveEntry } from "../archive.js";
import { addDependency, addFact, clip, findUrls, plural, textOf } from "./shared.js";
import { emptyPackage, type PackageAnalysis, type PackageOptions, type PackageSdk } from "./types.js";

/* ---------------- metadata tables ---------------- */

type Coded = { bits: number; tables: number[] };
const TypeDefOrRef: Coded = { bits: 2, tables: [2, 1, 0x1b] }, ResolutionScope: Coded = { bits: 2, tables: [0, 0x1a, 0x23, 1] }, MemberRefParent: Coded = { bits: 3, tables: [2, 1, 0x1a, 6, 0x1b] }, HasConstant: Coded = { bits: 2, tables: [4, 8, 0x17] },
  HasCustomAttribute: Coded = { bits: 5, tables: [6, 4, 1, 2, 8, 9, 0x0a, 0, 0x0e, 0x17, 0x14, 0x11, 0x1a, 0x1b, 0x20, 0x23, 0x26, 0x27, 0x28, 0x2a, 0x2c, 0x2b] }, CustomAttributeType: Coded = { bits: 3, tables: [-1, -1, 6, 0x0a, -1] },
  HasFieldMarshal: Coded = { bits: 1, tables: [4, 8] }, HasDeclSecurity: Coded = { bits: 2, tables: [2, 6, 0x20] }, HasSemantics: Coded = { bits: 1, tables: [0x14, 0x17] }, MethodDefOrRef: Coded = { bits: 1, tables: [6, 0x0a] }, MemberForwarded: Coded = { bits: 1, tables: [4, 6] };
type Table = { row: number };
const T = (row: number): Table => ({ row });
type Col = 2 | 4 | "s" | "g" | "b" | Table | Coded;
/** Columns of the tables up to AssemblyRef: every row size before a table is needed to find where that table starts. */
const SCHEMA: Col[][] = [
  [2, "s", "g", "g", "g"], [ResolutionScope, "s", "s"], [4, "s", "s", TypeDefOrRef, T(4), T(6)], [T(4)], [2, "s", "b"], [T(6)], [4, 2, 2, "s", "b", T(8)], [T(8)],
  [2, 2, "s"], [T(2), TypeDefOrRef], [MemberRefParent, "s", "b"], [2, HasConstant, "b"], [HasCustomAttribute, CustomAttributeType, "b"], [HasFieldMarshal, "b"], [2, HasDeclSecurity, "b"], [2, 4, T(2)],
  [4, T(4)], ["b"], [T(2), T(0x14)], [T(0x14)], [2, "s", TypeDefOrRef], [T(2), T(0x17)], [T(0x17)], [2, "s", "b"],
  [2, T(6), HasSemantics], [T(2), MethodDefOrRef, MethodDefOrRef], ["s"], ["b"], [2, MemberForwarded, "s", T(0x1a)], [4, T(4)], [4, 4], [4],
  [4, 2, 2, 2, 2, 4, "b", "s", "s"], [4], [4, 4, 4], [2, 2, 2, 2, 4, "b", "s", "s", "b"],
];

export interface AssemblyRef { name: string; version: string }
export interface Assembly {
  name?: string; version?: string; /** Runtime the metadata was written for, e.g. v4.0.30319. */ runtime: string; /** e.g. .NETCoreApp,Version=v8.0 */ targetFramework?: string;
  references: AssemblyRef[]; types: { namespace: string; name: string }[]; typeCount: number; methodCount: number; nativeLibraries: string[]; strongName: boolean; urls: string[];
}

const MAX_ROWS = 0x1000000, MAX_TYPES = 50_000;
/** A compressed unsigned integer (1, 2 or 4 bytes): [value, bytes used]. */
function packed(r: Reader, o: number): [number, number] {
  const a = r.u8(o);
  if (!(a & 0x80)) return [a, 1];
  if (!(a & 0x40)) return [((a & 0x3f) << 8) | r.u8(o + 1), 2];
  return [(a & 0x1f) * 0x1000000 + (r.u8(o + 1) << 16) + (r.u8(o + 2) << 8) + r.u8(o + 3), 4];
}

/** Null when the file is a PE without .NET metadata. Throws BinaryParseError when the metadata is damaged. */
export function parseAssembly(bytes: Uint8Array): Assembly | null {
  if (!isPe(bytes)) return null;
  const pe = parsePe(bytes); const clr = (pe.extra.dataDirectories as { name: string; rva: number; size: number }[]).find((d) => d.name === "CLR runtime");
  if (!clr) return null;
  const r = new Reader(bytes);
  const at = (rva: number) => { for (const s of pe.sections) { const d = rva - (s.addr - pe.imageBase); if (d >= 0 && d < s.fileSize) return s.offset + d; } throw new Error("the .NET header points outside the file"); };
  const cli = at(clr.rva), root = at(r.u32(cli + 8)), flags = r.u32(cli + 16);
  if (r.u32(root) !== 0x424a5342) throw new Error("the .NET metadata signature is missing");
  const vlen = r.u32(root + 12); const runtime = r.cstr(root + 16, Math.min(vlen, 255)); let o = root + 16 + vlen; const nstreams = r.u16(o + 2); o += 4;
  const streams = new Map<string, { at: number; size: number }>();
  for (let i = 0; i < Math.min(nstreams, 16); i++) { const name = r.cstr(o + 8, 32); streams.set(name, { at: root + r.u32(o), size: r.u32(o + 4) }); o += 8 + ((name.length + 4) & ~3); }
  const tables = streams.get("#~") ?? streams.get("#-"), str = streams.get("#Strings"), blob = streams.get("#Blob"), us = streams.get("#US");
  if (!tables || !str) throw new Error("the .NET metadata has no tables");

  const heaps = r.u8(tables.at + 6), lo = r.u32(tables.at + 8), hi = r.u32(tables.at + 12); const rows = new Array<number>(64).fill(0); o = tables.at + 24;
  for (let t = 0; t < 64; t++) if (t < 32 ? (lo >>> t) & 1 : (hi >>> (t - 32)) & 1) { rows[t] = r.u32(o); if (rows[t]! > MAX_ROWS) throw new Error("a .NET table claims too many rows"); o += 4; }
  if (heaps & 0x40) o += 4;
  const width = (c: Col): number => {
    if (typeof c === "number") return c;
    if (typeof c === "string") return heaps & { s: 1, g: 2, b: 4 }[c] ? 4 : 2;
    if ("row" in c) return rows[c.row]! < 0x10000 ? 2 : 4;
    return Math.max(...c.tables.map((t) => (t < 0 ? 0 : rows[t]!))) < 2 ** (16 - c.bits) ? 2 : 4;
  };
  const layout = SCHEMA.map((cols) => { const w = cols.map(width); return { w, size: w.reduce((a, b) => a + b, 0) }; });
  const start: number[] = []; for (let t = 0; t < SCHEMA.length; t++) { start[t] = o; o += rows[t]! * layout[t]!.size; }
  const cell = (t: number, row: number, col: number) => { let p = start[t]! + (row - 1) * layout[t]!.size; for (let i = 0; i < col; i++) p += layout[t]!.w[i]!; return layout[t]!.w[col] === 4 ? r.u32(p) : r.u16(p); };
  const text = (i: number) => (i > 0 && i < str.size ? r.cstr(str.at + i, 1024) : "");
  const inRange = (t: number, row: number) => row >= 1 && row <= rows[t]!;
  const version = (t: number, row: number, first: number) => [0, 1, 2, 3].map((i) => cell(t, row, first + i)).join(".");

  const out: Assembly = { runtime, references: [], types: [], typeCount: Math.max(0, rows[2]! - 1), methodCount: rows[6]!, nativeLibraries: [], strongName: !!(flags & 8), urls: [] };
  if (rows[0x20]) { out.name = text(cell(0x20, 1, 7)); out.version = version(0x20, 1, 1); }
  for (let i = 1; i <= Math.min(rows[0x23]!, 5000); i++) out.references.push({ name: text(cell(0x23, i, 6)), version: version(0x23, i, 0) });
  for (let i = 2; i <= Math.min(rows[2]!, MAX_TYPES); i++) out.types.push({ namespace: text(cell(2, i, 2)), name: text(cell(2, i, 1)) }); // row 1 is <Module>
  for (let i = 1; i <= Math.min(rows[0x1a]!, 1000); i++) out.nativeLibraries.push(text(cell(0x1a, i, 0)));

  // [assembly: TargetFramework("…")]: CustomAttribute on the Assembly row whose constructor belongs to that type
  if (blob) for (let i = 1; i <= Math.min(rows[0x0c]!, 100_000); i++) {
    if ((cell(0x0c, i, 0) & 31) !== 14) continue; // parent is not the assembly
    const ctor = cell(0x0c, i, 1); if ((ctor & 7) !== 3 || !inRange(0x0a, ctor >>> 3)) continue;
    const cls = cell(0x0a, ctor >>> 3, 0); if ((cls & 7) !== 1 || !inRange(1, cls >>> 3) || text(cell(1, cls >>> 3, 1)) !== "TargetFrameworkAttribute") continue;
    const b = blob.at + cell(0x0c, i, 2); const [, used] = packed(r, b); if (r.u16(b + used) !== 1) continue;
    const [n, u2] = packed(r, b + used + 2); out.targetFramework = utf8(r.slice(b + used + 2 + u2, Math.min(n, 200))); break;
  }

  // text constants (#US, UTF-16): only web addresses are kept
  if (us) {
    const wide = new TextDecoder("utf-16le"); const seen = new Set<string>(); const end = Math.min(us.at + us.size, bytes.length); let p = us.at + 1;
    while (p < end && seen.size < 500) { const [n, used] = packed(r, p); if (n > 12 && p + used + n <= end) for (const u of findUrls(wide.decode(bytes.subarray(p + used, p + used + Math.min(n - 1, 20_000))), 20)) seen.add(u); p += used + n; }
    out.urls = [...seen];
  }
  return out;
}

/* ---------------- what the names mean ---------------- */

const FRAMEWORK = /^(?:mscorlib|netstandard|System|WindowsBase|Presentation(?:Core|Framework)|WindowsFormsIntegration|UIAutomation\w*|Microsoft\.(?:CSharp|VisualBasic(?:\.Core)?|Win32\.\w+(?:\.\w+)*))$|^System\./;
const NUGET_SYSTEM = /^System\.(?:CommandLine|Data\.SQLite|Data\.SqlClient|Reactive|Linq\.Async|IdentityModel\.Tokens\.Jwt|ServiceModel)/;
const KNOWN: [RegExp, string, PackageSdk["category"]][] = [
  [/^UnityEngine(?:\.|$)/, "Unity", "game-engine"], [/^GodotSharp$/, "Godot", "game-engine"], [/^MonoGame\./, "MonoGame", "game-engine"], [/^BepInEx/, "BepInEx", "other"], [/^0Harmony$/, "Harmony", "other"],
  [/^PresentationFramework$/, "WPF", "ui"], [/^System\.Windows\.Forms$/, "Windows Forms", "ui"], [/^Avalonia(?:\.|$)/, "Avalonia", "ui"], [/^Microsoft\.Maui/, "MAUI", "framework"], [/^Xamarin\./, "Xamarin", "framework"], [/^Microsoft\.WinUI$|^Microsoft\.UI\.Xaml/, "WinUI", "ui"], [/^Eto$/, "Eto.Forms", "ui"],
  [/^Microsoft\.AspNetCore/, "ASP.NET Core", "framework"], [/^System\.Web$/, "ASP.NET", "framework"], [/^Microsoft\.AspNetCore\.Components/, "Blazor", "framework"], [/^Grpc\./, "gRPC", "networking"], [/^RestSharp$/, "RestSharp", "networking"],
  [/^Microsoft\.EntityFrameworkCore|^EntityFramework$/, "Entity Framework", "database"], [/^Dapper$/, "Dapper", "database"], [/^Npgsql/, "Npgsql (PostgreSQL)", "database"], [/^(?:Microsoft\.Data\.Sqlite|System\.Data\.SQLite)/, "SQLite", "database"], [/^MongoDB\./, "MongoDB driver", "database"], [/^StackExchange\.Redis$/, "StackExchange.Redis", "database"],
  [/^Newtonsoft\.Json$/, "Json.NET", "other"], [/^Serilog/, "Serilog", "other"], [/^NLog$/, "NLog", "other"], [/^log4net$/, "log4net", "other"], [/^Sentry(?:\.|$)/, "Sentry", "crash-reporting"], [/^Microsoft\.ApplicationInsights/, "Application Insights", "analytics"], [/^Stripe\.net$/, "Stripe", "payments"], [/^AWSSDK\./, "AWS SDK", "other"], [/^Azure\./, "Azure SDK", "other"], [/^FSharp\.Core$/, "F#", "language"],
];

/** Put one assembly's facts, references and types into `p`. `path` names the file inside the package. */
function describe(p: PackageAnalysis, a: Assembly, path: string): void {
  const src = (t: string) => `${path} (.NET ${t})`;
  addFact(p, "assembly", "Assembly", a.name && `${a.name} ${a.version}`, src("Assembly table")); addFact(p, "targetFramework", "Built for", a.targetFramework, src("TargetFrameworkAttribute")); addFact(p, "runtime", "Metadata version", a.runtime, src("metadata header"));
  addFact(p, "classes", "Types", `${plural(a.typeCount, "type")}, ${plural(a.methodCount, "method")}`, src("TypeDef and MethodDef tables"));
  const own = a.references.filter((x) => FRAMEWORK.test(x.name) && !NUGET_SYSTEM.test(x.name)), others = a.references.filter((x) => x.name && !own.includes(x));
  addFact(p, "frameworkReferences", "Parts of .NET it uses", own.map((x) => x.name).join(", "), src("AssemblyRef table")); addFact(p, "native", "Native libraries it calls", a.nativeLibraries.join(", "), src("ModuleRef table"));
  for (const x of others) addDependency(p, { name: x.name, version: x.version, ecosystem: "nuget", source: src("AssemblyRef table; package name inferred from the assembly name") });
  for (const [re, name, category] of KNOWN) { const x = a.references.find((y) => re.test(y.name)); if (x && !p.sdks.some((s) => s.name === name)) p.sdks.push({ name, category, version: x.version === "0.0.0.0" ? undefined : x.version, confidence: "high", source: src(`reference to ${x.name}`) }); }
  if (a.strongName) p.signing.push({ scheme: "Strong name (identity only, not a publisher signature)", verified: false, source: src("header flags") });
  for (const url of a.urls) p.urls.push({ url, source: src("text constant") });
  const tree = new Map<string, number>(); for (const t of a.types) { const n = t.namespace || "(no namespace)"; tree.set(clip(n, 200), (tree.get(clip(n, 200)) ?? 0) + 1); }
  p.codeTree = [...tree].map(([name, classes]) => ({ name, classes })).sort((x, y) => y.classes - x.classes || x.name.localeCompare(y.name)).slice(0, 200);
  if (others.length) p.limitations.push("Versions of .NET references are assembly versions, which can differ from the NuGet package version.");
  p.limitations.push("Types were read by name only; the IL code was not decompiled.");
}

/** Null when the file is not a .NET assembly. */
export function analyzeDotnet(name: string, bytes: Uint8Array): PackageAnalysis | null {
  const p = emptyPackage("dotnet", "Program or library (.NET)"); let a: Assembly | null;
  try { a = parseAssembly(bytes); } catch (e) { p.limitations.push(`This is a Windows program whose headers or .NET data are damaged: ${(e as Error).message}.`); return isPe(bytes) && holdsMetadata(bytes) ? p : null; }
  if (!a) return null;
  p.name = a.name; addFact(p, "id", "Assembly name", a.name, `${name} (.NET Assembly table)`); addFact(p, "version", "Version", a.version, `${name} (.NET Assembly table)`); describe(p, a, name);
  return p;
}
const holdsMetadata = (b: Uint8Array) => { for (let i = b.indexOf(0x42); i >= 0; i = b.indexOf(0x42, i + 1)) if (b[i + 1] === 0x53 && b[i + 2] === 0x4a && b[i + 3] === 0x42) return true; return false; };

/* ---------------- NuGet ---------------- */

export const nuspecOf = (entries: ArchiveEntry[]): ArchiveEntry | undefined => entries.find((e) => /^[^/]+\.nuspec$/i.test(e.path));
const unescape = (s: string) => s.replace(/&(amp|lt|gt|quot|apos);/g, (_, k: string) => ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" })[k]!);

export function analyzeNuget(entries: ArchiveEntry[], opts: PackageOptions = {}): PackageAnalysis {
  const p = emptyPackage("nuget", "NuGet package (.nupkg)"); const spec = nuspecOf(entries)!; const xml = textOf(spec.data, 500_000); const src = (k: string) => `${spec.path} (${k})`;
  const tag = (k: string) => { const m = new RegExp(`<${k}(?:\\s[^<>]{0,300})?>([^<]{0,2000})</${k}>`, "i").exec(xml); return m ? unescape(m[1]!.trim()) : undefined; };
  p.name = tag("title") || tag("id");
  addFact(p, "id", "Package", tag("id"), src("id")); addFact(p, "version", "Version", tag("version"), src("version")); addFact(p, "description", "Description", tag("description"), src("description")); addFact(p, "authors", "Authors", tag("authors"), src("authors")); addFact(p, "license", "Licence", tag("license") ?? tag("licenseUrl"), src("license"));
  const repo = /<repository\s[^<>]{0,500}?\burl="([^"<>]{1,300})"/i.exec(xml)?.[1]; addFact(p, "repository", "Source code", repo, src("repository"));
  for (const [k, u] of [["projectUrl", tag("projectUrl")], ["repository", repo]] as const) if (u) p.urls.push({ url: u, source: src(k) });
  for (const m of xml.matchAll(/<dependency\s([^<>]{1,500})>/gi)) { const id = /\bid="([^"]{1,200})"/i.exec(m[1]!)?.[1], version = /\bversion="([^"]{1,100})"/i.exec(m[1]!)?.[1]; if (id) addDependency(p, { name: id, version, ecosystem: "nuget", source: src("dependencies") }); }
  addFact(p, "frameworks", "Built for", [...new Set(entries.map((e) => /^(?:lib|ref)\/([^/]+)\/[^/]+\.dll$/i.exec(e.path)?.[1]).filter(Boolean))].join(", "), "folders under lib/");
  for (const e of entries) if (/^(?:tools\/(?:init|install|uninstall)\.ps1|build(?:Transitive|MultiTargeting)?\/(?:[^/]+\/)?[^/]+\.(?:targets|props))$/i.test(e.path)) p.entryPoints.push({ kind: "script", name: e.path, exposed: false, detail: /\.ps1$/i.test(e.path) ? "PowerShell script that Visual Studio may run when the package is added" : "Build steps added to every project that uses the package", source: e.path });
  const scripts = p.entryPoints.filter((x) => x.kind === "script"); if (scripts.length) p.findings.push({ area: "security", severity: "low", title: "Adds steps to the build of projects that use it", detail: `${scripts.slice(0, 8).map((x) => x.name).join(", ")} can run commands while such a project is built or the package is added. Read them first.`, source: scripts[0]!.source });
  if (entries.some((e) => e.path === ".signature.p7s")) p.signing.push({ scheme: "NuGet package signature", verified: false, source: ".signature.p7s" });
  const dll = entries.filter((e) => /^lib\/.*\.dll$/i.test(e.path)).sort((a, b) => b.bytes - a.bytes)[0]; // one of the per-framework builds stands for all
  if (dll && !opts.signal?.aborted) { const deps = p.dependencies; p.dependencies = []; try { const a = parseAssembly(dll.data); if (a) describe(p, a, dll.path); } catch (e) { p.limitations.push(`${dll.path} could not be read: ${(e as Error).message}.`); } p.dependencies = deps; } // the nuspec names the packages; assembly names would only repeat them
  return p;
}
