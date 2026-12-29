/**
 * The Computer use machine: a real Linux kernel compiled to WebAssembly (unkernel), booted in this tab, with terminals,
 * a framebuffer screen, files and a persistent disk. It belongs to the app, not to the page: leave Computer use and the
 * machine, its terminals and an AI operator run keep going; come back and everything is where it was.
 *
 * The SDK (518 KB of JavaScript plus the 13 MB kernel) is loaded only by `loadSdk()`, a dynamic import, the first time
 * the page checks support or boots, so nothing of it is in the app's main bundle.
 */
import { create } from "zustand";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import type { CreateKernelOptions, DiskSpec, DisplayMode, KernelInstance, KernelSnapshot, NetSpec, Pty, SupportReport } from "unkernel";
import { get as idbGet, set as idbSet, del as idbDel } from "idb-keyval";
import { DISTROS, type DistroId } from "./distros";
import { clipMiddleText, domCodesFor, hasEndMarker, makeNonce, parseMarked, wrapCommand } from "./markers";
import { useApp } from "../store";
import { HOSTED_APP, oneFileVersion, publicUrl } from "../assets";

type Sdk = typeof import("unkernel");
let sdkP: Promise<Sdk> | null = null;
/** The unkernel SDK, loaded on first use (its own chunk; the kernel wasm is fetched only by a boot). */
export function loadSdk(): Promise<Sdk> { return (sdkP ??= import("unkernel").catch((e) => { sdkP = null; throw e; })); }

export const DATA_DISK = "omniforge-computer";
const SNAP_KEY = "omniforge.computer.snapshot.v1";
const OPTS_KEY = "omniforge.computer.options";
const LOCK = "omniforge-computer-disk";
/** Fixed so a suspended machine with a network resumes with the same device (a restore checks the MAC). */
const MAC = "52:54:00:4f:46:01";
const DISPLAY = { width: 640, height: 480 } as const;

export type MachineStatus = "off" | "booting" | "running" | "stopping" | "error";
export interface BootOptions { distro: DistroId; memoryMiB: number; persist: boolean; wisp: string }
export interface SessionMeta { id: string; title: string; kind: "console" | "pty"; alive: boolean; pid?: number; ai?: boolean }
export interface Booted {
  distro: DistroId; memoryMiB: number; cmdline: string; startedAt: number;
  /** createKernel() resolved (kernel downloaded, compiled, booted to its first instruction) */
  bootMs: number;
  /** the guest answered its first command */
  readyMs?: number;
  restored: boolean; persistent: boolean; diskNote?: string; network: boolean;
}
export interface SnapshotMeta { savedAt: number; bytes: number; distro: DistroId; memoryMiB: number; persist: boolean; network: boolean; sessions: number }
export interface SupportState { ok: boolean; problems: string[]; jspi: boolean; memory64: boolean; userAgent: string; /** the runtime itself did not load (offline?): says nothing about the browser, worth another try */ loadFailed?: boolean }

interface ComputerState {
  status: MachineStatus; phase: string; error: string | null;
  /** a boot is running that cancelBoot() can still give up */
  canCancel: boolean;
  support: SupportState | null;
  options: BootOptions;
  booted: Booted | null;
  sessions: SessionMeta[]; active: string | null;
  display: DisplayMode | null; input: { keyboard: boolean; mouse: boolean; tablet: boolean };
  snapshot: SnapshotMeta | null;
  /** host diagnostics ("[host] …") */
  log: string[];
  /** when the disk was last flushed because the tab was hidden or closed (null: not yet) */
  savedOnLeave: number | null;
  debian: { checked: boolean; ok: boolean; url: string; reason?: string };
}

const loadOptions = (): BootOptions => {
  const d: BootOptions = { distro: "base", memoryMiB: 512, persist: true, wisp: "" };
  try { const o = JSON.parse(localStorage.getItem(OPTS_KEY) ?? "{}") as Partial<BootOptions>; return { ...d, ...o, distro: o.distro && o.distro in DISTROS ? o.distro : d.distro }; } catch { return d; }
};

export const useComputer = create<ComputerState>(() => ({
  status: "off", phase: "", error: null, canCancel: false, support: null, options: typeof localStorage === "undefined" ? { distro: "base", memoryMiB: 512, persist: true, wisp: "" } : loadOptions(),
  booted: null, sessions: [], active: null, display: null, input: { keyboard: false, mouse: false, tablet: false }, snapshot: null, log: [], savedOnLeave: null,
  debian: { checked: false, ok: false, url: "" },
}));
const set = (p: Partial<ComputerState> | ((s: ComputerState) => Partial<ComputerState>)) => useComputer.setState(p);
const hostLog = (m: string) => set((s) => ({ log: [...s.log.slice(-199), m] }));

export function setOptions(p: Partial<BootOptions>) {
  set((s) => { const options = { ...s.options, ...p }; try { localStorage.setItem(OPTS_KEY, JSON.stringify(options)); } catch { /* private mode */ } return { options }; });
}

let vm: KernelInstance | null = null;
let lockRelease: (() => void) | null = null;
export const machine = () => vm;

