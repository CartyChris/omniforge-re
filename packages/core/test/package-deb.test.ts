import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { strFromU8, strToU8 } from "fflate";
import { analyzeAppImage, analyzeDeb, analyzeRpm, analyzeSnapOrFlatpak, isAppImage, isDeb, isRpm, isSnap, parseControl, readAr } from "../src/analyze/package/deb";
import { be32, concat, fuzz } from "./package-helpers";

const fixture = (n: string) => new Uint8Array(fs.readFileSync(new URL(`./fixtures/packages/${n}`, import.meta.url)));
const facts = (p: { facts: { key: string; value: string }[] }) => Object.fromEntries(p.facts.map((f) => [f.key, f.value]));

describe("deb (made by dpkg-deb)", () => {
  it("control data, dependencies with alternatives, scripts, menu entry and its link type", () => {
    const b = fixture("acme-notes-gzip.deb"); expect(isDeb(b)).toBe(true);
    const { analysis: p, files } = analyzeDeb(b);
    expect(facts(p)).toMatchObject({ id: "acme-notes", version: "1:2.4.0-1", architecture: "amd64", section: "editors", homepage: "https://acme.example/notes", description: "Notes for tests", files: "2 files" });
    expect(p.dependencies.map((d) => [d.name, d.version, d.source])).toEqual([
      ["dpkg", ">= 1.17", "control.tar.gz/control (Pre-Depends)"], ["libc6", ">= 2.31", "control.tar.gz/control (Depends)"], ["libgtk-3-0t64", undefined, "control.tar.gz/control (Depends) — or: libgtk-3-0 (>= 3.24)"], ["python3", undefined, "control.tar.gz/control (Depends)"]]);
    expect(p.entryPoints.map((x) => [x.kind, x.name, x.exposed])).toEqual([["script", "postinst", false], ["main", "/opt/acme/notes %U", false], ["url-scheme", "acme://", true]]);
    expect(p.findings.map((f) => f.title)).toEqual(["Runs its own scripts as administrator"]);
    expect(p.nestedFiles.map((f) => f.path).sort()).toEqual(["DEBIAN/postinst", "opt/acme/notes.py", "usr/share/applications/acme.desktop"]);
    expect(files.map((f) => f.path)).toContain("opt/acme/notes.py"); expect(p.limitations).toEqual([]);
  });
  it("XZ parts: says what was not read instead of reporting an empty package", () => {
    const { analysis: p } = analyzeDeb(fixture("acme-notes-xz.deb"));
    expect(p.facts).toEqual([]); expect(p.limitations.join(" ")).toMatch(/control\.tar\.xz is compressed with XZ.*description, dependencies and scripts.*data\.tar\.xz.*installed files/);
  });
  it("ar: names, odd-size padding, and a header whose size runs past the end", () => {
    const m = (name: string, size: number | string, body: string) => strToU8(`${name.padEnd(16)}${"0".padEnd(12)}${"0".padEnd(6)}${"0".padEnd(6)}${"100644".padEnd(8)}${String(size).padEnd(10)}\`\n${body}`);
    const good = concat(strToU8("!<arch>\n"), m("a/", 3, "abc\n"), m("b", 1, "x"));
    expect(readAr(good).complete).toBe(true); // only the last pad byte is missing, which holds nothing
    expect(readAr(good).members.map((x) => [x.name, strFromU8(x.data)])).toEqual([["a", "abc"], ["b", "x"]]);
    const bad = readAr(concat(strToU8("!<arch>\n"), m("a", 3, "abc\n"), m("b", 999, "x"))); expect(bad.members.map((x) => x.name)).toEqual(["a"]); expect(bad.complete).toBe(false);
    expect(readAr(concat(strToU8("!<arch>\n"), m("a", "-5", "abc\n"))).members).toEqual([]);
  });
  it("control fields: continuation lines, first value wins", () => expect(parseControl("A: 1\n x\nB:2\nA: 9\n y")).toEqual({ A: "1\nx", B: "2" }));
  it("survives damage", () => fuzz(fixture("acme-notes-gzip.deb"), (b) => analyzeDeb(b)));
});

