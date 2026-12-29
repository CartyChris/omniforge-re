/**
 * The free Linux sandbox: one v86 virtual machine (x86 → WebAssembly, BSD-2-Clause) booting the bundled Linux 6.8 kernel
 * (with an embedded Buildroot/BusyBox root filesystem) from /linux/*, entirely in this tab. It keeps running while you
 * move around the app.
 *
 * - Terminal: the VM's serial port (a root login shell).
 * - Network: an emulated VirtIO NIC. The default `fetch` backend turns the guest's HTTP requests into browser fetch()
 *   calls (same-origin or CORS-enabled hosts, or anything through an optional CORS proxy); a user-supplied Wisp relay gives
 *   full TCP. Off = no NIC at all.
 * - Files: VirtIO 9P share mounted at /mnt/host. Uploads are dropped there and copied into place in chunks, then checked
 *   with sha256sum against a hash computed in the browser; downloads go the other way, also hash-checked.
 * - Host-runtime bridge: `python`, `node`, `go` … inside the VM call the registered host runner (see setHostRunner) over the
 *   serial line (protocol in core/linux/hostbridge).
 */
import { create } from "zustand";
import { get as idbGet, set as idbSet, del as idbDel } from "idb-keyval";
import {
  BridgeDemux, encodeBridgeResponse, GUEST_HELPER, GUEST_WRAPPERS, guestNetSetup, guestWrapperScript, markedCommand, maxUploadBytes,
  netDeviceConfig, readMarked, SerialDecoder, SerialTranscript, shQuote, toSerialBytes, uid, uploadScript, vmPaths, MAX_UPLOAD_BYTES,
  type BridgeRequest, type HostRunner, type HostRunRequest, type HostRunResult, type LinuxNetworkMode,
} from "@omniforge/core";
import wasmUrl from "v86/build/v86.wasm?url";
import { publicFile } from "./assets";

export type { HostRunner, HostRunRequest, HostRunResult };
export type LinuxStatus = "off" | "booting" | "ready" | "error";
interface V86Like {
  add_listener(ev: string, f: (x: never) => void): void; remove_listener(ev: string, f: (x: never) => void): void;
  serial0_send(s: string): void; keyboard_send_text(s: string): void;
  save_state(): Promise<ArrayBuffer>; restore_state(b: ArrayBuffer): Promise<void>; destroy(): Promise<void>;
  create_file(path: string, data: Uint8Array): Promise<void>; read_file(path: string): Promise<Uint8Array>;
}

export interface LinuxSettings { memoryMb: number; network: LinuxNetworkMode; corsProxy: string; wispUrl: string; autosave: boolean }
const SETTINGS_KEY = "omniforge.linux.settings";
const DEFAULT_SETTINGS: LinuxSettings = { memoryMb: 128, network: "fetch", corsProxy: "", wispUrl: "", autosave: false };
function loadSettings(): LinuxSettings {
  try { return { ...DEFAULT_SETTINGS, ...(JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "{}") as Partial<LinuxSettings>) }; } catch { return { ...DEFAULT_SETTINGS }; }
}

export interface NetStatus { mode: LinuxNetworkMode; ip?: string; state: "off" | "up" | "no-address" | "unknown" }
export interface Transfer { name: string; done: number; total: number; dir: "up" | "down" }
interface LinuxState {
  status: LinuxStatus; error?: string; bootMs?: number; screen: boolean; resumed?: boolean;
  settings: LinuxSettings; net: NetStatus; hostfs: boolean; startedAt?: number; bytesIn: number; bytesOut: number;
  transfer?: Transfer; bridgeRuns: number; hasSavedMachine: boolean;
}
export const useLinux = create<LinuxState>()(() => ({
  status: "off", screen: false, settings: loadSettings(), net: { mode: "off", state: "off" }, hostfs: false, bytesIn: 0, bytesOut: 0, bridgeRuns: 0, hasSavedMachine: false,
}));
export function updateSettings(patch: Partial<LinuxSettings>) {
  const settings = { ...useLinux.getState().settings, ...patch };
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch { /* private mode */ }
  useLinux.setState({ settings });
}

