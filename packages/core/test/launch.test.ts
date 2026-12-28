import { strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { allWays, BOXEDWINE, dos83, dosConfig, ENGINE_FILES, engineFilesFor, identifyProgram, inspectFile, inspectInZip, keyFor, loadEngineFiles, prepareLaunch, programsInZip, RETRO_SYSTEMS, sha256Hex, systemById, type LaunchWay } from "../src/index";

const bytes = (n: number, ...at: [number, string | number[]][]) => { const b = new Uint8Array(n); for (const [o, v] of at) b.set(typeof v === "string" ? strToU8(v, true) : v, o); return b; };
/** A minimal PE: MZ header, e_lfanew at 0x3c, machine, optional-header magic, subsystem. */
const pe = (machine: number, pe32plus: boolean) => bytes(1024, [0, "MZ"], [0x3c, [0x80]], [0x80, "PE\0\0"], [0x84, [machine & 255, machine >> 8]], [0x94, [0xe0]], [0x98, [0x0b, pe32plus ? 2 : 1]], [0x98 + 68, [2]]);
const look = async (name: string, b: Uint8Array) => (await inspectFile(new Blob([b as Uint8Array<ArrayBuffer>]), name)).info;
const engines = (ways: LaunchWay[]) => ways.map((w) => w.system ?? w.engine);

describe("launch: what a file is", () => {
  it("tells 32-bit, 64-bit, 16-bit Windows and DOS programs apart by their headers", async () => {
    const win32 = await look("a.exe", pe(0x14c, false)); expect(win32.kind).toBe("windows"); expect(win32.ways[0]!.engine).toBe("wine");
    const win64 = await look("a.exe", pe(0x8664, true)); expect(win64.kind).toBe("windows"); expect(win64.ways.some((w) => w.engine === "wine")).toBe(false); expect(engines(win64.ways)).toContain("mac-wine");
    const ne = await look("a.exe", bytes(512, [0, "MZ"], [0x3c, [0x80]], [0x80, "NE"], [0x80 + 0x36, [2]])); expect(ne.kind).toBe("windows"); expect(engines(ne.ways)).toContain("wine");
    const mz = await look("a.exe", bytes(512, [0, "MZ"])); expect(mz.kind).toBe("dos"); expect(mz.ways[0]!.engine).toBe("dos");
  });
  it("goes by content when the name says nothing", async () => {
    expect(engines((await look("x", bytes(40976, [0, "NES\x1a"]))).ways)).toContain("nes");
    expect((await look("x", bytes(64, [0, "FWS"], [3, [9]]))).kind).toBe("flash");
    const iso = await look("x", bytes(40000, [32769, "CD001"])); expect(iso.kind).toBe("cd"); expect(iso.ways.map((w) => w.engine)).toEqual(expect.arrayContaining(["pc", "qemu"]));
    expect((await look("x", bytes(1474560, [510, [0x55, 0xaa]]))).kind).toBe("floppy");
  });
  it("gives no way, and says why, for what cannot run here", () => {
    for (const [name, entries] of [["a.ipa", ["Payload/A.app/A"]]] as const) { const i = identifyProgram({ name, size: 9, head: strToU8("PK\x03\x04", true), entries: [...entries] }); expect(i.ways).toEqual([]); expect(i.note!.length).toBeGreaterThan(20); }
    const odd = identifyProgram({ name: "a.qqq", size: 3, head: new Uint8Array([1, 2, 3]) }); expect(odd.kind).toBe("unknown"); expect(odd.ways).toEqual([]);
    for (const head of [new Uint8Array(0), strToU8("MZ"), bytes(64, [0, "MZ"], [0x3c, [255, 255, 255, 255]])]) expect(() => identifyProgram({ name: "a.exe", size: head.length, head })).not.toThrow();
  });
  it("looks inside a zip, puts the game before its set-up tools, and follows the program that is picked", async () => {
    expect(programsInZip(["SETUP.EXE", "GAME/DOS4GW.EXE", "GAME/DOOM.EXE", "__MACOSX/X.EXE", "README.TXT"], "doom19.zip")).toEqual(["GAME/DOOM.EXE", "SETUP.EXE", "GAME/DOS4GW.EXE"]);
    const z = new Blob([zipSync({ "old.exe": bytes(512, [0, "MZ"]), "new.exe": pe(0x14c, false) }) as Uint8Array<ArrayBuffer>]);
    expect((await inspectInZip(z, "z.zip", "new.exe")).kind).toBe("windows"); expect((await inspectInZip(z, "z.zip", "old.exe")).kind).toBe("dos");
  });
});

describe("launch: engines", () => {
  it("has pinned files for every system and every browser way", () => {
    for (const s of RETRO_SYSTEMS) for (const f of engineFilesFor({ engine: "retro", where: "browser", system: s.id, label: "", why: "" })) expect(ENGINE_FILES[f], `${s.id}: ${f}`).toBeDefined();
    for (const w of allWays().filter((x) => x.where === "browser" && x.engine !== "retro")) for (const f of engineFilesFor(w, { dosboxX: true })) expect(ENGINE_FILES[f] ?? (BOXEDWINE.files as Record<string, unknown>)[f], f).toBeDefined();
    for (const [n, f] of Object.entries(ENGINE_FILES)) { expect(f.sha256, n).toMatch(/^[0-9a-f]{64}$/); expect(f.url, n).toMatch(/^https:\/\/(cdn\.jsdelivr\.net\/(npm|gh)\/[^ ]+@v?\d|raw\.githubusercontent\.com\/[^/]+\/[^/]+\/[0-9a-f]{40}\/)/); }
    expect(new Set(RETRO_SYSTEMS.map((s) => s.id)).size).toBe(RETRO_SYSTEMS.length);
  });
  const name = Object.keys(ENGINE_FILES).sort((a, b) => ENGINE_FILES[a]!.size - ENGINE_FILES[b]!.size)[0]!; const pin = ENGINE_FILES[name]!;
  it("refuses a file of the right size with other contents, tries twice, and never keeps it", async () => {
    let asked = 0; const kept: string[] = []; const cache = { get: async () => undefined, set: async (k: string) => void kept.push(k) };
    await expect(loadEngineFiles([name], { cache, fetch: (async () => { asked++; return new Response(new Uint8Array(pin.size)); }) as typeof fetch })).rejects.toThrow(/not the expected ones/); expect(asked).toBe(2); expect(kept).toEqual([]);
    await expect(loadEngineFiles([name], { fetch: (async () => new Response(new Uint8Array(pin.size + 1))) as typeof fetch })).rejects.toThrow(/larger than expected/);
    await expect(loadEngineFiles([name], { fetch: (async () => new Response("", { status: 503 })) as typeof fetch })).rejects.toThrow(/HTTP 503/);
  });
  it("checks its own stored copy too, and gives up on a connection that stops", async () => {
    let asked = 0; const f = (async () => { asked++; return new Response("", { status: 404 }); }) as typeof fetch;
    await expect(loadEngineFiles([name], { fetch: f, cache: { get: async () => new Uint8Array(pin.size), set: async () => {} } })).rejects.toThrow(/404/); expect(asked).toBeGreaterThan(0);
    const hung = (async () => new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array(1)); } }))) as typeof fetch;
    await expect(loadEngineFiles([name], { fetch: hung, stallMs: 30 })).rejects.toThrow(/connection stopped/);
  });
  it("reads Wine from the archive the user downloaded, by the pinned ranges and hashes", async () => {
    await expect(loadEngineFiles(["wine/boxedwine.js"], { wineZip: new Blob([new Uint8Array(BOXEDWINE.size)]) })).rejects.toThrow(/boxedwine\.js/);
    await expect(loadEngineFiles(["wine/boxedwine.js"], {})).rejects.toThrow(/added by hand/);
  });
  it("hashes the same without the browser's crypto (plain http pages)", async () => { expect(await sha256Hex(strToU8("abc"))).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"); });
});

