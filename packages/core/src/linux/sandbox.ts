/**
 * Free in-browser Linux sandbox helpers (pure, isomorphic). The VM itself is v86 (BSD-2-Clause, an x86-to-WebAssembly
 * emulator) booting a small Buildroot Linux image; it talks to the page over its serial port. These helpers build the
 * shell text that moves files into the VM and runs commands with a capturable exit code. Bulk files travel over VirtIO 9P.
 */

import { stripAnsi } from "../run/runtimes.js";

/** What the bundled image actually contains (shown in the UI; keep it honest if the image changes). */
export const LINUX_IMAGE = {
  name: "Buildroot Linux",
  kernel: "6.8 (i686)",
  tools: ["BusyBox sh", "vi", "awk", "sed", "grep", "tar", "wget", "lua", "md5sum", "sha256sum", "uudecode"],
  network: true,
  memoryMb: 128,
} as const;

/** RAM choices for the VM (MB). The root filesystem lives in RAM, so this also bounds how much you can store. */
export const LINUX_MEMORY_OPTIONS = [64, 128, 256, 512] as const;

/** Largest single upload for a VM with `memoryMb` of RAM: 40% of it (the file is in RAM twice while it is copied in). */
export function maxUploadBytes(memoryMb: number): number {
  return Math.floor(Math.min(512, Math.max(64, memoryMb)) * 0.4) * 1024 * 1024;
}

export type LinuxNetworkMode = "off" | "fetch" | "wisp";

/** v86 `net_device` settings for a network mode, or undefined when networking is off. */
export function netDeviceConfig(mode: LinuxNetworkMode, opts: { corsProxy?: string; wispUrl?: string } = {}):
  { type: "virtio"; relay_url: string; cors_proxy?: string } | undefined {
  if (mode === "off") return undefined;
  if (mode === "wisp") {
    const url = (opts.wispUrl ?? "").trim();
    if (!/^wisps?:\/\/[^\s/]+/.test(url)) throw new Error("Enter a Wisp relay URL (wisps://host/…) or pick another network mode");
    return { type: "virtio", relay_url: url };
  }
  const proxy = (opts.corsProxy ?? "").trim();
  if (proxy && !/^https?:\/\/\S+$/.test(proxy)) throw new Error("The CORS proxy must be an http(s) URL prefix, e.g. https://proxy.example/?url=");
  return { type: "virtio", relay_url: "fetch", ...(proxy ? { cors_proxy: proxy } : {}) };
}

/** Guest commands that finish network setup after login: the fetch backend only intercepts port 80, so wget goes through it as an HTTP proxy. */
export function guestNetSetup(mode: LinuxNetworkMode): string {
  return mode === "fetch" ? "export http_proxy=http://192.168.86.1:80/ HTTP_PROXY=http://192.168.86.1:80/" : "unset http_proxy HTTP_PROXY";
}

/** POSIX single-quote a value for sh. */
export const shQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** A safe relative path inside the VM's work dir: no absolute paths, no `..`, only printable characters. */
export function vmPath(path: string, root = "/root/work"): string {
  const parts = path.replace(/\\/g, "/").split("/").filter((p) => p && p !== "." && p !== "..");
  const clean = parts.map((p) => p.replace(/[^\w.@+-]/g, "_")).join("/");
  if (!clean) throw new Error(`Not a usable file path: ${JSON.stringify(path)}`);
  return `${root.replace(/\/+$/, "")}/${clean}`;
}

/**
 * Where each file of one upload goes. Cleaning can turn two names into one ("é.txt" and "è.txt" are both "_.txt"), so a clash
 * gets -2, -3 … instead of overwriting the other file; names that need no cleaning always keep theirs.
 */
export function vmPaths(paths: string[], root = "/root/work"): Map<string, string> {
  const out = new Map<string, string>(); const taken = new Set<string>();
  const exact = (p: string) => Number(vmPath(p, root).endsWith(`/${p}`));
  for (const p of [...paths].sort((a, b) => exact(b) - exact(a))) {
    const want = vmPath(p, root); const [, base = want, ext = ""] = /^(.*[^/])(\.[^./]+)$/.exec(want) ?? [];
    let dest = want; for (let n = 2; taken.has(dest); n++) dest = `${base}-${n}${ext}`;
    taken.add(dest); out.set(p, dest);
  }
  return out;
}

/** Text as the serial line carries it: UTF-8, one character per byte. */
export function toSerialBytes(text: string): string {
  let out = ""; for (const b of new TextEncoder().encode(text)) out += String.fromCharCode(b);
  return out;
}