/* ------------------------------------------------------------------ leaving the page */

/**
 * Linux keeps recent writes in its page cache for up to ~30 s before they reach the disk, so closing or switching away from the
 * tab could drop the last changes. Whenever the tab is hidden or goes away, ask the guest to write everything back (unkernel's
 * sync(), meant for exactly this). Hidden comes first on phones, where a backgrounded tab may be killed without any other event.
 */
export async function saveOnLeave(): Promise<boolean> {
  const k = vm; if (!k || useComputer.getState().status !== "running") return false;
  try { const ok = await k.sync({ timeout: 3000 }); if (ok && vm === k) set({ savedOnLeave: Date.now() }); return ok; } catch { return false; }
}
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => void saveOnLeave());
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") void saveOnLeave(); });
  // the programs running in the machine, its open terminals and anything not on the saved disk end with the tab: ask first
  window.addEventListener("beforeunload", (e) => { const st = useComputer.getState().status; if (st === "running" || st === "booting" || st === "stopping") { void saveOnLeave(); e.preventDefault(); e.returnValue = ""; } });
}

/* ------------------------------------------------------------------ support */

/** Can this browser run the kernel? (JSPI, WebAssembly, BigInt.) Loads the SDK, not the kernel. */
export async function checkSupport(): Promise<SupportState> {
  let r: SupportReport; let loadFailed = false;
  try { r = await (await loadSdk()).checkSupport(); }
  catch (e) { loadFailed = true; r = { ok: false, wasm: false, bigint: false, jspi: false, memory64: false, problems: [`The Linux runtime could not be loaded: ${(e as Error).message}`] }; }
  const support: SupportState = { ok: r.ok, problems: r.problems, jspi: r.jspi, memory64: r.memory64, userAgent: navigator.userAgent, ...(loadFailed && { loadFailed }) };
  set({ support });
  return support;
}

