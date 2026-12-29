import { describe, expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";
import { analyzeDotnet, analyzeNuget, parseAssembly } from "../src/analyze/package/dotnet";
import { readZip } from "../src/analyze/archive";
import { concat, fuzz } from "./package-helpers";

const u16 = (...v: number[]) => Uint8Array.from(v.flatMap((x) => [x & 255, (x >> 8) & 255])), u32 = (...v: number[]) => Uint8Array.from(v.flatMap((x) => [x & 255, (x >>> 8) & 255, (x >>> 16) & 255, x >>> 24]));
const pad4 = (b: Uint8Array) => concat(b, new Uint8Array((4 - (b.length % 4)) % 4));
/** A PE32 with one section that holds the CLI header and metadata, laid out by hand from ECMA-335 II.24 (no .NET compiler on the build machine). */
function assembly(o: { wideStrings?: boolean; methods?: number } = {}): Uint8Array {
  let strs = "\0"; const S = (s: string) => { const at = strs.length; strs += `${s}\0`; return at; }; const s = (x: string) => (o.wideStrings ? u32(S(x)) : u16(S(x)));
  const noString = o.wideStrings ? u32(0) : u16(0); const tfm = ".NETCoreApp,Version=v8.0"; const blob = Uint8Array.from([0, tfm.length + 5, 1, 0, tfm.length, ...strToU8(tfm), 0, 0]);
  const wide = "see https://api.acme.example/v2/sync now"; const us = Uint8Array.from([0, wide.length * 2 + 1, ...[...wide].flatMap((c) => [c.charCodeAt(0), 0]), 0]);
  const asmRef = (name: string, a: number, b: number) => concat(u16(a, b, 0, 0), u32(0), u16(0), s(name), noString, u16(0));
  const extra = Array.from({ length: (o.methods ?? 2) - 2 }, () => concat(new Uint8Array(8), noString, u16(0, 1))); const m = (v: number) => (extra.length ? u32(v) : u16(v)); // a column that can point at a method grows to 4 bytes when there are many
  const tables: [number, Uint8Array[]][] = [
    [0x00, [concat(u16(0), s("Acme.dll"), u16(1, 0, 0))]],
    [0x01, [concat(u16((1 << 2) | 2), s("Object"), s("System")), concat(u16((1 << 2) | 2), s("TargetFrameworkAttribute"), s("System.Runtime.Versioning"))]],
    [0x02, [concat(u32(0), s("<Module>"), s(""), u16(0, 1), m(1)), concat(u32(1), s("Client"), s("Acme.Sync"), u16(5, 1), m(1)), concat(u32(1), s("Server"), s("Acme.Sync"), u16(5, 1), m(2)), concat(u32(1), s("Program"), s(""), u16(5, 1), m(2))]],
    [0x06, [concat(u32(0), u16(0, 0), s("Run"), u16(0, 1)), concat(u32(0), u16(0, 0), s("MessageBox"), u16(0, 1)), ...extra]],
    [0x0a, [concat(m((2 << 3) | 1), s(".ctor"), u16(0))]],
    [0x0c, [concat(m((1 << 5) | 14), m((1 << 3) | 3), u16(1))]],
    [0x1a, [s("user32.dll")]],
    [0x1c, [concat(u16(0), m((2 << 1) | 1), s("MessageBoxW"), u16(1))]],
    [0x20, [concat(u32(0x8004), u16(2, 5, 1, 0), u32(0), u16(0), s("Acme"), noString)]],
    [0x23, [asmRef("System.Runtime", 8, 0), asmRef("Newtonsoft.Json", 13, 0), asmRef("Microsoft.AspNetCore.Http", 8, 0)]],
  ];
  let lo = 0, hi = 0; for (const [t] of tables) if (t < 32) lo |= 1 << t; else hi |= 1 << (t - 32);
  const stream = pad4(concat(u32(0), Uint8Array.from([2, 0, o.wideStrings ? 1 : 0, 1]), u32(lo >>> 0, hi >>> 0, 0, 0), u32(...tables.map(([, r]) => r.length)), ...tables.map(([, r]) => { let b = concat(...r.slice(0, 10)); for (let i = 10; i < r.length; i += 5000) b = concat(b, ...r.slice(i, i + 5000)); return b; })));
  const parts: [string, Uint8Array][] = [["#~", stream], ["#Strings", pad4(strToU8(strs))], ["#US", pad4(us)], ["#Blob", pad4(blob)]];
  const name = (n: string) => { const b = strToU8(`${n}\0`); return pad4(b); }; const ver = pad4(strToU8("v4.0.30319\0"));
  let off = 16 + ver.length + 4 + parts.reduce((n, [k]) => n + 8 + name(k).length, 0); const heads = parts.map(([k, d]) => { const h = concat(u32(off, d.length), name(k)); off += d.length; return h; });
  const meta = concat(u32(0x424a5342), u16(1, 1), u32(0, ver.length), ver, u16(0, parts.length), ...heads, ...parts.map(([, d]) => d));
  const RVA = 0x2000; const cli = concat(u32(72), u16(2, 5), u32(RVA + 72, meta.length, 0x9), new Uint8Array(72 - 20)); const body = concat(cli, meta);
  const dirs = Array.from({ length: 16 }, (_, i) => (i === 14 ? u32(RVA, 72) : u32(0, 0)));
  const opt = concat(u16(0x10b), new Uint8Array(14), u32(0), u32(0, 0), u32(0x400000, 0x2000, 0x200), new Uint8Array(28), u16(3, 0), new Uint8Array(20), u32(16), ...dirs);
  const dos = new Uint8Array(0x80); dos.set([0x4d, 0x5a]); dos.set(u32(0x80), 0x3c);
  const head = concat(dos, strToU8("PE\0\0"), u16(0x14c, 1), u32(0, 0, 0), u16(opt.length, 0x2002), opt, strToU8(".text\0\0\0"), u32(body.length, RVA, body.length, 0x200), u32(0, 0, 0), u32(0x60000020));
  return concat(head, new Uint8Array(0x200 - head.length), body);
}

describe(".NET metadata", () => {
  for (const wideStrings of [false, true]) it(`tables with ${wideStrings ? "4" : "2"}-byte string indexes`, () => {
    expect(parseAssembly(assembly({ wideStrings }))).toEqual({
      name: "Acme", version: "2.5.1.0", runtime: "v4.0.30319", targetFramework: ".NETCoreApp,Version=v8.0", references: [{ name: "System.Runtime", version: "8.0.0.0" }, { name: "Newtonsoft.Json", version: "13.0.0.0" }, { name: "Microsoft.AspNetCore.Http", version: "8.0.0.0" }],
      types: [{ namespace: "Acme.Sync", name: "Client" }, { namespace: "Acme.Sync", name: "Server" }, { namespace: "", name: "Program" }], typeCount: 3, methodCount: 2, nativeLibraries: ["user32.dll"], strongName: true, urls: ["https://api.acme.example/v2/sync"] });
  });
  it("more than 65,535 methods widen every column that can point at one", () => {
    expect(parseAssembly(assembly({ methods: 70_000 }))).toMatchObject({ name: "Acme", methodCount: 70_000, targetFramework: ".NETCoreApp,Version=v8.0", nativeLibraries: ["user32.dll"], references: [{ name: "System.Runtime", version: "8.0.0.0" }, { name: "Newtonsoft.Json" }, { name: "Microsoft.AspNetCore.Http" }] });
  });
  it("facts, inferred packages (said so), technologies, types by namespace", () => {
    const p = analyzeDotnet("Acme.dll", assembly())!;
    expect(Object.fromEntries(p.facts.map((f) => [f.key, f.value]))).toEqual({ id: "Acme", version: "2.5.1.0", assembly: "Acme 2.5.1.0", targetFramework: ".NETCoreApp,Version=v8.0", runtime: "v4.0.30319", classes: "3 types, 2 methods", frameworkReferences: "System.Runtime", native: "user32.dll" });
    expect(p.dependencies.map((d) => `${d.name} ${d.version}`)).toEqual(["Newtonsoft.Json 13.0.0.0", "Microsoft.AspNetCore.Http 8.0.0.0"]);
    expect(p.dependencies[0]!.source).toMatch(/inferred from the assembly name/);
    expect(p.sdks.map((s) => s.name).sort()).toEqual(["ASP.NET Core", "Json.NET"]);
    expect(p.codeTree).toEqual([{ name: "Acme.Sync", classes: 2 }, { name: "(no namespace)", classes: 1 }]);
    expect(p.signing[0]).toMatchObject({ verified: false }); expect(p.urls[0]!.url).toBe("https://api.acme.example/v2/sync");
  });
  it("a native program is not .NET", () => { const b = assembly(); b.fill(0, 0x80 + 24 + 96 + 14 * 8, 0x80 + 24 + 96 + 15 * 8); expect(analyzeDotnet("x.exe", b)).toBeNull(); });
  it("row counts and a CLI header that point outside the file are reported, not followed", () => {
    const b = assembly(); const at = 0x200 + 72 + 16 + 12 + 4; // first stream header
    const tables = 0x200 + 72 + new DataView(b.buffer).getUint32(at, true); const huge = b.slice(); huge.set(u32(0xffffffff), tables + 24 + 8);
    expect(() => parseAssembly(huge)).toThrow(/too many rows/); expect(analyzeDotnet("x", huge)!.limitations[0]).toMatch(/damaged/);
    const far = b.slice(); far.set(u32(0x7fffffff), 0x200 + 8); expect(() => parseAssembly(far)).toThrow(/\.NET header points outside/);
  });
  it("survives damage", () => { const good = assembly(); fuzz(good, (b) => analyzeDotnet("x.dll", b)); for (let i = 0x200; i < good.length; i += 3) { const c = good.slice(); c[i] = 0xff; analyzeDotnet("x.dll", c); } });
});

describe("NuGet", () => {
  it("nuspec, dependencies, frameworks, build steps, types of the largest library", () => {
    const nuspec = `<package><metadata><id>Acme.Sync</id><version>2.5.1</version><authors>Acme</authors><license type="expression">MIT</license><description>Sync &amp; go</description><repository type="git" url="https://github.com/acme/sync" /><dependencies><group targetFramework="net8.0"><dependency id="Newtonsoft.Json" version="[13.0.3, )" exclude="Build" /></group></dependencies></metadata></package>`;
    const p = analyzeNuget(readZip(zipSync({ "Acme.Sync.nuspec": strToU8(nuspec), "lib/net8.0/Acme.dll": assembly(), "lib/netstandard2.0/Acme.dll": strToU8("x"), "build/Acme.Sync.targets": strToU8("<Project/>"), ".signature.p7s": strToU8("x") })).entries);
    expect(Object.fromEntries(p.facts.map((f) => [f.key, f.value]))).toMatchObject({ id: "Acme.Sync", version: "2.5.1", description: "Sync & go", license: "MIT", frameworks: "net8.0, netstandard2.0", repository: "https://github.com/acme/sync" });
    expect(p.dependencies).toEqual([{ name: "Newtonsoft.Json", version: "[13.0.3, )", ecosystem: "nuget", source: "Acme.Sync.nuspec (dependencies)" }]);
    expect(p.findings.map((f) => f.title)).toEqual(["Adds steps to the build of projects that use it"]); expect(p.codeTree[0]).toEqual({ name: "Acme.Sync", classes: 2 }); expect(p.signing[0]!.scheme).toBe("NuGet package signature");
  });
});