/** Serial bytes back to text. A character split across two chunks is held until the rest of it arrives. */
export class SerialDecoder {
  private d = new TextDecoder("utf-8", { ignoreBOM: true });
  decode(bytes: string): string { return this.d.decode(Uint8Array.from(bytes, (c) => c.charCodeAt(0) & 255), { stream: true }); }
}

/** The serial transcript, capped to its newest `max` characters. A `mark()` stays valid after older text has been dropped. */
export class SerialTranscript {
  text = ""; private dropped = 0; private max: number;
  constructor(max = 400_000) { this.max = max; }
  push(s: string) { const all = this.text + s; const cut = Math.max(0, all.length - this.max); this.text = cut ? all.slice(cut) : all; this.dropped += cut; }
  mark(): number { return this.dropped + this.text.length; }
  since(mark: number): string { return this.text.slice(Math.max(0, mark - this.dropped)); }
}

function base64(bytes: Uint8Array): string {
  const g = globalThis as unknown as { Buffer?: { from(b: Uint8Array): { toString(e: string): string } }; btoa?: (s: string) => string };
  if (g.Buffer) return g.Buffer.from(bytes).toString("base64");
  let bin = ""; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return g.btoa!(bin);
}

/** The largest single file sent over the serial line (it is ~10 KB/s; bigger files belong in a snapshot or the desktop app). */
export const MAX_UPLOAD_BYTES = 512 * 1024;

/**
 * Shell text that writes `bytes` to `dest` inside the VM: BusyBox `uudecode` reads a `begin-base64` block from a quoted
 * heredoc, so any byte content (binary included) survives the serial line and nothing in it is interpreted by the shell.
 */
export function uploadScript(dest: string, bytes: Uint8Array, mode = "644"): string {
  if (bytes.length > MAX_UPLOAD_BYTES) throw new Error(`${dest} is ${bytes.length} bytes; the serial upload limit is ${MAX_UPLOAD_BYTES}`);
  if (!/^[0-7]{3}$/.test(mode)) throw new Error(`Bad file mode ${mode}`);
  const lines = (base64(bytes).match(/.{1,76}/g) ?? []).join("\n");
  const dir = dest.slice(0, dest.lastIndexOf("/")) || "/";
  return `mkdir -p ${shQuote(dir)} && uudecode -o ${shQuote(dest)} <<'__OMNIFORGE_EOF__'\nbegin-base64 ${mode} x\n${lines}${lines ? "\n" : ""}====\n__OMNIFORGE_EOF__\n`;
}

/** How to run a file in the bundled image, or null when it has no interpreter for it. */
export function runCommandFor(path: string): string | null {
  const q = shQuote(path);
  if (/\.(?:sh|bash)$/i.test(path)) return `sh ${q}`;
  if (/\.lua$/i.test(path)) return `lua ${q}`;
  if (/\.awk$/i.test(path)) return `awk -f ${q}`;
  if (/\.sed$/i.test(path)) return `sed -f ${q}`;
  return null;
}

/** The file to run among generated/uploaded files: main/index/run first, else the first runnable one. */
export function pickEntry(paths: string[]): string | undefined {
  const runnable = paths.filter((p) => runCommandFor(p));
  return runnable.find((p) => /(?:^|\/)(?:main|index|run|start|app)\.\w+$/i.test(p)) ?? runnable[0];
}

/** Wrap a command so its output and exit status can be cut out of the serial stream. */
export function markedCommand(cmd: string, id: string): string {
  if (!/^\w+$/.test(id)) throw new Error("marker id must be alphanumeric");
  // the markers are printed with printf so the echoed command line itself never contains a complete marker
  return `printf '\\n%s\\n' "__OF_BEGIN_${id}"; ${cmd}; printf '\\n%s:%s\\n' "__OF_END_${id}" "$?"\n`;
}

/** Serial output without terminal control sequences or carriage returns. */
const serialText = (s: string) => stripAnsi(s).replace(/\r/g, "");

/** Cut a marked command's output and exit code out of the serial transcript; undefined while it is still running. */
export function readMarked(transcript: string, id: string): { output: string; code: number } | undefined {
  const t = serialText(transcript);
  const end = new RegExp(`\\n__OF_END_${id}:(\\d+)\\n`).exec(t); if (!end) return undefined;
  const beginTag = `\n__OF_BEGIN_${id}\n`; const b = t.lastIndexOf(beginTag, end.index); if (b < 0) return undefined;
  return { output: t.slice(b + beginTag.length, end.index).replace(/^\n+/, ""), code: Number(end[1]) };
}
