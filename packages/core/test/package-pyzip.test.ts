import { describe, expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";
import { analyzePyc, analyzePython, isSdist, isWheel, isZipapp, parseMetadata, parseRequirement, pycVersion } from "../src/analyze/package/pyzip";
import { readZip } from "../src/analyze/archive";
import { concat, fuzz } from "./package-helpers";

const e = (path: string, data: string | Uint8Array = "") => { const d = typeof data === "string" ? strToU8(data) : data; return { path, data: d, bytes: d.length }; };
const facts = (p: { facts: { key: string; value: string }[] }) => Object.fromEntries(p.facts.map((f) => [f.key, f.value]));
const NONE = new Uint8Array(0);
const META = "Metadata-Version: 2.1\nName: acme\nVersion: 1.4\nSummary: Acme tools\nLicense: UNKNOWN\nRequires-Python: >=3.9\nProject-URL: Source, https://github.com/acme/acme\nRequires-Dist: requests[socks] (>=2.31)\nRequires-Dist: rich>=13,<15 ; extra == 'cli'\n\nName: not a header\n";
const pyc = (magic: number, flags = 0, stamp = 0) => { const b = new Uint8Array(20); const d = new DataView(b.buffer); d.setUint16(0, magic, true); b.set([13, 10], 2); d.setUint32(4, flags, true); d.setUint32(8, stamp, true); return b; };

describe("python packages", () => {
  it("wheel: identity, requirements with markers, commands, native modules", () => {
    const entries = [e("acme/__init__.py"), e("acme/_fast.cpython-312-x86_64-linux-gnu.so"), e("acme-1.4.dist-info/METADATA", META), e("acme-1.4.dist-info/WHEEL", "Wheel-Version: 1.0\nTag: cp312-cp312-manylinux_2_17_x86_64\n"), e("acme-1.4.dist-info/entry_points.txt", "[console_scripts]\nacme = acme.cli:main\n\n[acme.plugins]\nx = acme.x\n")];
    expect(isWheel(entries)).toBe(true); const p = analyzePython("acme.whl", NONE, entries);
    expect(p.label).toBe("Python package (wheel)");
    expect(facts(p)).toEqual({ id: "acme", version: "1.4", description: "Acme tools", requiresPython: ">=3.9", tags: "cp312-cp312-manylinux_2_17_x86_64", modules: "1 source file", native: "acme/_fast.cpython-312-x86_64-linux-gnu.so" });
    expect(p.dependencies).toEqual([{ name: "requests", version: ">=2.31", ecosystem: "pypi", source: "acme-1.4.dist-info/METADATA (Requires-Dist)" }, { name: "rich", version: ">=13,<15", ecosystem: "pypi", source: "acme-1.4.dist-info/METADATA (Requires-Dist); only when extra == 'cli'" }]);
    expect(p.entryPoints.map((x) => [x.kind, x.name, x.detail])).toEqual([["command", "acme", "Command that runs acme.cli:main"], ["extension", "x", "Plugin for acme.plugins: acme.x"]]);
    expect(p.urls.map((u) => u.url)).toEqual(["https://github.com/acme/acme"]);
  });
  it("sdist: setup.py runs at install; a plain repo is not an sdist", () => {
    const entries = [e("acme-1.4/PKG-INFO", META), e("acme-1.4/setup.py", "setup()"), e("acme-1.4/src/acme.egg-info/PKG-INFO", "Name: other\n")];
    expect(isSdist(entries)).toBe(true); expect(isSdist([e("acme/setup.py")])).toBe(false);
    const p = analyzePython("acme-1.4.tar.gz", NONE, entries); expect(p.label).toBe("Python source package"); expect(facts(p).id).toBe("acme"); expect(p.findings.map((f) => f.title)).toEqual(["Runs its own code while it is installed"]);
  });
  it("zipapp: interpreter line, .pyc-only code is a stated limit", () => {
    const bytes = concat(strToU8("#!/usr/bin/env python3\n"), zipSync({ "__main__.pyc": pyc(3531) })); const entries = [e("__main__.pyc", pyc(3531))];
    expect(isZipapp("tool", bytes, entries)).toBe(true); expect(isZipapp("repo.zip", zipSync({ a: NONE }), [e("__main__.py")])).toBe(false);
    const p = analyzePython("tool", bytes, entries); expect(facts(p)).toMatchObject({ interpreter: "/usr/bin/env python3", bytecode: "3.12" }); expect(p.limitations.join()).toMatch(/Only compiled \.pyc/);
  });
  it("requirement and header lines", () => {
    expect(parseRequirement("a.b-c")).toEqual({ name: "a.b-c", version: undefined, marker: undefined }); expect(parseRequirement(">=1")).toBeNull();
    expect(parseMetadata(META).get("name")).toEqual(["acme"]); expect(parseMetadata("")).toEqual(new Map());
  });
  it("bytecode numbers of released Pythons (importlib's own list)", () => {
    expect([62211, 3230, 3379, 3394, 3413, 3425, 3439, 3495, 3531, 3571, 3627].map((n) => pycVersion(pyc(n)))).toEqual(["2.7", "3.3", "3.6", "3.7", "3.8", "3.9", "3.10", "3.11", "3.12", "3.13", "3.14"]);
    expect(pycVersion(pyc(9000))).toBeUndefined(); expect(pycVersion(pyc(3000))).toBeUndefined(); expect(pycVersion(strToU8("a normal text file"))).toBeUndefined();
    expect(facts(analyzePyc("a.pyc", pyc(3531, 0, 1700000000))!)).toEqual({ bytecode: "3.12", sourceDate: "2023-11-14T22:13:20.000Z" }); expect(facts(analyzePyc("a.pyc", pyc(3531, 1, 1700000000))!)).toEqual({ bytecode: "3.12" });
  });
  it("survives damaged files", () => {
    const z = zipSync({ "acme-1.4.dist-info/METADATA": strToU8(META), "acme-1.4.dist-info/entry_points.txt": strToU8("[a]\nb=c\n") });
    fuzz(z, (b) => { let en; try { en = readZip(b).entries; } catch { return; } analyzePython("x.whl", b, en); }); fuzz(pyc(3531), (b) => analyzePyc("x.pyc", b));
    fuzz(strToU8(META), (b) => analyzePython("x.whl", NONE, [e("a.dist-info/METADATA", b)]));
  });
});