/** Tag, type, values: what rpmbuild writes, in the smallest form. */
function header(tags: [number, 4 | 6 | 7 | 8 | 9, string[] | number[]][]): Uint8Array {
  const index: Uint8Array[] = [], store: Uint8Array[] = []; let off = 0;
  for (const [tag, type, v] of tags) { const d = type === 4 ? be32(...(v as number[])) : type === 7 ? new Uint8Array(v as number[]) : strToU8((v as string[]).map((s) => `${s}\0`).join("")); const pad = type === 4 ? (4 - (off % 4)) % 4 : 0; off += pad; store.push(new Uint8Array(pad), d); index.push(be32(tag, type, off, v.length)); off += d.length; }
  return concat(Uint8Array.from([0x8e, 0xad, 0xe8, 1, 0, 0, 0, 0]), be32(tags.length, off), ...index, ...store);
}
const rpm = () => {
  const lead = new Uint8Array(96); lead.set([0xed, 0xab, 0xee, 0xdb, 3]); const sig = header([[1005, 7, [1, 2, 3]]]);
  return concat(lead, sig, new Uint8Array((8 - ((96 + sig.length) % 8)) % 8), header([[1000, 6, ["acme"]], [1001, 6, ["2.0"]], [1002, 6, ["3.fc41"]], [1004, 9, ["Acme for tests"]], [1014, 6, ["MIT"]], [1020, 6, ["https://acme.example"]], [1022, 6, ["x86_64"]], [1024, 6, ["systemctl enable acme"]],
    [1048, 4, [12, 0, 10]], [1049, 8, ["glibc", "/bin/sh", "openssl"]], [1050, 8, ["2.38", "", "4"]], [1117, 8, ["a", "b", "c"]], [1125, 6, ["zstd"]]]), strToU8("payload"));
};

describe("rpm", () => {
  it("name, version, requirements with their comparison, scripts, signature", () => {
    const b = rpm(); expect(isRpm(b)).toBe(true); const p = analyzeRpm(b);
    expect(facts(p)).toEqual({ id: "acme", version: "2.0-3.fc41", architecture: "x86_64", description: "Acme for tests", license: "MIT", homepage: "https://acme.example", payload: "zstd", files: "3 files" });
    expect(p.dependencies.map((d) => `${d.name} ${d.version}`)).toEqual(["glibc >= 2.38", "/bin/sh undefined", "openssl <= 4"]);
    expect(p.entryPoints.map((x) => [x.name, x.detail])).toEqual([["%post", "Runs as root after installation"]]);
    expect(p.signing).toEqual([{ scheme: "RPM signature (GPG)", verified: false, source: "RPM signature header" }]);
    expect(strFromU8(p.nestedFiles[0]!.data)).toBe("systemctl enable acme");
  });
  it("a header that claims more than the file holds is a stated limit", () => {
    const b = rpm().slice(0, 250); const p = analyzeRpm(b); expect(p.facts).toEqual([]); expect(p.limitations[0]).toMatch(/could not be read completely/);
  });
  it("a value store that is cut off is a stated limit too, even when the names before the cut could be read", () => {
    const b = rpm(); const p = analyzeRpm(b.slice(0, b.length - "payload".length - 3)); expect(p.limitations[0]).toMatch(/could not be read completely/); expect(analyzeRpm(b).limitations).toHaveLength(1);
  });
  it("survives damage", () => fuzz(rpm(), (b) => analyzeRpm(b)));
});

describe("AppImage, Snap, Flatpak", () => {
  const elf = () => { const b = new Uint8Array(fs.readFileSync(new URL("./fixtures/binary/hello-x86_64.elf", import.meta.url))); b.set([0x41, 0x49, 2], 8); return b; };
  it("AppImage: type, processor, name only as far as the file name goes, honest limit", () => {
    expect(isAppImage(elf())).toBe(true); const p = analyzeAppImage("Acme-1.2.3-x86_64.AppImage", elf());
    expect(facts(p)).toEqual({ format: "AppImage type 2", name: "Acme", version: "1.2.3", architecture: "x86_64" }); expect(p.limitations.join()).toMatch(/SquashFS image that is not opened/);
  });
  it("survives damage", () => fuzz(elf().slice(0, 4000), (b) => { if (isAppImage(b)) analyzeAppImage("x", b); }));
  it("Snap and Flatpak: only the file name", () => {
    expect(isSnap("a.snap", strToU8("hsqs…"))).toBe(true); expect(isSnap("a.snap", strToU8("nope"))).toBe(false);
    expect(facts(analyzeSnapOrFlatpak("dir/acme_12_amd64.snap", false))).toEqual({ id: "acme", version: "12", architecture: "amd64" });
    expect(analyzeSnapOrFlatpak("org.acme.App.flatpak", true)).toMatchObject({ label: "Flatpak bundle", name: "org.acme.App" });
  });
});
