/**
 * Emulated computers and native programs for the desktop app.
 *  - Machines: the user's own QEMU, run without a window; its VNC screen sits on a private unix socket and reaches the page through the
 *    bridge's WebSocket (single-use ticket, like the terminals). A machine sees only the images it was given.
 *  - Native: installed apps, Windows programs through Wine/CrossOver/Whisky, and files through an installed emulator, in their own windows.
 * Nothing here goes through a shell, and everything reported as installed was found on this computer.
 */
import { spawn as nodeSpawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import fsp from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type { Readable } from "node:stream";
import { QEMU_ARCHES, QEMU_DISK_FORMATS, machineProblem, qemuArch, qemuArgs, qemuImgCreateArgs, type MachineSpec, type QemuAccel, type QemuArch, type QemuDiskFormat } from "@omniforge/core";
import { HttpError } from "../http.js";
import { exec, which as whichOnPath } from "./detect.js";
import { sanitizedEnv } from "./jobs.js";
import { Tickets } from "./terminal.js";
import type { WsConn } from "./ws.js";

export interface LaunchHubOptions {
  /** Uploaded files and new disks live here (default ~/.omniforge/launch). */
  dataDir?: string;
  /** Tests: programs by command name (null = not installed); anything not listed is looked up with `which`. */
  bins?: Record<string, string | null>; which?: (cmd: string) => string | null; spawn?: typeof nodeSpawn;
  /** Folders searched for .app bundles. */
  appDirs?: string[]; platform?: NodeJS.Platform; arch?: string; home?: string;
  maxMachines?: number; killAfterMs?: number; startTimeoutMs?: number; settleMs?: number;
}
export interface LaunchFile { id: string; name: string; size: number; createdAt: number; inUse: boolean }
export interface LaunchMachine {
  id: string; name: string; arch: string; startedAt: number; state: "starting" | "running" | "paused" | "exited";
  accel: QemuAccel; memoryMb: number; cpus: number; network: boolean; hasCdrom: boolean; exitCode?: number | null;
}
export interface LaunchApp { name: string; path: string; bundleId?: string }
export interface WineRunner { id: string; name: string; path: string; /** CrossOver only: its bottles; one of them must be used */ bottles?: string[] }
export interface EmulatorInfo { id: string; name: string; path: string; handles: string[] }

/* ------------------------------ programs we know ------------------------------ */

interface EmulatorDef {
  id: string; name: string; apps?: string[]; bins?: string[];
  /** File types it opens from a single uploaded file (empty: it works with folders or its own library, so it is only listed). */
  handles: string[];
  /** Options that must come before the file on its command line. */
  flags?: string[];
  /** On macOS too the file goes on the command line: the app does not take documents. */
  macArgs?: boolean;
}
const CD = ["iso", "chd", "cue"];
const EMULATORS: EmulatorDef[] = [
  { id: "dolphin", name: "Dolphin (GameCube, Wii)", apps: ["Dolphin"], bins: ["dolphin-emu"], handles: ["gcm", "iso", "wbfs", "rvz", "ciso", "wad", "gcz", "wia", "dol"], flags: ["-e"] },
  { id: "pcsx2", name: "PCSX2 (PlayStation 2)", apps: ["PCSX2"], bins: ["pcsx2-qt", "pcsx2"], handles: ["iso", "chd", "cso", "zso", "bin", "elf"] },
  { id: "rpcs3", name: "RPCS3 (PlayStation 3)", apps: ["RPCS3"], bins: ["rpcs3"], handles: ["elf", "self", "bin"], macArgs: true },
  { id: "ppsspp", name: "PPSSPP (PSP)", apps: ["PPSSPP", "PPSSPPSDL", "PPSSPPQt"], bins: ["PPSSPPSDL", "PPSSPPQt", "ppsspp"], handles: ["iso", "cso", "chd", "pbp", "elf", "prx"] },
  { id: "duckstation", name: "DuckStation (PlayStation)", apps: ["DuckStation"], bins: ["duckstation-qt", "duckstation"], handles: ["chd", "iso", "bin", "img", "pbp", "ecm", "psexe"] },
  { id: "retroarch", name: "RetroArch", apps: ["RetroArch"], bins: ["retroarch"], handles: ["nes", "sfc", "smc", "gb", "gbc", "gba", "n64", "z64", "v64", "md", "gen", "smd", "sms", "gg", "pce", "a26", "zip", ...CD] },
  { id: "openemu", name: "OpenEmu", apps: ["OpenEmu"], handles: ["nes", "fds", "sfc", "smc", "gb", "gbc", "gba", "n64", "z64", "v64", "nds", "md", "gen", "smd", "sms", "gg", "sg", "32x", "pce", "a26", "a52", "a78", "lnx", "ngp", "ngc", "ws", "wsc", "vb", "col", "int", "vec"] },
  { id: "mgba", name: "mGBA (Game Boy Advance)", apps: ["mGBA"], bins: ["mgba-qt", "mgba"], handles: ["gba", "gb", "gbc", "zip"] },
  { id: "melonds", name: "melonDS (Nintendo DS)", apps: ["melonDS"], bins: ["melonDS"], handles: ["nds", "dsi", "srl"] },
  { id: "azahar", name: "Azahar (Nintendo 3DS)", apps: ["Azahar"], bins: ["azahar"], handles: ["3ds", "3dsx", "cci", "cxi", "app"] },
  { id: "citra", name: "Citra (Nintendo 3DS)", apps: ["Citra", "citra-qt"], bins: ["citra-qt"], handles: ["3ds", "3dsx", "cci", "cxi"] },
  { id: "lime3ds", name: "Lime3DS (Nintendo 3DS)", apps: ["Lime3DS", "lime3ds-gui"], bins: ["lime3ds", "lime3ds-gui"], handles: ["3ds", "3dsx", "cci", "cxi"] },
  { id: "ryujinx", name: "Ryujinx / Ryubing (Nintendo Switch)", apps: ["Ryujinx", "Ryubing"], bins: ["ryujinx", "Ryujinx"], handles: ["nsp", "xci", "nca", "nro", "nso"] },
  { id: "cemu", name: "Cemu (Wii U)", apps: ["Cemu"], bins: ["cemu", "Cemu"], handles: ["wud", "wux", "wua", "rpx"], flags: ["-g"], macArgs: true },
  { id: "xemu", name: "xemu (Xbox)", apps: ["xemu"], bins: ["xemu"], handles: ["iso", "xiso"], flags: ["-dvd_path"], macArgs: true },
  { id: "flycast", name: "Flycast (Dreamcast)", apps: ["Flycast"], bins: ["flycast"], handles: ["chd", "cdi", "gdi", "elf"] },
  { id: "scummvm", name: "ScummVM", apps: ["ScummVM"], bins: ["scummvm"], handles: [] },
  { id: "dosbox", name: "DOSBox", apps: ["DOSBox"], bins: ["dosbox"], handles: ["exe", "com", "bat"], macArgs: true },
  { id: "dosbox-x", name: "DOSBox-X", apps: ["DOSBox-X"], bins: ["dosbox-x"], handles: ["exe", "com", "bat"], macArgs: true },
  { id: "dosbox-staging", name: "DOSBox Staging", apps: ["DOSBox Staging"], bins: ["dosbox-staging"], handles: ["exe", "com", "bat"], macArgs: true },
  { id: "basiliskii", name: "Basilisk II (68k Mac)", apps: ["BasiliskII", "Basilisk II"], bins: ["BasiliskII"], handles: [] },
  { id: "sheepshaver", name: "SheepShaver (PowerPC Mac)", apps: ["SheepShaver"], bins: ["SheepShaver"], handles: [] },
  { id: "minivmac", name: "Mini vMac (Mac Plus)", apps: ["Mini vMac", "minivmac"], bins: ["minivmac"], handles: ["dsk", "img"] },
  { id: "vice", name: "VICE (Commodore 64)", apps: ["VICE", "x64sc"], bins: ["x64sc", "x64"], handles: ["d64", "d71", "d81", "g64", "t64", "tap", "prg", "crt", "p00"] },
  { id: "fs-uae", name: "FS-UAE (Amiga)", apps: ["FS-UAE"], bins: ["fs-uae"], handles: ["adf", "adz", "dms", "ipf", "fs-uae"] },
  { id: "snes9x", name: "Snes9x (Super Nintendo)", apps: ["Snes9x"], bins: ["snes9x-gtk", "snes9x"], handles: ["sfc", "smc", "fig", "swc", "zip"] },
  { id: "ares", name: "ares (many consoles)", apps: ["ares"], bins: ["ares"], handles: ["nes", "sfc", "smc", "gb", "gbc", "gba", "n64", "z64", "v64", "md", "gen", "sms", "gg", "pce", "ws", "wsc", "ngp", "ngc", "zip"] },
  { id: "utm", name: "UTM", apps: ["UTM"], handles: [] },
  { id: "virtualbuddy", name: "VirtualBuddy", apps: ["VirtualBuddy"], handles: [] },
  { id: "parallels", name: "Parallels Desktop", apps: ["Parallels Desktop"], handles: ["iso"] },
  { id: "vmware", name: "VMware Fusion", apps: ["VMware Fusion"], bins: ["vmware"], handles: ["ova", "ovf"] },
  { id: "virtualbox", name: "VirtualBox", apps: ["VirtualBox"], bins: ["virtualbox", "VirtualBox"], handles: ["ova", "ovf"] },
  { id: "love", name: "LÖVE", apps: ["love"], bins: ["love"], handles: ["love"] },
  { id: "godot", name: "Godot", apps: ["Godot"], bins: ["godot", "godot4"], handles: ["pck"], flags: ["--main-pack"], macArgs: true },
];

/** Types macOS runs, installs or acts on when opened: never handed to `open`. */
const NOT_OPENED = new Set("app command sh bash zsh csh ksh fish tool pkg mpkg terminal workflow action scpt scptd applescript jar jnlp exe msi bat cmd com ps1 vbs py pyw pyc rb pl php js mjs jse lua tcl desktop appimage run bin elf so dylib o kext bundle plugin framework prefpane saver qlgenerator mobileconfig provisionprofile configprofile webloc inetloc fileloc url savedsearch shortcut definition osax xpc service appex component vst vst3 wdgt dext systemextension".split(" "));

/* ------------------------------ helpers ------------------------------ */

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const bad = (message: string, status = 400) => new HttpError(status, message);
const ext = (name: string) => path.extname(name).slice(1).toLowerCase();
const hexId = () => crypto.randomBytes(8).toString("hex");
const tail = (s: string) => s.trim().slice(-1000);
const UPLOADING = ".uploading";

/** The last part of an uploaded name, safe as a file name: no separators, control characters or leading dots; at most 200 bytes with its extension kept. */
export function safeFileName(raw: string): string {
  const n = raw.normalize("NFC").split(/[/\\]/).pop()!.replace(/[\u0000-\u001f\u007f:]/g, "").replace(/^[.\s]+/, "").trim() || "file";
  const e = path.extname(n).slice(0, 20); let stem = n.slice(0, n.length - path.extname(n).length);
  while (Buffer.byteLength(stem + e) > 200) stem = [...stem].slice(0, -1).join("");
  return stem + e;
}

/** Programs the user opens get their desktop session, but not the bridge's tokens or API keys. */
function guiEnv(): NodeJS.ProcessEnv {
  const env = sanitizedEnv(); delete env.CI; delete env.NO_COLOR; delete env.SSH_AUTH_SOCK;
  for (const k of ["DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "XDG_RUNTIME_DIR", "XDG_DATA_DIRS", "XDG_SESSION_TYPE", "DBUS_SESSION_BUS_ADDRESS", "PULSE_SERVER", "WINEPREFIX"]) if (process.env[k]) env[k] = process.env[k];
  return env;
}

const OUTSIDE = "This disk image refers to another file on this computer (a backing file or external data), so it was refused: the machine could read files it was not given. Convert it to a standalone image first (qemu-img convert -O qcow2).";

/** Refuse images that point at other files BEFORE any tool opens them: qemu-img itself would follow an external data file. */
export function imageHeaderProblem(head: Buffer): string | null {
  const magic = head.subarray(0, 4).toString("latin1");
  if (magic === "QFI\xfb") {
    if (head.length < 104) return "The disk image is damaged (its header is cut off).";
    if (head.readBigUInt64BE(8) !== 0n) return OUTSIDE; // backing_file_offset, the same place in qcow versions 1 to 3
    if (head.readUInt32BE(4) >= 3 && head.readBigUInt64BE(72) & 4n) return OUTSIDE; // incompatible feature bit 2: external data file
  }
  // VMDK: a text descriptor (or a sparse file with no capacity of its own) lists other files as extents
  if (magic === "COWD" || (magic === "KDMV" && (head.length < 20 || head.readBigUInt64LE(12) === 0n)) || /^(?:[ \t]*(?:#[^\n]*)?\r?\n)*[ \t]*version[ \t]*=/.test(head.toString("latin1"))) return OUTSIDE;
  return null;
}

/** What `qemu-img info --output=json` says: the format, or why the image is refused. */
export function imageInfoProblem(j: any, file: string): string | null {
  const data = j?.["format-specific"]?.data ?? {};
  if (j?.["backing-filename"] || j?.["full-backing-filename"] || data["data-file"]) return OUTSIDE;
  if (Array.isArray(data.extents) && data.extents.some((e: any) => e?.filename !== undefined && e.filename !== file)) return OUTSIDE;
  return null;
}

/* ------------------------------ QMP ------------------------------ */

/** QEMU's control socket: one JSON object per line; replies carry the command's id, everything else is an event. */
class Qmp {
  private waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>(); private next = 1; private buf = "";
  private constructor(private sock: net.Socket, onEvent: (name: string) => void) {
    sock.setEncoding("utf8");
    sock.on("data", (d) => {
      this.buf += d; let i;
      while ((i = this.buf.indexOf("\n")) >= 0) {
        const line = this.buf.slice(0, i); this.buf = this.buf.slice(i + 1); let m: any; try { m = JSON.parse(line); } catch { continue; }
        if (m.event) { onEvent(String(m.event)); continue; }
        const w = this.waiting.get(m.id); if (!w) continue; this.waiting.delete(m.id);
        if (m.error) w.reject(bad(`QEMU: ${String(m.error.desc ?? "the command failed").slice(0, 300)}`, 409)); else w.resolve(m.return);
      }
    });
    sock.on("error", () => sock.destroy());
    sock.on("close", () => { for (const w of this.waiting.values()) w.reject(bad("The machine has stopped.", 409)); this.waiting.clear(); });
  }
  static async open(file: string, onEvent: (name: string) => void): Promise<Qmp> { const s = net.connect(file); await once(s, "connect"); const q = new Qmp(s, onEvent); await q.run("qmp_capabilities"); return q; }
  run(execute: string, args?: object): Promise<unknown> {
    if (this.sock.destroyed) return Promise.reject(bad("The machine has stopped.", 409));
    const id = this.next++;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.waiting.delete(id); reject(bad("The machine did not answer within 5 s.", 504)); }, 5000);
      this.waiting.set(id, { resolve: (v) => { clearTimeout(t); resolve(v); }, reject: (e) => { clearTimeout(t); reject(e); } });
      this.sock.write(JSON.stringify({ execute, id, ...(args ? { arguments: args } : {}) }) + "\n");
    });
  }
}

/* ------------------------------ the hub ------------------------------ */

interface Run { child: ChildProcess; dir: string; vnc: string; alive: boolean; exited: Promise<void>; out: string }
interface Machine { info: LaunchMachine; fileIds: string[]; writes: string[]; log: string; run?: Run; qmp?: Qmp; stopping: boolean }

export class LaunchHub {
  private machinesById = new Map<string, Machine>(); private tickets = new Tickets(30_000, "screen"); private uploading = new Set<string>(); private closed = false;
  readonly platform: NodeJS.Platform; private arch: string; private home: string; private dataDir: string; private appDirs: string[]; private spawn: typeof nodeSpawn;
  constructor(private o: LaunchHubOptions = {}) {
    this.platform = o.platform ?? process.platform; this.arch = o.arch ?? process.arch; this.home = o.home ?? os.homedir(); this.spawn = o.spawn ?? nodeSpawn;
    this.dataDir = o.dataDir ?? path.join(process.env.OMNIFORGE_HOME ?? path.join(this.home, ".omniforge"), "launch");
    this.appDirs = o.appDirs ?? (this.platform === "darwin" ? ["/Applications", "/Applications/Utilities", path.join(this.home, "Applications"), "/System/Applications"] : []);
  }
  private bin(cmd: string): string | null { return this.o.bins && cmd in this.o.bins ? this.o.bins[cmd] ?? null : (this.o.which ?? whichOnPath)(cmd); }
  private firstBin(cmds: string[] = []): string | null { for (const c of cmds) { const p = this.bin(c); if (p) return p; } return null; }

  /* ---- what is installed ---- */

  private bundles(): LaunchApp[] {
    const out: LaunchApp[] = [];
    for (const dir of this.appDirs) { let names: string[] = []; try { names = fs.readdirSync(dir); } catch { continue; } for (const n of names.sort()) if (n.endsWith(".app") && out.length < 1000 && fs.existsSync(path.join(dir, n))) out.push({ name: n.slice(0, -4), path: path.join(dir, n) }); }
    return out;
  }
  async apps(): Promise<LaunchApp[]> {
    const apps = this.bundles(); const plutil = this.platform === "darwin" ? this.bin("plutil") : null; if (!plutil) return apps;
    let i = 0;
    await Promise.all(Array.from({ length: 12 }, async () => { for (let a; (a = apps[i++]); ) { const r = await exec(plutil, ["-extract", "CFBundleIdentifier", "xml1", "-o", "-", path.join(a.path, "Contents/Info.plist")]); const id = /<string>([\w.-]{1,200})<\/string>/.exec(r.stdout)?.[1]; if (r.code === 0 && id) a.bundleId = id; } }));
    return apps;
  }

  private wine(apps: LaunchApp[]): WineRunner[] {
    const out: WineRunner[] = []; const inApp = (name: string, file: string) => { const a = apps.find((x) => x.name === name); const p = a && path.join(a.path, file); return p && fs.existsSync(p) ? p : null; };
    const cx = inApp("CrossOver", "Contents/SharedSupport/CrossOver/bin/wine");
    if (cx) { const dir = path.join(this.home, "Library/Application Support/CrossOver/Bottles"); let bottles: string[] = []; try { bottles = fs.readdirSync(dir).filter((b) => fs.existsSync(path.join(dir, b, "cxbottle.conf"))); } catch { /* no bottles yet */ } out.push({ id: "crossover", name: "CrossOver", path: cx, bottles }); }
    const whisky = inApp("Whisky", "Contents/Resources/WhiskyCmd"); if (whisky) out.push({ id: "whisky", name: "Whisky", path: whisky });
    for (const v of ["Stable", "Staging", "Devel"]) { const p = inApp(`Wine ${v}`, "Contents/Resources/wine/bin/wine"); if (p) out.push({ id: `wine-${v.toLowerCase()}`, name: `Wine ${v}`, path: p }); }
    const p = this.firstBin(["wine", "wine64"]); if (p) out.push({ id: "wine", name: "Wine", path: p });
    return out;
  }

  private async java(): Promise<string | null> {
    if (this.platform !== "darwin") return this.bin("java");
    // macOS always has /usr/bin/java, a stub that only asks to install Java: java_home knows whether there is a real one
    const jh = this.bin("java_home") ?? "/usr/libexec/java_home"; if (!fs.existsSync(jh)) return null;
    const r = await exec(jh, []); const p = path.join(r.stdout.trim(), "bin/java"); return r.code === 0 && r.stdout.trim().startsWith("/") && fs.existsSync(p) ? p : null;
  }
  private async emulators(apps: LaunchApp[]): Promise<EmulatorInfo[]> {
    const out: EmulatorInfo[] = [];
    for (const e of EMULATORS) {
      // some apps carry their version in the name ("PCSX2-v2.2.0.app", "Godot 4.app")
      const app = apps.find((a) => (e.apps ?? []).some((n) => { const x = a.name.toLowerCase(), y = n.toLowerCase(); return x === y || (x.startsWith(y) && /^[ _-]?v?\d/.test(x.slice(y.length))); }));
      const p = app?.path ?? this.firstBin(e.bins); if (p) out.push({ id: e.id, name: e.name, path: p, handles: e.handles });
    }
    const sdk = path.join(this.home, this.platform === "darwin" ? "Library/Android/sdk" : "Android/Sdk", "emulator/emulator"); if (fs.existsSync(sdk)) out.push({ id: "android", name: "Android Studio emulator", path: sdk, handles: [] });
    const java = await this.java(); if (java) out.push({ id: "java", name: "Java", path: java, handles: ["jar"] });
    return out;
  }

  /** Hardware virtualisation this computer really offers, then QEMU's software emulation. */
  private async accel(): Promise<QemuAccel[]> {
    if (this.platform === "darwin") { const s = this.bin("sysctl"); return s && (await exec(s, ["-n", "kern.hv_support"])).stdout.trim() === "1" ? ["hvf", "tcg"] : ["tcg"]; }
    try { fs.accessSync("/dev/kvm", fs.constants.R_OK | fs.constants.W_OK); return ["kvm", "tcg"]; } catch { return ["tcg"]; }
  }
  private get installHint() { return this.platform === "darwin" ? "Install QEMU with Homebrew: brew install qemu" : "Install QEMU with your package manager, for example: sudo apt install qemu-system qemu-utils"; }

  async host() {
    const apps = this.bundles();
    const [accel, installed, emulators] = await Promise.all([this.accel(), Promise.all(QEMU_ARCHES.map(async (a) => { const bin = this.bin(a.bin); if (!bin) return null; const r = await exec(bin, ["--version"]); return r.code === 0 ? { arch: a.id, bin, version: /version (\d[\w.]*)/.exec(r.stdout)?.[1] ?? "" } : null; })), this.emulators(apps)]);
    const list = installed.filter((x) => x !== null);
    return { platform: this.platform, arch: this.arch, accel, qemu: { installed: list, img: this.bin("qemu-img"), hint: list.length ? "" : this.installHint }, wine: this.wine(apps), emulators, openSupported: !!this.opener(), sound: !!this.audio() };
  }

  /* ---- files ---- */

  private get filesDir() { return path.join(this.dataDir, "files"); }
  private usedBy(fileId: string) { return [...this.machinesById.values()].filter((m) => m.info.state !== "exited" && m.fileIds.includes(fileId)); }
  files(): LaunchFile[] {
    let ids: string[] = []; try { ids = fs.readdirSync(this.filesDir).filter((d) => /^[a-f0-9]{16}$/.test(d)); } catch { return []; }
    return ids.flatMap((id) => {
      try { const f = this.file(id); return [{ id, name: f.name, size: f.size, createdAt: f.createdAt, inUse: this.usedBy(id).length > 0 }]; } catch { /* unfinished */ }
      // what an engine that was killed during an upload left behind; a day old, so never one that is still running elsewhere
      const dir = path.join(this.filesDir, id); try { if (!this.uploading.has(id) && Date.now() - fs.statSync(path.join(dir, UPLOADING)).mtimeMs > 86_400_000) fs.rmSync(dir, { recursive: true, force: true }); } catch { /* gone */ }
      return [];
    }).sort((a, b) => b.createdAt - a.createdAt);
  }
  private file(id: string): { name: string; path: string; size: number; createdAt: number } {
    if (/^[a-f0-9]{16}$/.test(id)) { const dir = path.join(this.filesDir, id); try { const name = fs.readdirSync(dir).find((n) => !n.startsWith(".")); if (name) { const p = path.join(dir, name); const st = fs.lstatSync(p); if (st.isFile()) return { name, path: p, size: st.size, createdAt: st.birthtimeMs || st.mtimeMs }; } } catch { /* below */ } }
    throw bad("No such file (it may have been removed). Add it again.", 404);
  }
  private newFolder(): { id: string; dir: string } { const id = hexId(); const dir = path.join(this.filesDir, id); fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); return { id, dir }; }

  /** Stream an upload straight to disk. A stopped, short or long upload leaves nothing behind. */
  async upload(body: Readable, rawName: string, size?: number): Promise<{ id: string; name: string; size: number }> {
    const name = safeFileName(rawName); const { id, dir } = this.newFolder(); this.uploading.add(id); const tmp = path.join(dir, UPLOADING); let got = 0;
    try {
      if (size !== undefined) { const st = await fsp.statfs(dir); const free = st.bavail * st.bsize; if (size > free) throw bad(`Not enough disk space: the file has ${(size / 1e9).toFixed(1)} GB and ${(free / 1e9).toFixed(1)} GB is free.`, 507); }
      const out = fs.createWriteStream(tmp, { flags: "wx", mode: 0o600 }); let ended = false;
      try {
        await new Promise<void>((resolve, reject) => {
          const gone = () => { if (!ended) reject(bad("The upload stopped before it was complete.")); };
          out.on("error", (e: NodeJS.ErrnoException) => reject(e.code === "ENOSPC" ? bad("The disk is full.", 507) : e)); out.on("finish", resolve); out.on("drain", () => body.resume());
          body.on("data", (c: Buffer) => { got += c.length; if (size !== undefined && got > size) return reject(bad(`The upload is longer than the ${size} bytes announced.`)); if (!out.destroyed && !out.write(c)) body.pause(); });
          body.on("end", () => { ended = true; out.end(); }); body.on("error", gone); body.on("close", gone);
          if (body.destroyed) gone();
        });
      } catch (e) { body.removeAllListeners("data"); out.destroy(); if (!out.closed) await once(out, "close").catch(() => {}); throw e; }
      if (size !== undefined && got !== size) throw bad(`The upload has ${got} bytes instead of the ${size} announced.`);
      await fsp.rename(tmp, path.join(dir, name));
      return { id, name, size: got };
    } catch (e) { await fsp.rm(dir, { recursive: true, force: true }); throw e; } finally { this.uploading.delete(id); }
  }
  removeFile(id: string) { this.file(id); const m = this.usedBy(id)[0]; if (m) throw bad(`“${m.info.name}” is using this file. Stop the machine first.`, 409); fs.rmSync(path.join(this.filesDir, id), { recursive: true, force: true }); }

  async createDisk(rawName: string, gb: number): Promise<{ id: string; name: string; size: number }> {
    if (!Number.isInteger(gb) || gb < 1 || gb > 2048) throw bad("Disk size must be a whole number of GB from 1 to 2048.");
    const img = this.bin("qemu-img"); if (!img) throw bad(`qemu-img was not found. ${this.installHint}`);
    const name = `${safeFileName(rawName || "disk").replace(/\.qcow2$/i, "")}.qcow2`; const { id, dir } = this.newFolder(); const p = path.join(dir, name);
    const r = await exec(img, qemuImgCreateArgs(p, gb), { timeoutMs: 30_000 });
    if (r.code !== 0) { fs.rmSync(dir, { recursive: true, force: true }); throw bad(`qemu-img: ${tail(r.stderr) || "could not create the disk"}`, 502); }
    fs.chmodSync(p, 0o600); return { id, name, size: fs.statSync(p).size };
  }

  /** The image's real format, or an error when it depends on any other file. */
  private async imageFormat(file: { name: string; path: string }): Promise<QemuDiskFormat> {
    const head = Buffer.alloc(65_536); const fh = await fsp.open(file.path); let n = 0; try { n = (await fh.read(head, 0, head.length, 0)).bytesRead; } finally { await fh.close(); }
    const p = imageHeaderProblem(head.subarray(0, n)); if (p) throw bad(`${file.name}: ${p}`);
    const img = this.bin("qemu-img"); if (!img) throw bad(`qemu-img was not found: it is needed to check disk images. ${this.installHint}`);
    const r = await exec(img, ["info", "-U", "--output=json", file.path], { timeoutMs: 20_000 }); let j: any; try { j = JSON.parse(r.stdout); } catch { /* below */ }
    if (r.code !== 0 || !j?.format) throw bad(`${file.name} could not be read as a disk image: ${tail(r.stderr) || "qemu-img gave no answer"}`);
    const q = imageInfoProblem(j, file.path); if (q) throw bad(`${file.name}: ${q}`);
    if (!QEMU_DISK_FORMATS.includes(j.format)) throw bad(`${file.name} is a “${String(j.format).slice(0, 20)}” image, which is not supported here. Convert it with qemu-img convert -O qcow2.`);
    return j.format;
  }

  /* ---- machines ---- */

  private get(id: string): Machine { const m = this.machinesById.get(id); if (!m) throw bad("No such machine (it may have been stopped).", 404); return m; }
  machines(): LaunchMachine[] { return [...this.machinesById.values()].map((m) => ({ ...m.info })); }
  log(id: string): string { return this.get(id).log; }

  private firmware(a: QemuArch, bin: string): string | null {
    const dirs = [bin, (() => { try { return fs.realpathSync(bin); } catch { return bin; } })()].map((b) => path.join(path.dirname(b), "../share/qemu")).concat("/usr/share/qemu", "/opt/homebrew/share/qemu", "/usr/local/share/qemu");
    for (const f of a.firmware?.files ?? []) for (const p of f.startsWith("/") ? [f] : dirs.map((d) => path.join(d, f))) if (fs.existsSync(p)) return p;
    return null;
  }
  /** QEMU's sound driver on this computer, or null when there is no sound server to play through. */
  private audio(): string | null {
    if (this.platform === "darwin") return "coreaudio";
    return process.env.PULSE_SERVER || (process.env.XDG_RUNTIME_DIR && fs.existsSync(path.join(process.env.XDG_RUNTIME_DIR, "pulse/native"))) ? "pa" : null;
  }

  /** `b` is the request body: a MachineSpec with file ids instead of paths, plus `name`. */
  async start(b: any): Promise<LaunchMachine> {
    const a = qemuArch(String(b?.arch ?? "")); if (!a) throw bad("Unknown processor type.");
    if (this.closed) throw bad("The engine is closing.", 503);
    const max = this.o.maxMachines ?? 4; if ([...this.machinesById.values()].filter((m) => m.info.state !== "exited").length >= max) throw bad(`Too many machines are running (limit ${max}). Stop one first.`, 429);
    const bin = this.bin(a.bin); if (!bin) throw bad(`${a.bin} was not found. ${this.installHint}`);
    const text = (v: unknown) => (v === undefined || v === null || v === "" ? undefined : String(v));
    const pick = (v: unknown) => { const id = text(v); return id === undefined ? undefined : { id, ...this.file(id) }; };
    const cdrom = pick(b.cdromId), floppy = pick(b.floppyId), kernel = pick(b.kernelId), initrd = pick(b.initrdId), bios = pick(b.biosId);
    const disks = (Array.isArray(b.diskIds) ? b.diskIds.slice(0, 20) : []).map((d: unknown) => pick(d)).filter((d: unknown) => d !== undefined) as { id: string; name: string; path: string }[];
    const num = (v: unknown, or: number) => (v === undefined || v === null || v === "" ? or : Number(v));
    const spec: MachineSpec = {
      arch: a.id, machine: text(b.machine), cpu: text(b.cpu), memoryMb: num(b.memoryMb, a.memoryMb), cpus: num(b.cpus, 1), cdrom: cdrom?.path, disks: disks.map((d) => ({ path: d.path, format: "raw" as const })), floppy: floppy?.path,
      kernel: kernel?.path, initrd: initrd?.path, append: text(b.append), bios: bios?.path, network: b.network === true, sound: b.sound === true, boot: text(b.boot) as MachineSpec["boot"], accel: text(b.accel) as QemuAccel | undefined, usbTablet: typeof b.usbTablet === "boolean" ? b.usbTablet : undefined, readOnly: b.readOnly === true,
    };
    const problem = machineProblem(spec); if (problem) throw bad(problem);
    if (spec.memoryMb * 1_048_576 > os.totalmem()) throw bad(`This computer has ${Math.floor(os.totalmem() / 1_048_576)} MB of memory; choose less for the machine.`);
    const audio = spec.sound ? this.audio() : null; if (spec.sound && !audio) throw bad("No sound server is running on this computer. Start the machine without sound.");
    if (a.firmware && !spec.kernel && !spec.bios) { const f = this.firmware(a, bin); if (!f) throw bad(`The UEFI firmware for ${a.label} was not found next to QEMU. Add a firmware file as BIOS, or start from a kernel file.`); spec[a.firmware.option] = f; }
    const writes = [...disks, ...(floppy ? [floppy] : [])].map((f) => f.id);
    if (new Set(writes).size < writes.length) throw bad("The same disk is attached twice.");
    for (const f of writes) { const m = [...this.machinesById.values()].find((x) => x.info.state !== "exited" && x.writes.includes(f)); if (m) throw bad(`“${m.info.name}” is already using this disk. Two machines writing to one disk would damage it.`, 409); }

    // from here the machine holds its files and its place among the four
    const name = (text(b.name) ?? a.label).replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 80) || a.label;
    const m: Machine = { info: { id: hexId(), name, arch: a.id, startedAt: Date.now(), state: "starting", accel: "tcg", memoryMb: spec.memoryMb, cpus: spec.cpus, network: spec.network, hasCdrom: !!cdrom }, fileIds: [cdrom, floppy, kernel, initrd, bios, ...disks].flatMap((f) => (f ? [f.id] : [])), writes, log: "", stopping: false };
    this.machinesById.set(m.info.id, m);
    try {
      for (let i = 0; i < disks.length; i++) spec.disks[i]!.format = await this.imageFormat(disks[i]!);
      for (const f of [cdrom, floppy]) if (f && (await this.imageFormat(f)) !== "raw") throw bad(`${f.name} is a hard disk image. Attach it as a disk.`);
      const native = { x64: "x86_64", arm64: "aarch64" }[this.arch] === a.id;
      const hw = native && spec.accel !== "tcg" ? (await this.accel()).filter((x) => x !== "tcg") : [];
      let error: string | null = null;
      for (const accel of [...hw, "tcg" as const]) {
        if (m.stopping) break;
        m.info.accel = accel; error = await this.boot(m, bin, { ...spec, accel }, audio ?? undefined);
        if (!error) break; if (accel !== "tcg") m.log += `${accel} did not start; using software emulation.\n`;
      }
      if (m.stopping) throw bad("The machine was stopped while it was starting.", 409);
      if (error) throw bad(`QEMU could not start this machine: ${error}`, 502);
      m.info.state = m.run?.alive ? "running" : "exited";
      this.forgetOld(); return { ...m.info };
    } catch (e) { await this.kill(m); this.machinesById.delete(m.info.id); throw e; }
  }

  /** One attempt: null once the screen socket answers, else QEMU's own words. */
  private async boot(m: Machine, bin: string, spec: MachineSpec, audio?: string): Promise<string | null> {
    // unix socket paths are limited to about 104 bytes on macOS, whose own temp folder is already long
    const base = [os.tmpdir(), "/tmp"].find((d) => Buffer.byteLength(d) < 75) ?? "/tmp";
    const dir = await fsp.mkdtemp(path.join(base, "omni-vm-")); await fsp.chmod(dir, 0o700); // the sockets have no password: the folder keeps other users out
    const vnc = path.join(dir, "vnc"), qmp = path.join(dir, "qmp");
    let args: string[]; try { args = qemuArgs(spec, { vnc, qmp, audio }); } catch (e) { await fsp.rm(dir, { recursive: true, force: true }); throw bad((e as Error).message); }
    if (m.stopping) { await fsp.rm(dir, { recursive: true, force: true }); return "stopped"; }
    delete m.info.exitCode; m.log += `$ ${[bin, ...args].join(" ")}\n`;
    const child = this.spawn(bin, args, { cwd: dir, env: guiEnv(), stdio: ["ignore", "pipe", "pipe"] });
    const run: Run = { child, dir, vnc, alive: true, out: "", exited: Promise.resolve() }; m.run = run;
    const add = (d: Buffer | string) => { run.out = (run.out + d).slice(-8000); m.log = (m.log + d).slice(-64_000); };
    child.stdout?.on("data", add); child.stderr?.on("data", add);
    run.exited = new Promise<void>((resolve) => {
      let over = false;
      const end = (code: number | null) => {
        if (over) return; over = true; run.alive = false; m.info.exitCode = code; if (m.info.state !== "starting") m.info.state = "exited";
        void fsp.rm(dir, { recursive: true, force: true }).catch(() => {}).then(() => { this.forgetOld(); resolve(); });
      };
      child.on("error", (e) => { add(`${e.message}\n`); if (child.pid === undefined) end(null); });
      child.on("close", end); child.on("exit", (c) => setTimeout(() => end(c), 300)); // "close" has the last output; do not wait for it forever
    });
    const until = Date.now() + (this.o.startTimeoutMs ?? 20_000);
    while (run.alive) {
      if (await answers(vnc)) { m.qmp = await Qmp.open(qmp, (e) => { if (m.info.state !== "exited" && (e === "STOP" || e === "RESUME")) m.info.state = e === "STOP" ? "paused" : "running"; }).catch(() => undefined); if (run.alive) return null; continue; }
      if (Date.now() > until) { await this.kill(m); return `its screen did not open in time. ${tail(run.out)}`; }
      await sleep(40);
    }
    await run.exited; return tail(run.out) || `it ended at once (exit code ${m.info.exitCode ?? "unknown"}) without a message.`;
  }

  /** Machines that ended by themselves stay listed for their log; only the last few. */
  private forgetOld() { const old = [...this.machinesById.values()].filter((m) => m.info.state === "exited"); for (const m of old.slice(0, Math.max(0, old.length - 8))) this.machinesById.delete(m.info.id); }

  private async kill(m: Machine) {
    const r = m.run; if (!r?.alive) return void (await r?.exited);
    r.child.kill("SIGTERM"); const t = setTimeout(() => r.child.kill("SIGKILL"), this.o.killAfterMs ?? 5000); await r.exited; clearTimeout(t);
  }
  /** End a machine (or forget one that ended). The user's disks stay. */
  async stop(id: string) { const m = this.get(id); m.stopping = true; await this.kill(m); this.machinesById.delete(id); }
  async closeAll() { this.closed = true; await Promise.all([...this.machinesById.keys()].map((id) => this.stop(id).catch(() => {}))); }

  async action(id: string, action: string): Promise<{ ok: true; state: LaunchMachine["state"] }> {
    const m = this.get(id); const done = () => ({ ok: true as const, state: m.info.state });
    if (action === "stop") { await this.stop(id); m.info.state = "exited"; return done(); }
    const cmd = ({ reset: "system_reset", powerdown: "system_powerdown", pause: "stop", resume: "cont", eject: "eject" } as Record<string, string>)[action]; if (!cmd) throw bad("Unknown action.");
    if (!m.run?.alive || !m.qmp) throw bad("The machine is not running.", 409);
    if (action === "eject" && !m.info.hasCdrom) throw bad("This machine has no CD.");
    await m.qmp.run(cmd, action === "eject" ? { device: "cd0", force: true } : undefined);
    if (action === "pause") m.info.state = "paused"; if (action === "resume") m.info.state = "running";
    return done();
  }

  ticket(id: string, origin: string | null) { const m = this.get(id); if (!m.run?.alive) throw bad("The machine is not running.", 409); return this.tickets.issue(id, origin); }

  /** Redeem a ticket: returns what connects the WebSocket to the machine's screen. Protocol: binary frames are the raw VNC (RFB) stream both ways. */
  screen(ticket: string | null, origin: string | null): (ws: WsConn) => void {
    const m = this.get(this.tickets.redeem(ticket, origin)); if (!m.run?.alive) throw bad("The machine is not running.", 404);
    return (ws) => relayScreen(net.connect(m.run!.vnc), ws);
  }

  /* ---- native programs ---- */

  private opener() { return this.platform === "darwin" ? this.bin("open") : this.platform === "linux" ? this.bin("xdg-open") : null; }

  /** Start a program that lives on by itself. An early failure is reported with the program's own message; a short-lived helper (`open`) is waited for. */
  private async run(file: string, args: string[], o: { cwd?: string; wait?: boolean } = {}): Promise<number | undefined> {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "omni-run-")); const log = path.join(dir, "log"); const fd = fs.openSync(log, "w", 0o600);
    try {
      const child = this.spawn(file, args, { cwd: o.cwd, env: guiEnv(), stdio: ["ignore", fd, fd], detached: true }); // a file, not a pipe: the program may outlive the engine
      const ended = new Promise<{ code: number | null; error?: string }>((resolve) => { child.on("error", (e) => resolve({ code: 127, error: e.message })); child.on("exit", (code) => resolve({ code })); });
      const r = await Promise.race([ended, sleep(o.wait ? 15_000 : this.o.settleMs ?? 1500).then(() => null)]); child.unref();
      if (r && r.code !== 0) throw bad(`${path.basename(file)} could not start it: ${r.error ?? (tail(fs.readFileSync(log, "utf8")) || `exit code ${r.code ?? "unknown"}`)}`, 502);
      return r ? undefined : child.pid;
    } finally { fs.closeSync(fd); await fsp.rm(dir, { recursive: true, force: true }); }
  }

  async native(b: any): Promise<{ ok: true; pid?: number; note: string }> {
    const mac = this.platform === "darwin"; const own = (name: string) => `${name} opens in its own window next to OmniForge.`;
    if (b?.kind === "app") {
      const open = mac ? this.bin("open") : null; if (!open) throw bad("Opening apps is only available on macOS.");
      const app = this.bundles().find((a) => a.path === b.path); if (!app) throw bad("That app is not in the list of installed apps.", 404);
      await this.run(open, ["-a", app.path], { wait: true }); return { ok: true, note: own(app.name) };
    }
    if (!["wine", "emulator", "open"].includes(b?.kind)) throw bad("Unknown kind of program.");
    const f = this.file(String(b.fileId ?? "")); const e = ext(f.name); const cwd = path.dirname(f.path);
    if (b.kind === "open") {
      const opener = this.opener(); if (!opener) throw bad("This computer has no way to open files from here.");
      if (!e || NOT_OPENED.has(e) || isProgram(f.path)) throw bad(`${f.name} is a program, script or installer (or has no file type), so it is not opened directly. Run it in a machine, with Wine or in an emulator.`, 403);
      // macOS checks downloads by this mark; without it a disk image's contents would skip Gatekeeper
      if (mac) { const r = await exec(this.bin("xattr") ?? "/usr/bin/xattr", ["-w", "com.apple.quarantine", `0081;${Math.floor(Date.now() / 1000).toString(16)};OmniForge;${crypto.randomUUID().toUpperCase()}`, f.path]); if (r.code !== 0) throw bad("macOS could not mark the file as downloaded, so it was not opened.", 502); }
      await this.run(opener, [f.path], { wait: true }); return { ok: true, note: `${f.name} opens in the app this computer uses for it, in its own window next to OmniForge.` };
    }
    const apps = this.bundles();
    if (b.kind === "wine") {
      const r = this.wine(apps).find((x) => x.id === b.runner); if (!r) throw bad("That Windows runner is not installed.", 404);
      if (e !== "exe" && e !== "msi") throw bad(`${f.name} is not a Windows program (.exe) or installer (.msi).`);
      const args = b.args === undefined ? [] : b.args; if (!Array.isArray(args) || args.length > 32 || args.some((x) => typeof x !== "string" || x.length > 1000 || /[\u0000-\u001f]/.test(x))) throw bad("Program options must be at most 32 single-line texts.");
      if (r.id === "whisky") {
        // Whisky's command line needs a bottle name; its app asks for the bottle itself
        if (args.length) throw bad("Whisky does not take program options from here. Set them in Whisky.");
        const open = this.bin("open"); if (!open) throw bad("The macOS open command was not found.");
        await this.run(open, ["-a", path.resolve(r.path, "../../.."), f.path], { wait: true }); return { ok: true, note: `${own("Whisky")} It asks which bottle to use.` };
      }
      let pre: string[] = [];
      if (r.bottles) { const bottle = b.bottle === undefined ? r.bottles[0] : r.bottles.find((x) => x === b.bottle); if (!bottle) throw bad(r.bottles.length ? "CrossOver has no such bottle." : "CrossOver has no bottle yet. Open CrossOver and make one first."); pre = ["--bottle", bottle]; }
      const pid = await this.run(r.path, [...pre, ...(e === "msi" ? ["msiexec", "/i"] : []), f.path, ...args], { cwd }); return { ok: true, ...(pid ? { pid } : {}), note: `${own(f.name)} The first start of ${r.name} can take a minute.` };
    }
    const em = (await this.emulators(apps)).find((x) => x.id === b.runner); if (!em) throw bad("That emulator is not installed.", 404);
    if (!em.handles.includes(e)) throw bad(em.handles.length ? `${em.name} does not open .${e || "(no type)"} files. It opens: ${em.handles.join(", ")}.` : `${em.name} works with its own library, not with single files. Open it from the apps list.`);
    if (em.id === "java") { const pid = await this.run(em.path, ["-jar", f.path], { cwd }); return { ok: true, ...(pid ? { pid } : {}), note: `${own(f.name)} A program without a window runs in the background.` }; }
    const def = EMULATORS.find((x) => x.id === em.id)!; const argv = [...(def.flags ?? []), f.path];
    if (!em.path.endsWith(".app")) { const pid = await this.run(em.path, argv, { cwd }); return { ok: true, ...(pid ? { pid } : {}), note: own(em.name) }; }
    const open = this.bin("open"); if (!open) throw bad("The macOS open command was not found.");
    await this.run(open, def.macArgs ? ["-n", "-a", em.path, "--args", ...argv] : ["-a", em.path, f.path], { wait: true });
    return { ok: true, note: `${own(em.name)} If it opens without the file, choose the file in its own menu.` };
  }
}