const SAVED_KEY = "omniforge.linux.machine";
interface SavedMachine { state: ArrayBuffer; memoryMb: number; network: LinuxNetworkMode; savedAt: number }
void idbGet<SavedMachine>(SAVED_KEY).then((m) => useLinux.setState({ hasSavedMachine: !!m })).catch(() => {});
export async function discardSavedMachine() { await idbDel(SAVED_KEY); useLinux.setState({ hasSavedMachine: false }); }

let emu: V86Like | null = null; let transcript = new SerialTranscript(); let booting: Promise<void> | null = null;
/** Raised by every boot and power-off, so a boot that was stopped half way notices and gives up quietly. */
let bootId = 0;
/** v86 ignores destroy() until its files are loaded and the CPU runs, so an earlier power-off is carried out when it starts. */
let vmStarted = false; let stopping: Promise<void> | null = null;
const listeners = new Set<(chunk: string) => void>();
let pending: { files: Record<string, string>; run?: string } | null = null;
let demux = new BridgeDemux(); let decoder = new SerialDecoder();
/** Default host runner: the in-VM `python`, `node`, `tsx`, `rustc`, `go`, `gcc` … wrappers run on the app's Code Runners engines
 *  (Pyodide, esbuild + browser JS, sql.js, ruby.wasm on-device; compiled languages on Compiler Explorer only after the user opted in). */
const codeRunnersHost: HostRunner = async (req) => {
  const { runCode } = await import("./runtimes");
  const r = await runCode(req.lang, req.files, { entry: req.entry, args: req.args, ...(req.stdin !== undefined ? { stdin: req.stdin } : {}) });
  return { stdout: r.stdout, stderr: r.stderr, code: r.code };
};
let hostRunner: HostRunner | null = codeRunnersHost;
let onFileFromVm: ((name: string, bytes: Uint8Array) => void) | null = null;

/** Register the code runner the in-VM `python`/`node`/`go`… wrappers call (null to unregister). */
export function setHostRunner(fn: HostRunner | null) { hostRunner = fn; }
/** Back to the built-in Code Runners host. */
export function resetHostRunner() { hostRunner = codeRunnersHost; }
/** Where files sent from inside the VM with `omni send <file>` go (the page saves them). */
export function onVmFile(fn: ((name: string, bytes: Uint8Array) => void) | null) { onFileFromVm = fn; }

// e2e and power users: a programmatic handle, only when explicitly enabled in this browser (never on by default)
try {
  if (typeof window !== "undefined" && localStorage.getItem("omniforge.linux.devhooks") === "1")
    (window as unknown as Record<string, unknown>).__omniforgeLinux = { setHostRunner, run: (c: string) => run(c), downloadFile: (p: string) => downloadFile(p) };
} catch { /* storage blocked */ }

/** Subscribe to serial output (for the terminal). Returns the transcript so far and an unsubscribe. */
export function onSerial(f: (chunk: string) => void): { history: string; off: () => void } {
  listeners.add(f); return { history: transcript.text, off: () => listeners.delete(f) };
}
export const getTranscript = () => transcript.text;
const push = (s: string) => { transcript.push(s); for (const f of listeners) f(s); };

// serial bytes arrive one event per byte: buffer them and flush in batches
let rx: number[] = []; let rxTimer: ReturnType<typeof setTimeout> | null = null;
function onByte(b: number) { rx.push(b); if (!rxTimer) rxTimer = setTimeout(flushRx, 4); }
function flushRx() {
  rxTimer = null; if (!rx.length) return;
  let s = ""; for (let i = 0; i < rx.length; i += 8192) s += String.fromCharCode(...rx.slice(i, i + 8192));
  useLinux.setState((st) => ({ bytesIn: st.bytesIn + rx.length })); rx = [];
  const out = demux.feed(s);
  const text = out.display && decoder.decode(out.display); if (text) push(text);
  for (const e of out.errors) push(`\r\n[bridge: ${e}]\r\n`);
  for (const r of out.requests) void handleBridge(r);
}

