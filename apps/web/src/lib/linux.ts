/**
 * The free Linux sandbox: one v86 virtual machine (x86 → WebAssembly, BSD-2-Clause) booting the bundled Buildroot image
 * from /linux/*, entirely in this tab — no server, account or API key. It keeps running while you move around the app.
 * The terminal talks to the VM's serial port (a root login shell); files go in as base64 heredocs (see core/linux).
 */
import { create } from "zustand";
import { markedCommand, readMarked, uploadScript, uid, vmPath, MAX_UPLOAD_BYTES } from "@omniforge/core";
import wasmUrl from "v86/build/v86.wasm?url";

export type LinuxStatus = "off" | "booting" | "ready" | "error";
interface V86Like {
  add_listener(ev: string, f: (x: never) => void): void; remove_listener(ev: string, f: (x: never) => void): void;
  serial0_send(s: string): void; keyboard_send_text(s: string): void;
  save_state(): Promise<ArrayBuffer>; restore_state(b: ArrayBuffer): Promise<void>; destroy(): Promise<void>;
}

interface LinuxState { status: LinuxStatus; error?: string; bootMs?: number; screen: boolean }
export const useLinux = create<LinuxState>()(() => ({ status: "off", screen: false }));

const MAX_TRANSCRIPT = 400_000;
let emu: V86Like | null = null; let transcript = ""; let booting: Promise<void> | null = null;
const listeners = new Set<(chunk: string) => void>();
let pending: { files: Record<string, string>; run?: string } | null = null;

/** Subscribe to serial output (for the terminal). Returns the transcript so far and an unsubscribe. */
export function onSerial(f: (chunk: string) => void): { history: string; off: () => void } {
  listeners.add(f); return { history: transcript, off: () => listeners.delete(f) };
}
const push = (s: string) => { transcript = (transcript + s).slice(-MAX_TRANSCRIPT); for (const f of listeners) f(s); };

/** Boot the VM (idempotent). `screen` is the element the VGA text/graphics screen draws into. */
export function boot(screen: HTMLElement | null): Promise<void> {
  if (emu && useLinux.getState().status === "ready") return Promise.resolve();
  if (booting) return booting;
  useLinux.setState({ status: "booting", error: undefined });
  const t0 = performance.now();
  booting = (async () => {
    const { V86 } = await import("v86");
    transcript = "";
    const v = new V86({
      wasm_path: wasmUrl,
      bios: { url: "/linux/seabios.bin" }, vga_bios: { url: "/linux/vgabios.bin" }, cdrom: { url: "/linux/linux.iso" },
      memory_size: 64 * 1024 * 1024, vga_memory_size: 2 * 1024 * 1024, autostart: true, disable_keyboard: true, disable_mouse: true, disable_speaker: true, // no audio: its worklet would need blob: scripts
      ...(screen ? { screen: { container: screen } } : {}),
    } as never) as unknown as V86Like;
    emu = v;
    let buf = ""; let loggedIn = false;
    v.add_listener("serial0-output-byte", ((b: number) => {
      const ch = String.fromCharCode(b); push(ch);
      if (!loggedIn) { buf = (buf + ch).slice(-200); if (buf.endsWith("login: ")) { loggedIn = true; v.serial0_send("root\n"); } }
    }) as never);
    await waitFor(() => /\/root% $/.test(transcript), 90_000, "Linux didn't reach a shell in 90 s");
    v.serial0_send("mkdir -p /root/work && cd /root/work\n");
    useLinux.setState({ status: "ready", bootMs: Math.round(performance.now() - t0) });
    if (pending) { const p = pending; pending = null; await sendFiles(p.files); if (p.run) send(`${p.run}\n`); }
  })().catch((e) => { useLinux.setState({ status: "error", error: (e as Error).message }); void emu?.destroy().catch(() => {}); emu = null; throw e; })
    .finally(() => { booting = null; });
  return booting;
}

async function waitFor(ok: () => boolean, ms: number, why: string) {
  const t = Date.now(); while (!ok()) { if (Date.now() - t > ms) throw new Error(why); await new Promise((r) => setTimeout(r, 100)); }
}

/** Type into the VM's serial shell exactly as given (the terminal sends keystrokes through this). */
export function send(text: string) { emu?.serial0_send(text); }

/** Run one command and capture its output and exit code. */
export async function run(cmd: string, timeoutMs = 60_000): Promise<{ output: string; code: number }> {
  if (!emu || useLinux.getState().status !== "ready") throw new Error("The Linux sandbox isn't running");
  const id = uid("r").replace(/\W/g, ""); const start = transcript.length;
  emu.serial0_send(markedCommand(cmd, id));
  await waitFor(() => readMarked(transcript.slice(Math.max(0, start - 64)), id) !== undefined, timeoutMs, `\`${cmd}\` didn't finish in ${Math.round(timeoutMs / 1000)} s`);
  return readMarked(transcript.slice(Math.max(0, start - 64)), id)!;
}

/** Copy files into /root/work (paths are kept relative and cleaned). Returns the VM paths written. */
export async function sendFiles(files: Record<string, string | Uint8Array>): Promise<string[]> {
  if (!emu) throw new Error("The Linux sandbox isn't running");
  const written: string[] = [];
  for (const [path, content] of Object.entries(files)) {
    const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
    if (bytes.length > MAX_UPLOAD_BYTES) throw new Error(`${path} is larger than ${Math.round(MAX_UPLOAD_BYTES / 1024)} KB — too big for the serial line`);
    const dest = vmPath(path); emu.serial0_send(uploadScript(dest, bytes, /\.(?:sh|bash)$/.test(path) ? "755" : "644")); written.push(dest);
  }
  if (written.length) await run("true"); // the shell has processed every upload once this returns
  return written;
}

/** Files handed over from elsewhere are waiting for the VM to boot. */
export const hasQueuedFiles = () => pending !== null;

/** Hand files (and optionally a command) to the sandbox; they're copied in as soon as it's running. */
export function queueFiles(files: Record<string, string>, runCmd?: string) {
  if (emu && useLinux.getState().status === "ready") { void sendFiles(files).then(() => { if (runCmd) send(`${runCmd}\n`); }); return; }
  pending = { files, run: runCmd };
}

export async function saveSnapshot(): Promise<ArrayBuffer> { if (!emu) throw new Error("The Linux sandbox isn't running"); return emu.save_state(); }
export async function restoreSnapshot(state: ArrayBuffer) {
  if (!emu) throw new Error("Boot the sandbox first, then restore a snapshot into it");
  await emu.restore_state(state); useLinux.setState({ status: "ready" }); push("\r\n[snapshot restored]\r\n"); emu.serial0_send("\n");
}
export async function shutdown() { const v = emu; emu = null; pending = null; useLinux.setState({ status: "off", bootMs: undefined }); await v?.destroy().catch(() => {}); push("\r\n[sandbox powered off]\r\n"); }