/** Mach-O, ELF, Windows and #! files, whatever they are called. */
function isProgram(file: string): boolean {
  const b = Buffer.alloc(4); const fd = fs.openSync(file, "r"); try { fs.readSync(fd, b, 0, 4, 0); } finally { fs.closeSync(fd); }
  return b.toString("latin1", 0, 2) === "#!" || b.toString("latin1", 0, 2) === "MZ" || ["7f454c46", "feedface", "feedfacf", "cefaedfe", "cffaedfe", "cafebabe", "cafebabf"].includes(b.toString("hex"));
}

/** Whether something accepts connections on this unix socket. */
const answers = (file: string) => new Promise<boolean>((resolve) => { const s = net.connect(file); s.on("connect", () => { s.destroy(); resolve(true); }); s.on("error", () => { s.destroy(); resolve(false); }); });

/** Raw bytes both ways between the page and the machine's screen. A slow page pauses QEMU's side, so memory stays bounded. */
export function relayScreen(sock: net.Socket, ws: WsConn, high = 2_000_000) {
  const FRAME = 256 * 1024; let timer: NodeJS.Timeout | undefined;
  sock.on("data", (d: Buffer) => {
    for (let i = 0; i < d.length; i += FRAME) ws.sendBinary(d.subarray(i, i + FRAME));
    if (ws.buffered > high && !timer) { sock.pause(); timer = setInterval(() => { if (ws.buffered > high / 4) return; clearInterval(timer); timer = undefined; sock.resume(); }, 10); }
  });
  const end = () => { clearInterval(timer); ws.close(1000, "The machine's screen closed"); };
  sock.on("error", () => sock.destroy()); sock.on("close", end);
  ws.onBinary((b) => { if (!sock.destroyed) sock.write(b); if (sock.writableLength > 8_000_000) sock.destroy(); }); // QEMU stopped reading: do not queue input without limit
  ws.onClose(() => { clearInterval(timer); sock.destroy(); });
}