function sendBytes(bytes: string) { if (!emu) return; emu.serial0_send(bytes); useLinux.setState((s) => ({ bytesOut: s.bytesOut + bytes.length })); }
function sendRaw(text: string) { sendBytes(toSerialBytes(text)); }
/** Type into the VM's serial shell exactly as given (the terminal sends keystrokes through this). A long paste goes in slices. */
export function send(text: string) { if (text.length > 1024) void sendPaced(text); else sendRaw(text); }

async function sendPaced(text: string) {
  // the guest's tty has no flow control: feed it in small slices so nothing is dropped (~200 KB/s)
  const bytes = toSerialBytes(text); const v = emu;
  for (let i = 0; i < bytes.length && emu === v; i += 1024) { sendBytes(bytes.slice(i, i + 1024)); if (i + 1024 < bytes.length) await new Promise((r) => setTimeout(r, 5)); }
}

async function handleBridge(r: BridgeRequest) {
  if (r.kind === "file") {
    const [name, bytes] = Object.entries(r.files)[0] ?? [];
    if (!name || !bytes) return;
    const ok = r.sha256 && (await sha256Hex(bytes)) === r.sha256;
    if (!ok) { push(`\r\n[omni send: ${name} arrived corrupted — the hash didn't match, nothing saved]\r\n`); return; }
    onFileFromVm?.(name.split("/").pop() || "file", bytes);
    push(`\r\n[omni send: ${name} (${bytes.length} bytes, sha256 verified) handed to the browser]\r\n`);
    return;
  }
  let res: HostRunResult;
  if (!hostRunner) {
    res = { stdout: "", stderr: `omni: no host runtime is connected in this OmniForge build, so \`${r.lang}\` can't run here yet.\nThe VM itself has sh, awk, sed and lua.\n`, code: 127 };
  } else {
    try {
      useLinux.setState((s) => ({ bridgeRuns: s.bridgeRuns + 1 }));
      res = await hostRunner({ lang: r.lang, entry: r.entry, files: r.files, args: r.args, ...(r.stdin !== undefined ? { stdin: r.stdin } : {}) });
    } catch (e) { res = { stdout: "", stderr: `omni: host runtime failed: ${(e as Error).message}\n`, code: 1 }; }
  }
  await sendPaced(encodeBridgeResponse(r.id, res));
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", bytes as unknown as ArrayBuffer);
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function setupGuest(mode: LinuxNetworkMode, check: () => void) {
  // the host bridge helper + wrappers go in over the 9P share (instant); fall back to the serial line
  const files: Record<string, string> = { omni: GUEST_HELPER };
  for (const w of Object.keys(GUEST_WRAPPERS)) files[w] = guestWrapperScript(w);
  let hostfs = false;
  try {
    for (const [n, c] of Object.entries(files)) { check(); await emu!.create_file(`/.omni-bin-${n}`, new TextEncoder().encode(c)); }
    const r = await run("grep -q ' /mnt/host 9p' /proc/mounts && for f in /mnt/host/.omni-bin-*; do mv \"$f\" /usr/local/bin/${f#/mnt/host/.omni-bin-} ; done && chmod 755 /usr/local/bin/*", 20_000);
    hostfs = r.code === 0;
  } catch { hostfs = false; }
  check();
  if (!hostfs) {
    for (const [n, c] of Object.entries(files)) sendRaw(uploadScript(`/usr/local/bin/${n}`, new TextEncoder().encode(c), "755"));
    await run("true"); check();
  }
  useLinux.setState({ hostfs });
  sendRaw(`${guestNetSetup(mode)}; mkdir -p /root/work && cd /root/work\n`);
  await refreshNet();
}

/** Ask the guest for eth0's address. */
export async function refreshNet(): Promise<NetStatus> {
  const mode = useLinux.getState().net.mode;
  if (mode === "off") { const n: NetStatus = { mode, state: "off" }; useLinux.setState({ net: n }); return n; }
  let n: NetStatus = { mode, state: "unknown" };
  try {
    const r = await run("ifconfig eth0 2>/dev/null | grep 'inet addr' || true", 15_000);
    const ip = /inet addr:(\S+)/.exec(r.output)?.[1];
    n = ip ? { mode, ip, state: "up" } : { mode, state: "no-address" };
  } catch { /* leave unknown */ }
  useLinux.setState({ net: n }); return n;
}

/** Boot the VM (idempotent). `screen` is the element the VGA text/graphics screen draws into. */
export function boot(screen: HTMLElement | null): Promise<void> {
  if (emu && useLinux.getState().status === "ready") return Promise.resolve();
  if (booting) return booting;
  const settings = useLinux.getState().settings;
  useLinux.setState({ status: "booting", error: undefined, resumed: false, bytesIn: 0, bytesOut: 0 });
  const t0 = performance.now(); const id = ++bootId;
  const check = () => { if (id !== bootId) throw new Error("Stopped before Linux finished starting"); };
  const mine: Promise<void> = (async () => {
    const saved = settings.autosave ? await idbGet<SavedMachine>(SAVED_KEY).catch(() => undefined) : undefined;
    const memoryMb = saved?.memoryMb ?? settings.memoryMb;
    const mode = saved?.network ?? settings.network;
    const net = netDeviceConfig(mode, settings);
    const [{ V86 }, bios, vgaBios, kernel] = await Promise.all([import("v86"), ...["seabios.bin", "vgabios.bin", "bzImage"].map((f) => publicFile(`/linux/${f}`))] as const); check();
    transcript = new SerialTranscript(); demux = new BridgeDemux(); decoder = new SerialDecoder(); rx = [];
    const v = new V86({
      wasm_path: wasmUrl,
      bios: { url: bios }, vga_bios: { url: vgaBios }, bzimage: { url: kernel },
      cmdline: "rw tsc=reliable mitigations=off random.trust_cpu=on",
      filesystem: {}, ...(net ? { net_device: net, preserve_mac_from_state_image: true } : {}),
      ...(saved ? { initial_state: { buffer: saved.state } } : {}),
      memory_size: memoryMb * 1024 * 1024, vga_memory_size: 2 * 1024 * 1024, autostart: true, disable_keyboard: true, disable_mouse: true, disable_speaker: true, // no audio: its worklet would need blob: scripts
      ...(screen ? { screen: { container: screen } } : {}),
    } as never) as unknown as V86Like;
    emu = v; vmStarted = false;
    v.add_listener("emulator-started", (() => { if (emu === v) vmStarted = true; else void v.destroy().catch(() => {}); }) as never);
    useLinux.setState({ net: { mode, state: mode === "off" ? "off" : "unknown" }, settings: { ...settings, memoryMb, network: mode } });
    let buf = ""; let loggedIn = !!saved;
    v.add_listener("serial0-output-byte", ((b: number) => {
      if (emu !== v) return;
      onByte(b);
      if (!loggedIn) { buf = (buf + String.fromCharCode(b)).slice(-200); if (buf.endsWith("login: ")) { loggedIn = true; v.serial0_send("root\n"); } }
    }) as never);
    if (saved) {
      await new Promise<void>((res) => v.add_listener("emulator-started", (() => res()) as never));
      push("\r\n[resumed the saved machine]\r\n"); sendRaw("\n");
      check(); await waitFor(() => { check(); return /% $/.test(transcript.text); }, 30_000, "The saved machine didn't answer");
      useLinux.setState({ status: "ready", resumed: true, bootMs: Math.round(performance.now() - t0), startedAt: Date.now(), hostfs: true });
      await refreshNet();
    } else {
      await waitFor(() => { check(); return /\/root% $/.test(transcript.text); }, 90_000, "Linux didn't reach a shell in 90 s");
      useLinux.setState({ status: "ready", bootMs: Math.round(performance.now() - t0), startedAt: Date.now() });
      await setupGuest(mode, check);
    }
    check();
    if (pending) { const p = pending; pending = null; await sendQueued(p.files, p.run); }
  })().catch((e) => { if (id !== bootId) return; useLinux.setState({ status: "error", error: (e as Error).message }); void emu?.destroy().catch(() => {}); emu = null; throw e; })
    .finally(() => { if (booting === mine) booting = null; });
  booting = mine; return mine;
}

async function waitFor(ok: () => boolean, ms: number, why: string) {
  const t = Date.now(); while (!ok()) { if (Date.now() - t > ms) throw new Error(why); await new Promise((r) => setTimeout(r, 50)); }
}

/** Run one command and capture its output and exit code. */
export async function run(cmd: string, timeoutMs = 60_000): Promise<{ output: string; code: number }> {
  if (!emu || useLinux.getState().status !== "ready") throw new Error("The Linux sandbox isn't running");
  const id = uid("r").replace(/\W/g, ""); const from = transcript.mark(); const v = emu;
  sendRaw(markedCommand(cmd, id));
  await waitFor(() => { if (emu !== v) throw new Error("The Linux sandbox was powered off before the command finished"); return readMarked(transcript.since(from - 64), id) !== undefined; }, timeoutMs, `\`${cmd}\` didn't finish in ${Math.round(timeoutMs / 1000)} s`);
  return readMarked(transcript.since(from - 64), id)!;
}

const CHUNK = 4 * 1024 * 1024;

/** Copy files into /root/work (paths are kept relative and cleaned), hash-checked. Returns the VM paths written. */
export async function sendFiles(files: Record<string, string | Uint8Array>, onProgress?: (t: Transfer) => void): Promise<string[]> {
  if (!emu) throw new Error("The Linux sandbox isn't running");
  const { hostfs, settings } = useLinux.getState();
  const limit = hostfs ? maxUploadBytes(settings.memoryMb) : MAX_UPLOAD_BYTES;
  const written: string[] = []; const dests = vmPaths(Object.keys(files));
  try {
    for (const [path, content] of Object.entries(files)) {
      const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
      if (bytes.length > limit) throw new Error(`${path} is ${(bytes.length / 1048576).toFixed(1)} MB — the limit is ${Math.round(limit / 1048576)} MB${hostfs ? ` with ${settings.memoryMb} MB of RAM (raise the VM's memory for bigger files)` : ""}`);
      const dest = dests.get(path)!; const mode = /\.(?:sh|bash)$/.test(path) ? "755" : "644";
      if (!hostfs) { await sendPaced(uploadScript(dest, bytes, mode)); written.push(dest); continue; }
      const tmp = `/.up-${uid("u").replace(/\W/g, "")}`;
      const progress = (done: number) => { const t: Transfer = { name: path, done, total: bytes.length, dir: "up" }; useLinux.setState({ transfer: t }); onProgress?.(t); };
      progress(0);
      const want = await sha256Hex(bytes);
      await emu.create_file(tmp, bytes);
      const src = `/mnt/host${tmp}`; const dir = dest.slice(0, dest.lastIndexOf("/")) || "/";
      const r0 = await run(`mkdir -p ${shQuote(dir)} && : > ${shQuote(dest)}`, 30_000);
      if (r0.code !== 0) throw new Error(`Couldn't create ${dest}: ${r0.output.trim()}`);
      const chunks = Math.max(1, Math.ceil(bytes.length / CHUNK));
      for (let i = 0; i < chunks; i++) {
        const r = await run(`dd if=${src} of=${shQuote(dest)} bs=4194304 skip=${i} seek=${i} count=1 conv=notrunc 2>&1 >/dev/null | grep -v records`, 120_000);
        if (r.output.trim()) throw new Error(`Copy into the VM failed: ${r.output.trim()}`);
        progress(Math.min(bytes.length, (i + 1) * CHUNK));
      }
      const h = await run(`chmod ${mode} ${shQuote(dest)}; rm -f ${src}; sha256sum ${shQuote(dest)}`, 120_000);
      const got = /^([0-9a-f]{64})/m.exec(h.output)?.[1];
      if (got !== want) throw new Error(`${path} arrived corrupted in the VM (sha256 ${got ?? "missing"} ≠ ${want})`);
      written.push(dest);
    }
  } finally { useLinux.setState({ transfer: undefined }); }
  if (written.length && !hostfs) await run("true"); // the shell has processed every upload once this returns
  return written;
}

/** Copy a file out of the VM; its sha256 inside the VM must match what arrives. */
export async function downloadFile(path: string): Promise<{ name: string; bytes: Uint8Array; sha256: string }> {
  if (!emu) throw new Error("The Linux sandbox isn't running");
  if (!useLinux.getState().hostfs) throw new Error("The VM's file share isn't mounted — use `omni send <file>` in the terminal instead");
  const abs = path.startsWith("/") ? path : `/root/work/${path}`;
  const tmp = `/.down-${uid("d").replace(/\W/g, "")}`;
  useLinux.setState({ transfer: { name: abs, done: 0, total: 1, dir: "down" } });
  try {
    const r = await run(`if [ -f ${shQuote(abs)} ]; then sha256sum ${shQuote(abs)} && cp ${shQuote(abs)} /mnt/host${tmp}; else echo "no such file: ${abs.replace(/["$`\\]/g, "")}"; false; fi`, 300_000);
    if (r.code !== 0) throw new Error(r.output.trim() || `Couldn't read ${abs}`);
    const want = /^([0-9a-f]{64})/m.exec(r.output)?.[1];
    const bytes = await emu.read_file(tmp);
    void run(`rm -f /mnt/host${tmp}`).catch(() => {});
    const got = await sha256Hex(bytes);
    if (!want || got !== want) throw new Error(`${abs} came out corrupted (sha256 ${got} ≠ ${want ?? "missing"})`);
    return { name: abs.split("/").pop() || "file", bytes, sha256: got };
  } finally { useLinux.setState({ transfer: undefined }); }
}

/** Files handed over from elsewhere are waiting for the VM to boot. */
export const hasQueuedFiles = () => pending !== null;

/** Copy handed-over files in, then run their command; a failed copy is reported in the terminal and leaves the VM running. */
async function sendQueued(files: Record<string, string>, runCmd?: string) {
  try { await sendFiles(files); if (runCmd) send(`${runCmd}\n`); } catch (e) { push(`\r\n[files not copied: ${(e as Error).message}]\r\n`); }
}

/** Hand files (and optionally a command) to the sandbox; they're copied in as soon as it's running. */
export function queueFiles(files: Record<string, string>, runCmd?: string) {
  if (emu && useLinux.getState().status === "ready") { void sendQueued(files, runCmd); return; }
  pending = { files, run: runCmd };
}

export async function saveSnapshot(): Promise<ArrayBuffer> { if (!emu) throw new Error("The Linux sandbox isn't running"); return emu.save_state(); }
export async function restoreSnapshot(state: ArrayBuffer) {
  if (!emu) throw new Error("Boot the sandbox first, then restore a snapshot into it");
  await emu.restore_state(state); useLinux.setState({ status: "ready" }); push("\r\n[snapshot restored]\r\n"); sendRaw("\n");
}
/** Power off (or stop a boot half way). A second call while the machine is being saved joins the first. */
export function shutdown(opts: { save?: boolean } = {}): Promise<void> { return (stopping ??= powerOff(opts).finally(() => { stopping = null; })); }
async function powerOff(opts: { save?: boolean }) {
  const v = emu; const { settings, status, net } = useLinux.getState();
  let saved = false;
  if (v && status === "ready" && (opts.save ?? settings.autosave)) {
    try {
      const state = await v.save_state();
      await idbSet(SAVED_KEY, { state, memoryMb: settings.memoryMb, network: net.mode, savedAt: Date.now() } satisfies SavedMachine);
      saved = true;
    } catch (e) { push(`\r\n[couldn't save the machine: ${(e as Error).message}]\r\n`); }
  }
  bootId++; booting = null; emu = null; pending = null;
  useLinux.setState({ status: "off", bootMs: undefined, startedAt: undefined, net: { mode: "off", state: "off" }, hasSavedMachine: saved || useLinux.getState().hasSavedMachine, transfer: undefined });
  if (vmStarted) await v?.destroy().catch(() => {});
  push(saved ? "\r\n[machine saved — it resumes on the next boot]\r\n" : "\r\n[sandbox powered off]\r\n");
}