describe("launch: what the engine is given", () => {
  const way = (engine: LaunchWay["engine"], x: Partial<LaunchWay> = {}): LaunchWay => ({ engine, where: "browser", label: "", why: "", ...x }); const blob = (b: Uint8Array | string) => new Blob([b as Uint8Array<ArrayBuffer>]);
  it("starts a DOS program by its short name, in its folder, as one command", () => {
    expect(dos83("LongProgram.exe")).toBe("LONGPR~1.EXE"); expect(dos83("DOOM.EXE")).toBe("DOOM.EXE");
    const c = dosConfig({ program: "My Games/run.bat", args: "-a\nformat c:" }); expect(c).toContain("cd MYGAME~1\ncall RUN.BAT -a format c:\n"); expect(c.split("\n").some((l) => l.startsWith("format"))).toBe(false);
  });
  it("gives a PC its media, and refuses two CDs or none", async () => {
    const p = await prepareLaunch({ way: way("pc", { media: "disk" }), name: "c.img", file: blob("DISK"), discs: [{ media: "cdrom", name: "x.iso", file: blob("CD") }, { media: "disk", name: "d.img", file: blob("D2") }], settings: { memoryMb: 9999 } }, []);
    const o = p.options as { media: Record<string, ArrayBuffer>; memoryMb: number; boot: string }; expect(Object.keys(o.media).sort()).toEqual(["cdrom", "hda", "hdb"]); expect(o.memoryMb).toBe(1024); expect(o.boot).toBe("disk");
    await expect(prepareLaunch({ way: way("pc", { media: "cdrom" }), name: "a.iso", file: blob("A"), discs: [{ media: "cdrom", name: "b.iso", file: blob("B") }] }, [])).rejects.toThrow(/already has a CD/);
    await expect(prepareLaunch({ way: way("pc", { media: "disk" }), name: "" }, [])).rejects.toThrow(/needs a disk/);
  });
  it("runs a Windows program in its own folder, and an .msi through its installer", async () => {
    const p = await prepareLaunch({ way: way("wine"), name: "g.zip", file: blob(zipSync({ "Game/bin/play.exe": pe(0x14c, false) })), settings: { args: "-w\n-x" } }, []);
    expect(p.options).toMatchObject({ program: "play.exe", args: "-w -x", workingDir: "/home/username/.wine/dosdevices/c:/files/Game/bin" });
    const m = await prepareLaunch({ way: way("wine"), name: "../../set up.msi", file: blob("x") }, []); expect(m.options).toMatchObject({ program: "msiexec", args: '/i "set up.msi"' }); expect(Object.keys(unzipSync(m.files.find((f) => f.name === "wine/app.zip")!.bytes))).toEqual(["set up.msi"]);
  });
  it("asks for firmware before starting a machine that needs it, and takes only the names it knows", async () => {
    const s = RETRO_SYSTEMS.find((x) => x.bios?.required && x.engine === "ejs")!; const r = { way: way("retro", { system: s.id }), name: `g.${s.exts[0]}`, file: blob("x") };
    await expect(prepareLaunch(r, [])).rejects.toThrow(/needs its firmware/); await expect(prepareLaunch({ ...r, bios: { "other.bin": blob("x") } }, [])).rejects.toThrow(/needs its firmware/);
    expect((await prepareLaunch({ ...r, bios: { [s.bios!.files[0]!]: blob("x") } }, [])).options.bios).toBe(s.bios!.files[0]);
    await expect(prepareLaunch({ way: way("retro", { system: "nes" }), name: "" }, [])).rejects.toThrow(/Choose a game/); expect(systemById("2048")!.standalone).toBe(true);
  });
  it("finds the web game's own start page, not one of its parts", async () => {
    const p = await prepareLaunch({ way: way("web"), name: "g.zip", file: blob(zipSync({ "g/docs/index.html": strToU8("d"), "g/index.html": strToU8("m"), "__MACOSX/index.html": strToU8("x") })) }, []); expect(p.options.entry).toBe("g/index.html");
    await expect(prepareLaunch({ way: way("web"), name: "g.zip", file: blob(zipSync({ "a.txt": strToU8("d") })) }, [])).rejects.toThrow(/no index\.html/);
  });
});

describe("typing into a program", () => {
  it("maps characters to the keys of a US keyboard, a phone's curly quotes included, and leaves out what it has no key for", () => {
    expect(keyFor("a")).toEqual({ code: "KeyA", shift: false }); expect(keyFor("A")).toEqual({ code: "KeyA", shift: true }); expect(keyFor("7")).toEqual({ code: "Digit7", shift: false }); expect(keyFor("&")).toEqual({ code: "Digit7", shift: true });
    expect(keyFor("\u201c")).toEqual({ code: "Quote", shift: true }); expect(keyFor("\u2014")).toEqual({ code: "Minus", shift: false }); expect(keyFor("\b")).toEqual({ code: "Backspace", shift: false }); expect(keyFor("\\")).toEqual({ code: "Backslash", shift: false });
    for (const c of ["é", "漢", "🎮", "constructor"]) expect(keyFor(c)).toBeNull();
    const all = [..." !\"#$%&'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~"].map((c) => { const k = keyFor(c)!; return `${k.code}${k.shift}`; }); expect(new Set(all).size).toBe(95); // every printable character, no two alike
  });
});
