import fs from "node:fs";
import zlib from "node:zlib";
import { describe, expect, it } from "vitest";
import { gzipSync, strFromU8, strToU8 } from "fflate";
import { analyzeAppImage, analyzeDeb, analyzeRpm, analyzeSnapOrFlatpak, isAppImage, isDeb, isRpm, isSnap, parseControl, readAr, readCpio } from "../src/analyze/package/deb";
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
  it.each([["xz", "xz"], ["zstd", "zst"]])("%s parts: the same package reads the same", (name, ext) => {
    const text = (n: string) => { const { analysis, files } = analyzeDeb(fixture(n)); return JSON.stringify([analysis, files.map((f) => [f.path, strFromU8(f.data)])]); };
    expect(text(`acme-notes-${name}.deb`)).toBe(text("acme-notes-gzip.deb").replaceAll(".tar.gz", `.tar.${ext}`));
  });
  it("a damaged part and one packed with bzip2 are stated limits", () => {
    const b = fixture("acme-notes-xz.deb"); b[b.length - 100]! ^= 1; const { analysis: p } = analyzeDeb(b); expect(facts(p).id).toBe("acme-notes"); expect(p.limitations).toEqual([expect.stringMatching(/^data\.tar\.xz could not be read: Damaged XZ data/)]);
    const old = concat(strToU8("!<arch>\n"), strToU8(`${"control.tar.bz2".padEnd(16)}${"0".padEnd(32)}${"3".padEnd(10)}\`\nBZh\n`)); expect(analyzeDeb(old).analysis.limitations[0]).toMatch(/control\.tar\.bz2 is compressed with bzip2, which cannot be opened here.*description, dependencies and scripts/);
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
  it("survives damage", () => { for (const n of ["gzip", "xz", "zstd"]) fuzz(fixture(`acme-notes-${n}.deb`), (b) => analyzeDeb(b)); });
});

/** Tag, type, values: what rpmbuild writes, in the smallest form. */
function header(tags: [number, 4 | 6 | 7 | 8 | 9, string[] | number[]][]): Uint8Array {
  const index: Uint8Array[] = [], store: Uint8Array[] = []; let off = 0;
  for (const [tag, type, v] of tags) { const d = type === 4 ? be32(...(v as number[])) : type === 7 ? new Uint8Array(v as number[]) : strToU8((v as string[]).map((s) => `${s}\0`).join("")); const pad = type === 4 ? (4 - (off % 4)) % 4 : 0; off += pad; store.push(new Uint8Array(pad), d); index.push(be32(tag, type, off, v.length)); off += d.length; }
  return concat(Uint8Array.from([0x8e, 0xad, 0xe8, 1, 0, 0, 0, 0]), be32(tags.length, off), ...index, ...store);
}
/** A cpio archive as rpmbuild writes it ("newc"). */
function cpio(files: [path: string, mode: number, body: string, links?: number][]): Uint8Array {
  const whole = (b: Uint8Array) => concat(b, new Uint8Array(-b.length & 3)), hex = (n: number) => n.toString(16).padStart(8, "0");
  return concat(...[...files, ["TRAILER!!!", 0, "", 1] as [string, number, string, number]].flatMap(([path, mode, body, links = 1]) => [whole(strToU8(`070701${[0, mode, 0, 0, links, 0, body.length, 0, 0, 0, 0, path.length + 1, 0].map(hex).join("")}${path}\0`)), whole(strToU8(body))]));
}
const rpm = (payload = strToU8("payload"), packing = "zstd") => {
  const lead = new Uint8Array(96); lead.set([0xed, 0xab, 0xee, 0xdb, 3]); const sig = header([[1005, 7, [1, 2, 3]]]);
  return concat(lead, sig, new Uint8Array((8 - ((96 + sig.length) % 8)) % 8), header([[1000, 6, ["acme"]], [1001, 6, ["2.0"]], [1002, 6, ["3.fc41"]], [1004, 9, ["Acme for tests"]], [1014, 6, ["MIT"]], [1020, 6, ["https://acme.example"]], [1022, 6, ["x86_64"]], [1024, 6, ["systemctl enable acme"]],
    [1048, 4, [12, 0, 10]], [1049, 8, ["glibc", "/bin/sh", "openssl"]], [1050, 8, ["2.38", "", "4"]], [1117, 8, ["a", "b", "c"]], [1125, 6, [packing]]]), payload);
};