/** Where the Debian image is read from here: the desktop engine's proxy, or this deployment's /api proxy. */
export function debianUrl(): string {
  const v = `?v=${DISTROS.debian.sha256}`; // names one exact image, so the browser may keep its pieces
  const b = useApp.getState().bridge;
  if (b && (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__) return `${b.conn.url}/bridge/unkernel/debian${v}`;
  return new URL(DISTROS.debian.path! + v, location.href.split("#")[0]).toString();
}

/** Is the Debian proxy answering byte ranges of the pinned image here? Checked with one small range request. */
export async function checkDebian(): Promise<ComputerState["debian"]> {
  if (oneFileVersion()) { // the proxy answers its own pages only
    const r = { checked: true, ok: false, url: "", reason: `the one-file edition cannot read it. Open Computer use at ${HOSTED_APP} or in the Mac app for Debian; the base shell and Alpine Linux work here` }; set({ debian: r }); return r;
  }
  const url = debianUrl();
  let r: ComputerState["debian"];
  try {
    const res = await fetch(url, { headers: { range: "bytes=0-1023" }, cache: "no-store", signal: AbortSignal.timeout(20_000) });
    const cr = res.headers.get("content-range") ?? "";
    if (res.status === 206 && cr.endsWith(`/${DISTROS.debian.size}`)) r = { checked: true, ok: true, url };
    else {
      let why = `the proxy answered HTTP ${res.status}`;
      try { const j = await res.json() as { error?: string }; if (j.error) why += `: ${j.error}`; } catch { /* not JSON */ }
      if (res.status === 404 || res.status === 405) why = `this copy of the app has no Debian proxy (${url} answered HTTP ${res.status}); it exists on the hosted app (an /api function) and in the desktop app (its engine)`;
      r = { checked: true, ok: false, url, reason: why };
    }
  } catch (e) { r = { checked: true, ok: false, url, reason: `the Debian proxy could not be reached: ${(e as Error).message}` }; }
  set({ debian: r });
  return r;
}

/* ------------------------------------------------------------------ terminal sessions */

const THEME = { background: "#0b0d12", foreground: "#d7dce5", cursor: "#7c9cff", selectionBackground: "#3b4a6b" };
type Waiter = { buf: string; nudge: () => void };

/**
 * One terminal: the console (hvc0) or a login shell on its own pty. Its xterm.js model lives as long as the session (so
 * a hidden terminal still answers the shell's cursor queries and keeps its screen); a window shows it by mounting its
 * element.
 */
export class TermSession {
  readonly term: Terminal;
  el: HTMLDivElement | null = null;
  private decoder = new TextDecoder();
  private waiters = new Set<Waiter>();
  private opened = false;
  /** the last command typed by runInTerminal while it has not ended (it timed out and still runs); cleared by its end or Ctrl+C */
  unfinished: { ended: () => boolean; stop: () => void } | null = null;
  constructor(readonly id: string, public title: string, readonly kind: "console" | "pty", readonly pty: Pty | null) {
    this.term = new Terminal({ cursorBlink: true, fontSize: 13, fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", scrollback: 5000, theme: THEME, allowProposedApi: true });
    this.term.loadAddon(this.fitter);
    this.term.onData((d) => this.send(d));
    this.term.onResize(({ cols, rows }) => this.resize(cols, rows));
  }
  private fitter = new FitAddon();
  /** Size the terminal to its window (the guest's pty follows). */
  fit() { if (this.el?.isConnected && this.el.clientWidth > 0) { try { this.fitter.fit(); } catch { /* not laid out yet */ } } }
  feed(bytes: Uint8Array) {
    const s = this.decoder.decode(bytes, { stream: true }); if (!s) return;
    this.term.write(s);
    for (const w of this.waiters) {
      w.buf += s;
      if (w.buf.length > 4_000_000) w.buf = `${w.buf.slice(0, 1_000_000)}${w.buf.slice(-1_000_000)}`; // keeps the begin marker (early) and the end marker (late)
      w.nudge();
    }
  }
  send(data: string | Uint8Array) {
    if (data === "\x03") { this.unfinished?.stop(); this.unfinished = null; } // Ctrl+C ends the whole typed line, so its end marker never comes
    if (this.kind === "console") vm?.write(data);
    else void this.pty?.write(data).catch(() => {});
  }
  resize(cols: number, rows: number) {
    if (cols < 2 || rows < 2) return;
    if (this.kind === "console") vm?.resize(cols, rows); else this.pty?.resize(cols, rows);
  }
  /** Show the terminal inside `host` (the element moves between windows; xterm opens once). */
  mount(host: HTMLElement) {
    if (!this.el) { this.el = document.createElement("div"); this.el.className = "h-full w-full"; }
    host.appendChild(this.el);
    if (!this.opened) { this.term.open(this.el); this.opened = true; }
    this.fit();
  }
  unmount() { this.el?.remove(); }
  /** The visible screen as text (what a person sees in the window), rows trimmed at the end. */
  screenText(): string {
    const b = this.term.buffer.active; const lines: string[] = [];
    for (let y = b.viewportY; y < b.viewportY + this.term.rows; y++) lines.push(b.getLine(y)?.translateToString(true) ?? "");
    while (lines.length && !lines[lines.length - 1]!.trim()) lines.pop();
    return lines.join("\n");
  }
  /** Everything the terminal still holds (its scrollback and screen) as text, long lines whole again. */
  fullText(): string {
    const b = this.term.buffer.active; let out = "";
    for (let y = 0; y < b.length; y++) { const l = b.getLine(y); if (!l) continue; const wraps = !!b.getLine(y + 1)?.isWrapped; out += l.translateToString(!wraps) + (wraps ? "" : "\n"); }
    return `${out.trimEnd()}\n`;
  }
  /** Collect everything printed from now on; `stop()` ends it. */
  watch(onChange: () => void) { const w: Waiter = { buf: "", nudge: onChange }; this.waiters.add(w); return { get text() { return w.buf; }, stop: () => { this.waiters.delete(w); } }; }
  dispose() { this.waiters.clear(); this.term.dispose(); this.el?.remove(); }
}

const sessions = new Map<string, TermSession>();
export const getSession = (id: string | null | undefined) => (id ? sessions.get(id) : undefined);
let nextTerm = 1;
const syncSessions = () => set((s) => ({ sessions: [...sessions.values()].map((x) => ({ id: x.id, title: x.title, kind: x.kind, alive: s.sessions.find((m) => m.id === x.id)?.alive ?? true, pid: x.pty?.pid, ai: x.title === AI_TITLE })) }));
const markEnded = (id: string) => set((s) => ({ sessions: s.sessions.map((m) => (m.id === id ? { ...m, alive: false } : m)) }));

async function pump(sess: TermSession, stream: ReadableStream<Uint8Array>) {
  const r = stream.getReader();
  try { for (;;) { const { value, done } = await r.read(); if (done) break; if (value) sess.feed(value); } }
  catch { /* the session or the kernel ended */ }
  markEnded(sess.id);
}

/** Open another terminal: a login shell on its own pty (a separate session, like a new tab). */
export async function openTerminal(o: { title?: string; activate?: boolean } = {}): Promise<TermSession> {
  if (!vm) throw new Error("The machine is not running.");
  const pty = await vm.spawn(undefined, undefined, { cols: 100, rows: 30, detachable: true });
  const sess = new TermSession(`pty-${pty.pid}-${Date.now().toString(36)}`, o.title ?? `Terminal ${nextTerm++}`, "pty", pty);
  sessions.set(sess.id, sess); syncSessions();
  if (o.activate !== false) set({ active: sess.id });
  void pump(sess, pty.output);
  return sess;
}

export function setActive(id: string) { if (sessions.has(id)) set({ active: id }); }

export async function closeTerminal(id: string) {
  const s = sessions.get(id); if (!s || s.kind === "console") return;
  sessions.delete(id); await s.pty?.close().catch(() => {}); s.dispose();
  set((st) => ({ active: st.active === id ? ([...sessions.keys()].find((k) => k !== "console") ?? "console") : st.active }));
  syncSessions();
}

/* ------------------------------------------------------------------ boot, stop, suspend, resume */

const holdDiskLock = (): Promise<boolean> => new Promise((resolve) => {
  if (!navigator.locks?.request) { resolve(true); return; }
  navigator.locks.request(LOCK, { ifAvailable: true }, (lock) => {
    if (!lock) { resolve(false); return undefined; }
    return new Promise<void>((release) => { lockRelease = release; resolve(true); });
  }).catch(() => resolve(true));
});

/** A whole image held in memory as a read-only disk (the shipped Alpine image: fetched once, checked, no range requests needed). */
async function memoryImage(url: string, sha256: string, size: number) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(res.status === 404 ? `${url} is missing from this build: the build fetches it (scripts/fetch-unkernel-distro.mjs runs in build:ui); in a dev server run that script once` : `${url}: HTTP ${res.status}`);
  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf.length !== size) throw new Error(`${url} is ${buf.length} bytes, expected ${size}: refusing to boot it`);
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", buf)), (b) => b.toString(16).padStart(2, "0")).join("");
  if (digest !== sha256) throw new Error(`${url} has SHA-256 ${digest}, expected ${sha256}: refusing to boot it`);
  return { size: buf.length, readOnly: true, read(off: number, views: Uint8Array[]) { let o = off; for (const v of views) { v.set(buf.subarray(o, o + v.length)); o += v.length; } }, write() { throw new Error("read-only image"); } };
}

async function distroFor(sdk: Sdk, id: DistroId): Promise<CreateKernelOptions["distro"]> {
  const d = DISTROS[id];
  if (id === "base") return undefined;
  if (d.load === "whole") {
    set({ phase: `Reading the ${d.label} image and checking its SHA-256…` });
    const inner = await memoryImage(publicUrl(d.path!), d.sha256!, d.size!);
    return sdk.DistroDisk.open(inner, { name: id, sha256: d.sha256, log: hostLog });
  }
  const deb = useComputer.getState().debian.checked ? useComputer.getState().debian : await checkDebian();
  if (!deb.ok) throw new Error(`Debian is unavailable here: ${deb.reason}`);
  set({ phase: "Opening the Debian image (read lazily, 4 MB ranges at most)…" });
  return sdk.openDistroDisk(deb.url, { prefetch: false, sha256: d.sha256, log: hostLog });
}

interface Prepared { opts: CreateKernelOptions; persistent: boolean; diskNote?: string; network: boolean }

async function prepare(sdk: Sdk, o: BootOptions, restoring: boolean, signal?: AbortSignal): Promise<Prepared> {
  let persistent = false; let diskNote: string | undefined; const disks: DiskSpec[] = [];
  if (o.persist && typeof indexedDB !== "undefined") {
    const held = await holdDiskLock();
    disks.push({ kind: "data", template: "bundled", name: DATA_DISK, mode: held ? "persistent" : "snapshot", snapshotLimit: held ? undefined : -1 });
    persistent = held;
    if (!held) diskNote = "The disk is in use in another tab: this machine gets a fresh disk in memory (changes are not kept).";
  } else diskNote = o.persist ? "This browser has no IndexedDB: changes stay in memory." : "Persistence is off: changes stay in memory until power off.";
  const wisp = o.wisp.trim();
  if (wisp && !/^wss?:\/\//i.test(wisp)) throw new Error("The Wisp relay must be a ws:// or wss:// URL.");
  const net: NetSpec | undefined = wisp ? { kind: "net", backend: { kind: "wisp", servers: wisp }, mac: MAC } : undefined;
  const distro = await (signal ? orCancelled(distroFor(sdk, o.distro), signal) : distroFor(sdk, o.distro));
  const opts: CreateKernelOptions = {
    distro, disks, net, memoryMiB: o.memoryMiB, display: { ...DISPLAY }, consoleSize: { cols: 100, rows: 30 },
    log: hostLog, signal,
    onDisplay: (mode) => set({ display: mode }),
    onInput: (state) => set({ input: { ...state } }),
    onDiskError: (_i, e) => hostLog(`[host] disk save failed: ${(e as Error)?.message ?? String(e)}`),
    onProgress: (p) => {
      if (signal?.aborted) return;
      if (p.stage === "download") set({ phase: `Downloading the kernel${p.total ? ` ${Math.round((p.loaded / p.total) * 100)}%` : ""} (${(p.loaded / 1048576).toFixed(1)} MB)` });
      else if (p.stage === "compile") set({ phase: "Compiling the kernel…" });
      else if (p.stage === "compiled") set({ phase: `Compiled in ${(p.ms / 1000).toFixed(1)} s` });
      else if (p.stage === "memory") set({ phase: `Guest memory: ${p.mib} MiB` });
      else if (p.stage === "start") set({ phase: restoring ? "Resuming…" : "Booting Linux…" });
    },
  };
  return { opts, persistent, diskNote, network: !!net };
}

function onRunning(k: KernelInstance, b: Booted) {
  vm = k;
  set({ status: "running", phase: "", error: null, booted: b });
  void k.exited.then((r) => {
    if (vm !== k) return;
    hostLog(`[host] the machine stopped: ${r.reason || r.kind} (code ${r.code})`);
    teardown();
    set({ status: "off", phase: "", booted: null, error: r.kind === "stopped" || r.kind === "halt" ? null : `The kernel ended: ${r.reason || r.kind} (code ${r.code})` });
  });
}

function teardown() {
  for (const s of sessions.values()) s.dispose();
  sessions.clear(); vm = null; nextTerm = 1;
  lockRelease?.(); lockRelease = null;
  set({ sessions: [], active: null, display: null, input: { keyboard: false, mouse: false, tablet: false } });
}

function attachConsole(k: KernelInstance) {
  const con = new TermSession("console", "Console", "console", null);
  sessions.set(con.id, con);
  k.onOutput((b) => con.feed(b));
  syncSessions();
}

/** Clean up after a boot or resume that failed: a kernel left running would keep writing the disk the next boot opens, so it is stopped before the disk lock is released. */
async function stopFailed(k: KernelInstance | null) {
  if (k && vm !== k && useComputer.getState().status === "off") return; // it ended by itself: its exit handler has cleaned up
  if (k) { if (vm === k) vm = null; await Promise.race([k.stop({ reason: "boot failed" }).catch(() => {}), new Promise((r) => setTimeout(r, 10_000))]); }
  teardown();
}

let bootAbort: AbortController | null = null;
/** Give up a boot that is still running: the machine goes back to Off (a kernel that comes up late is stopped). */
export function cancelBoot() { if (!bootAbort) return; set({ canCancel: false, phase: "Cancelling…" }); bootAbort.abort(new DOMException("The boot was cancelled.", "AbortError")); }
/** Wait for `p`, but not after `signal` aborts. */
const orCancelled = <T,>(p: Promise<T>, signal: AbortSignal): Promise<T> => new Promise<T>((resolve, reject) => {
  const stop = () => reject(signal.reason as Error);
  if (signal.aborted) { p.catch(() => {}); stop(); return; }
  signal.addEventListener("abort", stop, { once: true });
  p.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
});

/** Boot a fresh machine with the current options. Resolves when the guest answers its first command. */
export async function boot(): Promise<void> {
  const st = useComputer.getState();
  if (st.status === "booting" || st.status === "running") return;
  const o = st.options;
  set({ status: "booting", phase: "Loading the Linux runtime…", error: null, log: [] });
  const t0 = performance.now();
  const ctl = new AbortController(); bootAbort = ctl; set({ canCancel: true }); let k: KernelInstance | null = null;
  try {
    const sdk = await orCancelled(loadSdk(), ctl.signal);
    const support = useComputer.getState().support ?? await checkSupport();
    if (!support.ok) throw new Error(`This browser cannot run the kernel: ${support.problems.join("; ")}`);
    ctl.signal.throwIfAborted();
    if (useComputer.getState().snapshot && o.persist) { await discardSnapshot(); hostLog("[host] a fresh boot discards the suspended machine (its disk will change)"); }
    const p = await prepare(sdk, o, false, ctl.signal);
    k = await sdk.createKernel({ ...p.opts, worker: false });
    ctl.signal.throwIfAborted();
    const bootMs = performance.now() - t0;
    attachConsole(k);
    onRunning(k, { distro: o.distro, memoryMiB: k.memoryMiB, cmdline: k.cmdline, startedAt: Date.now(), bootMs, restored: false, persistent: p.persistent, diskNote: p.diskNote, network: p.network });
    set({ phase: "Waiting for the shell…" });
    await orCancelled(k.exec("true", [], { timeout: 60_000 }), ctl.signal);
    set((s) => ({ phase: "", booted: s.booted ? { ...s.booted, readyMs: performance.now() - t0 } : s.booted }));
    await openTerminal();
  } catch (e) {
    const now = useComputer.getState();
    const poweredOff = !!k && (now.status === "stopping" || (now.status === "off" && !now.error)); // while it waited for the shell
    await stopFailed(k);
    if (ctl.signal.aborted || poweredOff) { set({ status: "off", phase: "", booted: null, error: null }); return; }
    set({ status: "error", phase: "", booted: null, error: now.error ?? (e as Error).message });
    throw e;
  } finally { if (bootAbort === ctl) { bootAbort = null; set({ canCancel: false }); } }
}

/** Power off: flush the disks, then stop the kernel. */
export async function shutdown(): Promise<void> {
  const k = vm; if (!k) return;
  set({ status: "stopping", phase: "Flushing the disk…" });
  try { await k.sync({ timeout: 5000 }); } catch { /* nothing to flush */ }
  await k.stop({ reason: "power off" });
}

/** Save the whole machine (memory, devices, open terminals) and stop it; Resume brings it back exactly there. */
export async function suspend(): Promise<SnapshotMeta> {
  const k = vm; const b = useComputer.getState().booted; if (!k || !b) throw new Error("The machine is not running.");
  if (!b.persistent && b.diskNote?.includes("another tab")) throw new Error("This machine's disk lives in memory (the saved disk is open in another tab), so it could not be resumed: close the other tab and boot again to suspend.");
  const sdk = await loadSdk();
  set({ status: "stopping", phase: "Saving the machine…" });
  let meta: SnapshotMeta | null = null;
  try {
    await k.snapshot({
      commit: async (snap: KernelSnapshot, signal: AbortSignal) => {
        // given up after we stored it (a timeout, or the kernel ended): the machine ran on, so the copy is stale
        signal.addEventListener("abort", () => { void idbDel(SNAP_KEY).catch(() => {}); set({ snapshot: null }); }, { once: true });
        const bytes = sdk.encodeSnapshot(snap);
        meta = { savedAt: Date.now(), bytes: bytes.length, distro: b.distro, memoryMiB: b.memoryMiB, persist: b.persistent, network: b.network, sessions: snap.ttys?.length ?? 0 };
        await idbSet(SNAP_KEY, { meta, bytes, titles: Object.fromEntries([...sessions.values()].filter((s) => s.pty?.sessionId).map((s) => [s.pty!.sessionId!, s.title])) });
      },
    });
  } catch (e) { set({ status: "running", phase: "" }); throw e; }
  set({ snapshot: meta });
  return meta!;
}

export async function loadSnapshotMeta(): Promise<SnapshotMeta | null> {
  try { const v = await idbGet<{ meta: SnapshotMeta }>(SNAP_KEY); set({ snapshot: v?.meta ?? null }); return v?.meta ?? null; } catch { return null; }
}
export async function discardSnapshot() { await idbDel(SNAP_KEY).catch(() => {}); set({ snapshot: null }); }

/** Resume the suspended machine (the same disk, devices and terminals). */
export async function resume(): Promise<void> {
  const st = useComputer.getState(); if (st.status === "booting" || st.status === "running") return;
  const saved = await idbGet<{ meta: SnapshotMeta; bytes: Uint8Array; titles?: Record<string, string> }>(SNAP_KEY);
  if (!saved) throw new Error("No suspended machine is saved.");
  const o: BootOptions = { ...st.options, distro: saved.meta.distro, persist: saved.meta.persist, memoryMiB: saved.meta.memoryMiB, wisp: saved.meta.network ? st.options.wisp : "" };
  if (saved.meta.network && !o.wisp.trim()) throw new Error("The machine was suspended with a network: set the Wisp relay again to resume it.");
  set({ status: "booting", phase: "Loading the Linux runtime…", error: null, log: [] });
  const t0 = performance.now(); let k: KernelInstance | null = null;
  try {
    const sdk = await loadSdk();
    const support = useComputer.getState().support ?? await checkSupport();
    if (!support.ok) throw new Error(`This browser cannot run the kernel: ${support.problems.join("; ")}`);
    const p = await prepare(sdk, o, true);
    if (saved.meta.persist && !p.persistent) throw new Error("The disk of the suspended machine is open in another tab.");
    const snap = sdk.decodeSnapshot(saved.bytes);
    k = await sdk.createKernel({ ...p.opts, restore: snap, worker: false });
    attachConsole(k);
    onRunning(k, { distro: o.distro, memoryMiB: k.memoryMiB, cmdline: k.cmdline, startedAt: Date.now(), bootMs: performance.now() - t0, readyMs: performance.now() - t0, restored: true, persistent: p.persistent, diskNote: p.diskNote, network: p.network });
    for (const t of snap.ttys ?? []) {
      try {
        const pty = await k.attach(t, { replay: true });
        const sess = new TermSession(`pty-${pty.pid}-${Date.now().toString(36)}`, saved.titles?.[t.id] ?? `Terminal ${nextTerm++}`, "pty", pty);
        sessions.set(sess.id, sess); void pump(sess, pty.output);
      } catch (e) { hostLog(`[host] a terminal did not come back: ${(e as Error).message}`); }
    }
    syncSessions();
    set({ active: [...sessions.keys()].find((x) => x !== "console") ?? "console" });
    if (sessions.size === 1) await openTerminal();
    await discardSnapshot(); // it is stale as soon as the guest writes its disk again
  } catch (e) {
    await stopFailed(k);
    set({ status: "error", phase: "", booted: null, error: `Could not resume: ${(e as Error).message}` });
    throw e;
  }
}

/** Forget the saved disk: the next boot starts from a fresh one. */
export async function resetDisk(): Promise<void> {
  if (vm) throw new Error("Power the machine off first.");
  await (await loadSdk()).resetDataDisk({ name: DATA_DISK });
  await discardSnapshot();
}

/* ------------------------------------------------------------------ running things */

const need = () => { if (!vm) throw new Error("The machine is not running: boot it first."); return vm; };
const stopped = () => new DOMException("Aborted", "AbortError");
const any = (...s: (AbortSignal | undefined)[]) => AbortSignal.any(s.filter((x): x is AbortSignal => !!x));

/** Run a command on pipes (not in a terminal): its stdout, stderr and exit code. */
export async function execCommand(command: string, o: { user?: string; input?: string | Uint8Array; timeoutMs?: number; signal?: AbortSignal } = {}) {
  const k = need(); const t0 = performance.now();
  const timeoutMs = o.timeoutMs ?? 120_000; const limit = AbortSignal.timeout(timeoutMs);
  const r = await k.exec("sh", ["-c", command], { user: o.user, input: o.input, signal: any(o.signal, limit) }).catch((e: Error) => {
    if (o.signal?.aborted) throw stopped(); // the kernel's own error for an abort does not say which of the two it was
    throw limit.aborted ? new Error(`Stopped after ${Math.round(timeoutMs / 1000)} s: the command had not finished.`) : e;
  });
  return { stdout: r.stdout, stderr: r.stderr, exitCode: r.exitCode, ms: performance.now() - t0 };
}

export async function guestFetch(url: string, signal?: AbortSignal) {
  const k = need(); const t0 = performance.now();
  try {
    const res = await k.fetch(url, { signal: any(signal, AbortSignal.timeout(30_000)) });
    return { status: res.status, body: await res.text(), ms: performance.now() - t0 };
  } catch (e) { throw signal?.aborted ? stopped() : e; }
}

export async function guestConnect(port: number, data: string, signal?: AbortSignal) {
  const k = need(); const t0 = performance.now(); const limit = AbortSignal.timeout(30_000);
  try { return { reply: await orCancelled(exchange(k, port, data), any(signal, limit)), ms: performance.now() - t0 }; }
  catch (e) { throw signal?.aborted ? stopped() : limit.aborted ? new Error("no reply within 30 s") : e; }
}
async function exchange(k: KernelInstance, port: number, data: string): Promise<string> {
  const sock = await k.connect(port);
  const reply = new Response(sock.readable).text();
  await new Response(data).body!.pipeTo(sock.writable); // then EOF (a half-close)
  return reply;
}

export const AI_TITLE = "AI operator";
/** The terminal the AI operator types into (opened on first use, visible like any other). */
export async function aiSession(): Promise<TermSession> {
  const existing = [...sessions.values()].find((s) => s.title === AI_TITLE && useComputer.getState().sessions.find((m) => m.id === s.id)?.alive);
  return existing ?? openTerminal({ title: AI_TITLE, activate: false });
}

/**
 * Type `command` into a terminal and wait for it to finish (markers.ts): its output and exit status.
 * On timeout the command keeps running; the result says so with what it printed so far.
 */
export async function runInTerminal(sess: TermSession, command: string, o: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<{ output: string; exitCode: number | null; timedOut: boolean; ms: number }> {
  if (!command.trim()) throw new Error("Empty command.");
  if (o.signal?.aborted) throw stopped();
  if (sess.unfinished?.ended()) { sess.unfinished.stop(); sess.unfinished = null; }
  // typed now, it would become the input of the program that is still running
  if (sess.unfinished) throw new Error("The previous command is still running in this terminal. Press ctrl+c to stop it, or answer it with type_text, before running another command.");
  const nonce = makeNonce(); const t0 = performance.now();
  let keep = false;
  let wake: (() => void) | null = null;
  const w = sess.watch(() => wake?.());
  try {
    sess.send(wrapCommand(command, nonce));
    const deadline = t0 + (o.timeoutMs ?? 60_000);
    for (;;) {
      const r = hasEndMarker(w.text, nonce) ? parseMarked(w.text, nonce) : null;
      if (r?.state === "done") return { output: clipMiddleText(r.output), exitCode: r.exitCode, timedOut: false, ms: performance.now() - t0 };
      if (o.signal?.aborted) { sess.send("\x03"); throw stopped(); } // Stop also stops what it started
      const left = deadline - performance.now();
      const alive = useComputer.getState().sessions.find((m) => m.id === sess.id)?.alive;
      if (left <= 0 || !alive) {
        if (alive) { keep = true; sess.unfinished = { ended: () => hasEndMarker(w.text, nonce), stop: w.stop }; }
        return { output: clipMiddleText(parseMarked(w.text, nonce).output), exitCode: null, timedOut: left <= 0, ms: performance.now() - t0 };
      }
      await new Promise<void>((res) => { wake = res; setTimeout(res, Math.min(left, 500)); });
    }
  } finally { if (!keep) w.stop(); }
}

/* ------------------------------------------------------------------ screen */

/** The framebuffer as a PNG data URL, or null while no program has /dev/fb0 open. */
export function screenshotPng(): { dataUrl: string; width: number; height: number } | null {
  const f = vm?.frame(); if (!f) return null;
  const c = document.createElement("canvas"); c.width = f.width; c.height = f.height;
  c.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(f.data), f.width, f.height), 0, 0);
  return { dataUrl: c.toDataURL("image/png"), width: f.width, height: f.height };
}

/** A program that draws eight colour bars on /dev/fb0 and keeps it open until stopped (busybox only, no compiler). */
export const PATTERN_SCRIPT = `cat > /tmp/omni-pattern.sh <<'EOF'
#!/bin/sh
# Eight colour bars on the framebuffer (XRGB8888), kept on screen until this script is killed.
set -e
w=$(cut -d, -f1 /sys/class/graphics/fb0/virtual_size); h=$(cut -d, -f2 /sys/class/graphics/fb0/virtual_size)
d=/tmp/omni-pattern; mkdir -p $d; : > $d/row
bw=$((w / 8))
for c in '377 377 377' '000 377 377' '377 377 000' '000 377 000' '377 000 377' '000 000 377' '377 000 000' '040 040 040'; do
  set -- $c; printf "\\\\$1\\\\$2\\\\$3\\\\000" > $d/px
  n=1; while [ $n -lt $bw ]; do cat $d/px $d/px > $d/t; mv $d/t $d/px; n=$((n * 2)); done
  head -c $((bw * 4)) $d/px >> $d/row
done
head -c $((w * 4)) /dev/zero >> $d/row; head -c $((w * 4)) $d/row > $d/r; mv $d/r $d/row
cp $d/row $d/blk; n=1; while [ $n -lt 16 ]; do cat $d/blk $d/blk > $d/t; mv $d/t $d/blk; n=$((n * 2)); done
exec 3>/dev/fb0
i=0; while [ $((i * 16)) -lt $h ]; do cat $d/blk >&3; i=$((i + 1)); done
while :; do sleep 60; done
EOF
chmod +x /tmp/omni-pattern.sh; (/tmp/omni-pattern.sh </dev/null >/dev/null 2>&1 &); echo started`;
export const STOP_PATTERN = "pkill -f '[o]mni-pattern.sh'; echo stopped";

/**
 * Press a key (a name such as "ctrl+c" or "a", markers.ts domCodesFor) on the guest's keyboard device. Only a program
 * that reads /dev/input sees it; false when no program has the keyboard open or the key is unknown.
 */
export async function pressGuestKey(name: string): Promise<boolean> {
  const k = vm; if (!k?.evdev?.keyboardOpen) return false;
  const codes = domCodesFor(name); if (!codes) return false;
  const sdk = await loadSdk();
  const keys = codes.map((c) => sdk.domCodeToLinux(c));
  if (keys.some((x) => x === undefined)) return false;
  for (const x of keys) k.evdev.key(x!, true);
  for (const x of [...keys].reverse()) k.evdev.key(x!, false);
  return true;
}

/* ------------------------------------------------------------------ files */

export interface GuestEntry { name: string; path: string; type: "dir" | "file" | "link" | "other"; size: number }
const STAT_SH = `cd -- "$1" 2>/dev/null || { echo "cannot open $1" >&2; exit 2; }; for f in .* *; do [ "$f" = . ] || [ "$f" = .. ] || [ ! -e "$f" -a ! -L "$f" ] || stat -c '%F|%s|%n' -- "$f"; done`;
export async function listDir(dir: string): Promise<GuestEntry[]> {
  const k = need();
  const r = await k.exec("sh", ["-c", STAT_SH, "sh", dir], { signal: AbortSignal.timeout(30_000) });
  if (r.exitCode !== 0) throw new Error(r.stderr.trim() || `ls ${dir} failed (${r.exitCode})`);
  return r.stdout.split("\n").filter(Boolean).map((l) => {
    const [kind = "", size = "0", ...rest] = l.split("|"); const name = rest.join("|");
    const type = kind.includes("directory") ? "dir" : kind.includes("symbolic") ? "link" : kind.includes("regular") ? "file" : "other";
    return { name, path: `${dir.replace(/\/$/, "")}/${name}`, type, size: Number(size) || 0 } as GuestEntry;
  }).sort((a, b) => (a.type === "dir") === (b.type === "dir") ? a.name.localeCompare(b.name) : a.type === "dir" ? -1 : 1);
}

export const MAX_UPLOAD = 64 * 1024 * 1024;
export async function uploadFile(dir: string, name: string, bytes: Uint8Array): Promise<string> {
  const k = need();
  if (bytes.length > MAX_UPLOAD) throw new Error(`${name} is larger than ${MAX_UPLOAD / 1048576} MB.`);
  const safe = name.replace(/[/\0]/g, "_");
  const path = `${dir.replace(/\/$/, "")}/${safe}`;
  const r = await k.exec("sh", ["-c", 'mkdir -p -- "$(dirname -- "$1")" && cat > "$1" && wc -c < "$1"', "sh", path], { input: bytes, signal: AbortSignal.timeout(120_000) });
  if (r.exitCode !== 0 || Number(r.stdout.trim()) !== bytes.length) throw new Error(r.stderr.trim() || `Writing ${path} failed (${r.exitCode}; ${r.stdout.trim()} of ${bytes.length} bytes).`);
  return path;
}

export async function downloadGuestFile(path: string): Promise<Uint8Array> {
  const k = need();
  const r = await k.exec("cat", ["--", path], { encoding: "buffer", signal: AbortSignal.timeout(120_000), maxBuffer: MAX_UPLOAD });
  if (r.exitCode !== 0) throw new Error(new TextDecoder().decode(r.stderr).trim() || `cat ${path} failed`);
  return r.stdout;
}

export const homeDir = () => (useComputer.getState().booted?.distro === "base" ? "/root" : "/home/user");