describe("rpm", () => {
  it("name, version, requirements with their comparison, scripts, signature", () => {
    const b = rpm(); expect(isRpm(b)).toBe(true); const p = analyzeRpm(b).analysis;
    expect(facts(p)).toEqual({ id: "acme", version: "2.0-3.fc41", architecture: "x86_64", description: "Acme for tests", license: "MIT", homepage: "https://acme.example", payload: "zstd", files: "3 files" });
    expect(p.dependencies.map((d) => `${d.name} ${d.version}`)).toEqual(["glibc >= 2.38", "/bin/sh undefined", "openssl <= 4"]);
    expect(p.entryPoints.map((x) => [x.name, x.detail])).toEqual([["%post", "Runs as root after installation"]]);
    expect(p.signing).toEqual([{ scheme: "RPM signature (GPG)", verified: false, source: "RPM signature header" }]);
    expect(strFromU8(p.nestedFiles[0]!.data)).toBe("systemctl enable acme");
  });
  it("a header that claims more than the file holds is a stated limit", () => {
    const b = rpm().slice(0, 250); const p = analyzeRpm(b).analysis; expect(p.facts).toEqual([]); expect(p.limitations[0]).toMatch(/could not be read completely/);
  });
  it("a value store that is cut off is a stated limit too, even when the names before the cut could be read", () => {
    const b = rpm(); const p = analyzeRpm(b.slice(0, b.length - "payload".length - 3)).analysis; expect(p.limitations[0]).toMatch(/could not be read completely/); expect(analyzeRpm(b).analysis.limitations).toEqual(["The packed files were not read: the archive in the package is damaged or of an unknown kind. Only the RPM header was."]);
  });
  const FILES = cpio([["./usr/share/applications", 0o40755, ""], ["./usr/share/applications/acme.desktop", 0o100644, "[Desktop Entry]\nName=Acme\nExec=/usr/bin/acme\nMimeType=x-scheme-handler/acme;\n"], ["./usr/bin/acme.py", 0o100755, "print(1)\n"], ["./usr/bin/acme", 0o120777, "acme.py"], ["./usr/lib/one", 0o100644, "", 2], ["./usr/lib/two", 0o100644, "same", 2], ["/usr/lib/empty", 0o100644, ""], ["../../etc/x", 0o100644, "x"]]);
  it.each([["", FILES], ["gzip", gzipSync(FILES)], ["zstd", new Uint8Array(zlib.zstdCompressSync(FILES))]])("installed files, %s payload: menu entries and texts, no links, no unsafe paths", (packing, payload) => {
    const { analysis: p, files } = analyzeRpm(rpm(payload, packing)); expect(p.limitations).toEqual(["1 file with a path that leads out of the package was left out."]);
    expect(files.map((f) => [f.path, f.bytes])).toEqual([["usr/share/applications/acme.desktop", 77], ["usr/bin/acme.py", 9], ["usr/lib/two", 4], ["usr/lib/empty", 0]]);
    expect(p.entryPoints.map((x) => x.name)).toEqual(["%post", "/usr/bin/acme", "acme://"]); expect(p.nestedFiles.map((f) => f.path)).toEqual(["rpm-scripts/post.sh", "usr/share/applications/acme.desktop", "usr/bin/acme.py"]);
  });
  it("a payload that is cut short, holds too many files or uses bzip2 is a stated limit", () => {
    const cut = analyzeRpm(rpm(FILES.slice(0, 620), "")); expect(cut.files.map((f) => f.path)).toEqual(["usr/share/applications/acme.desktop", "usr/bin/acme.py"]); expect(cut.analysis.limitations.join()).toMatch(/cut short or damaged/);
    expect(readCpio(FILES.slice(0, 300)).files).toEqual([]); // half of a file is not a file
    expect(readCpio(FILES, 2)).toMatchObject({ files: { length: 2 }, end: "limit" }); expect(readCpio(FILES)).toMatchObject({ unsafe: 1, end: "complete" }); expect(readCpio(new Uint8Array(0))).toEqual({ files: [], unsafe: 0, end: "damaged" });
    expect(analyzeRpm(rpm(strToU8("BZh9"), "bzip2")).analysis.limitations.join()).toMatch(/bzip2, which cannot be opened/);
  });
  it("survives damage", () => { fuzz(rpm(), (b) => analyzeRpm(b)); fuzz(rpm(FILES, ""), (b) => analyzeRpm(b)); fuzz(FILES, (b) => readCpio(b)); });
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
