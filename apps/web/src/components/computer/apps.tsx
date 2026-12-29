/**
 * The windows of Computer use: Machine (power and boot choice), Terminal (tabs, one pty each), Screen (the framebuffer
 * with keyboard, mouse and touch), Files, System, AI operator, Testing recipes and About (licences).
 */
import { ConfirmDialog, type Confirmation } from "@/components/workspace/ConfirmDialog";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { ArrowUp, Camera, Download, File, Folder, FolderOpen, Link2, Pause, Play, Plus, Power, RefreshCw, RotateCcw, Square, StopCircle, Upload, X } from "lucide-react";
import "@xterm/xterm/css/xterm.css";
import { modelKey } from "@omniforge/core";
import { publicLink } from "@/lib/assets";
import { useApp } from "@/lib/store";
import { useKept } from "@/lib/kept";
import { stopRun, useRunByScope, type RunStep } from "@/lib/runs";
import { downloadBlob } from "@/components/preview/LivePreview";
import { ExportMenu } from "@/components/ui/ExportMenu";
import { Select } from "@/components/ui/overlay";
import { Badge, Button, Input, Progress, StatusDot, Textarea } from "@/components/ui/primitives";
import { cn } from "@/lib/utils";
import { DISTROS, MEMORY_OPTIONS, UNKERNEL_SOURCE, UNKERNEL_VERSION, type DistroId } from "@/lib/computer/distros";
import {
  boot, cancelBoot, checkDebian, checkSupport, closeTerminal, discardSnapshot, downloadGuestFile, getSession, homeDir, listDir, loadSdk, loadSnapshotMeta, machine, openTerminal,
  PATTERN_SCRIPT, resetDisk, resume, setActive, setOptions, shutdown, STOP_PATTERN, suspend, uploadFile, useComputer, execCommand, screenshotPng, type GuestEntry,
} from "@/lib/computer/machine";
import { DEFAULT_MAX_STEPS, LAST_OPERATOR_KEY, MAX_STEPS_LIMIT, OPERATOR_SCOPE, operatorModels, REPORTS_KEY, RECIPE_SCOPE, runRecipeTracked, startOperator, type OperatorResult } from "@/lib/computer/operator";
import { RECIPES, reportJson, reportMarkdown, type RecipeReport, type StepReport } from "@/lib/computer/recipes";

const fmtMs = (ms?: number) => (ms === undefined ? "—" : ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(2)} s`);
const fmtBytes = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const running = () => useComputer.getState().status === "running";
const fail = (e: unknown) => { if ((e as Error).name !== "AbortError") toast.error((e as Error).message); }; // you pressed Stop

function NotRunning({ what }: { what: string }) {
  return <p className="p-4 text-[13px] text-muted">{what} needs the machine: boot it in the <strong className="text-fg">Machine</strong> window.</p>;
}

/* ------------------------------------------------------------------ Machine */

export function MachineApp() {
  const st = useComputer();
  const { options: o, support, booted, debian } = st;
  const busy = st.status === "booting" || st.status === "stopping";
  const on = st.status === "running";
  useEffect(() => { const s = useComputer.getState().support; if (!s || s.loadFailed) void checkSupport(); void loadSnapshotMeta(); }, []);
  const [probing, setProbing] = useState(false); const [confirming, setConfirming] = useState<Confirmation | null>(null);
  // Debian is read through a proxy: whether it answers here is checked when you pick it, not on every visit
  const distroOk = (id: DistroId) => id !== "debian" || debian.ok || !debian.checked;
  const pickDistro = (id: DistroId) => {
    setOptions({ distro: id });
    if (id === "debian" && !debian.checked) { setProbing(true); void checkDebian().then((r) => { if (!r.ok) setOptions({ distro: "base" }); }).finally(() => setProbing(false)); }
  };

  return (
    <div className="space-y-4 p-4 text-[13px]">
      <div className="flex flex-wrap items-center gap-2" role="status" aria-live="polite">
        <StatusDot tone={on ? "ok" : st.status === "error" ? "bad" : busy ? "warn" : "idle"} pulse={busy} />
        <span className="font-medium" data-testid="machine-status">{on ? "Running" : st.status === "booting" ? "Booting" : st.status === "stopping" ? "Stopping" : st.status === "error" ? "Failed" : "Off"}</span>
        {st.phase && <span className="text-muted">{st.phase}</span>}
      </div>
      {st.status === "booting" && st.canCancel && <Button size="xs" icon={<X className="size-3.5" />} onClick={cancelBoot}>Cancel boot</Button>}
      {st.error && <p role="alert" className="rounded-lg border border-bad/30 bg-bad/10 px-3 py-2 text-bad">{st.error}</p>}

      <SupportPanel />
      <ConfirmDialog ask={confirming} onClose={() => setConfirming(null)} />

      {!on && (
        <fieldset disabled={busy} className="space-y-3">
          <legend className="sr-only">Boot options</legend>
          <div role="radiogroup" aria-label="System to boot" className="grid gap-2 sm:grid-cols-3">
            {(Object.keys(DISTROS) as DistroId[]).map((id) => {
              const d = DISTROS[id]; const ok = distroOk(id);
              return (
                <button key={id} type="button" role="radio" aria-checked={o.distro === id} disabled={!ok} onClick={() => pickDistro(id)}
                  className={cn("rounded-lg border p-3 text-left transition disabled:cursor-not-allowed disabled:opacity-60", o.distro === id ? "border-accent bg-accent-soft" : "border-line hover:border-line-strong")}>
                  <span className="block font-medium text-fg">{d.label}{id === "base" && <span className="text-muted"> (default)</span>}</span>
                  <span className="mt-1 block text-[12px] text-muted">{d.detail}</span>
                  {id === "debian" && !debian.ok && <span className="mt-1 block text-[12px] text-warn">{debian.checked ? `Unavailable: ${debian.reason}` : probing ? "Checking the proxy…" : "Needs this app\u2019s range proxy: checked when you pick it."}</span>}
                </button>
              );
            })}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block space-y-1.5"><span className="text-xs font-medium text-muted">Memory</span>
              <Select label="Memory" value={String(o.memoryMiB)} onValueChange={(v) => setOptions({ memoryMiB: Number(v) })} options={MEMORY_OPTIONS.map((m) => ({ value: String(m), label: `${m} MiB` }))} />
            </label>
            <label className="block space-y-1.5"><span className="text-xs font-medium text-muted">Network (optional Wisp relay, wss://…)</span>
              <Input value={o.wisp} onChange={(e) => setOptions({ wisp: e.target.value })} placeholder="none: the machine is offline" spellCheck={false} />
            </label>
          </div>
          <label className="flex items-start gap-2">
            <input type="checkbox" className="mt-0.5" checked={o.persist} onChange={(e) => setOptions({ persist: e.target.checked })} />
            <span>Keep the disk (<code>/data</code>, 4 GB, saved in this browser's IndexedDB) across power-offs and reloads</span>
          </label>
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" icon={<Power className="size-4" />} loading={st.status === "booting" || probing} disabled={support?.ok === false || !distroOk(o.distro) || (o.distro === "debian" && !debian.ok)} onClick={() => void boot().catch(fail)}>Boot {DISTROS[o.distro].label}</Button>
            {st.snapshot && <Button icon={<Play className="size-4" />} onClick={() => void resume().catch(fail)}>Resume suspended machine</Button>}
            {st.snapshot && <Button variant="ghost" icon={<X className="size-4" />} onClick={() => void discardSnapshot()}>Discard it</Button>}
            <Button variant="ghost" icon={<RotateCcw className="size-4" />} onClick={() => setConfirming({ title: "Erase the saved disk?", body: "Everything in /data is deleted. The next boot starts from a fresh one.", action: "Erase", run: () => void resetDisk().then(() => toast.success("The disk was reset.")).catch(fail) })}>Reset disk</Button>
          </div>
          {st.snapshot && <p className="text-[12px] text-muted">Suspended {new Date(st.snapshot.savedAt).toLocaleString()}: {DISTROS[st.snapshot.distro].label}, {st.snapshot.memoryMiB} MiB, {st.snapshot.sessions} terminal(s), {fmtBytes(st.snapshot.bytes)}.</p>}
        </fieldset>
      )}

      {on && booted && (
        <div className="space-y-3">
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-4">
            <div><dt className="text-[11px] uppercase tracking-wider text-faint">System</dt><dd className="font-medium">{DISTROS[booted.distro].label}</dd></div>
            <div><dt className="text-[11px] uppercase tracking-wider text-faint">{booted.restored ? "Resumed in" : "Boot"}</dt><dd className="font-medium tabular-nums" data-testid="boot-time">{fmtMs(booted.bootMs)}</dd></div>
            <div><dt className="text-[11px] uppercase tracking-wider text-faint">Shell ready</dt><dd className="font-medium tabular-nums">{fmtMs(booted.readyMs)}</dd></div>
            <div><dt className="text-[11px] uppercase tracking-wider text-faint">Memory</dt><dd className="font-medium">{booted.memoryMiB} MiB</dd></div>
          </dl>
          <p className="text-[12px] text-muted">Disk: {booted.persistent ? "kept in this browser (/data)" : "in memory only"}{booted.diskNote ? `: ${booted.diskNote}` : ""} · Network: {booted.network ? "via your Wisp relay" : "offline"}</p>
          {booted.persistent && st.savedOnLeave ? <p className="text-[12px] text-muted" data-testid="disk-saved">Disk saved when you left this tab, at {new Date(st.savedOnLeave).toLocaleTimeString()}.</p> : null}
          <div className="flex flex-wrap gap-2">
            <Button icon={<Pause className="size-4" />} disabled={busy} onClick={() => void suspend().then((m) => toast.success(`Suspended (${fmtBytes(m.bytes)}). Resume brings it back.`)).catch(fail)}>Suspend (save state)</Button>
            <Button variant="danger" icon={<Power className="size-4" />} disabled={busy} onClick={() => void shutdown().catch(fail)}>Power off</Button>
          </div>
        </div>
      )}
      {st.log.length > 0 && (
        <details className="text-[12px]"><summary className="cursor-pointer text-muted">Host log ({st.log.length})</summary><pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap rounded-lg bg-bg p-2 font-mono text-[11px] text-muted">{st.log.join("\n")}</pre></details>
      )}
    </div>
  );
}

function SupportPanel() {
  const s = useComputer((x) => x.support);
  if (!s) return <p className="text-muted" role="status">Checking whether this browser can run the kernel…</p>;
  if (s.ok) return <p className="text-[12px] text-muted" data-testid="support">Browser support: <span className="text-ok">ready</span> (WebAssembly, BigInt, JSPI{s.memory64 ? ", memory64" : ""}).</p>;
  if (s.loadFailed) return (
    <div role="alert" data-testid="support" className="flex flex-wrap items-center gap-2 rounded-lg border border-warn/30 bg-warn/10 px-3 py-2 text-warn">
      <p className="min-w-0 flex-1">{s.problems.join("; ")}</p>
      <Button size="xs" icon={<RefreshCw className="size-3.5" />} onClick={() => void checkSupport()}>Try again</Button>
    </div>
  );
  const tauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
  return (
    <div role="alert" data-testid="support" className="space-y-1.5 rounded-lg border border-warn/30 bg-warn/10 px-3 py-2 text-warn">
      <p className="font-medium">This browser cannot run the Linux kernel.</p>
      <ul className="list-disc pl-5">{s.problems.map((p) => <li key={p}>{p}</li>)}</ul>
      {!s.jspi && <p className="text-[12px]">The kernel blocks on host I/O through JavaScript Promise Integration (JSPI), a WebAssembly feature. Chromium-based browsers ship it (Chrome and Edge 137 and later); engines without it cannot boot the machine, and nothing here pretends otherwise.{tauri ? " The desktop app shows pages in the system web view; if it lacks JSPI, open the hosted app in Chrome or Edge to use Computer use." : ""}</p>}
    </div>
  );
}

/* ------------------------------------------------------------------ Terminal */

export function TerminalApp() {
  const { status, sessions, active } = useComputer();
  const host = useRef<HTMLDivElement>(null);
  const sess = getSession(active);
  useEffect(() => {
    const h = host.current; if (!h || !sess) return;
    sess.mount(h);
    const ro = new ResizeObserver(() => sess.fit()); ro.observe(h);
    sess.term.focus();
    return () => { ro.disconnect(); sess.unmount(); };
  }, [sess]);
  if (status !== "running") return <NotRunning what="The terminal" />;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-1 border-b border-line px-2 py-1">
        <div role="tablist" aria-label="Terminals" className="flex min-w-0 items-center gap-1 overflow-x-auto">
          {sessions.map((m) => (
            <button key={m.id} role="tab" aria-selected={m.id === active} onClick={() => setActive(m.id)}
              onKeyDown={(e) => { if (e.key === "Delete" && m.kind === "pty") { e.preventDefault(); void closeTerminal(m.id); } }}
              title={m.kind === "pty" ? `${m.title}: Delete key or × closes this session` : "The kernel console (hvc0)"}
              className={cn("flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[12px]", m.id === active ? "bg-overlay text-fg" : "text-muted hover:text-fg", !m.alive && "line-through")}>
              {m.title}{m.ai ? " ·AI" : ""}
              {m.kind === "pty" && <span aria-hidden onClick={(e) => { e.stopPropagation(); void closeTerminal(m.id); }} className="rounded px-0.5 text-faint hover:text-fg"><X className="size-3" /></span>}
            </button>
          ))}
        </div>
        <Button size="icon-sm" variant="ghost" aria-label="New terminal" title="New terminal (its own shell session)" onClick={() => void openTerminal().catch(fail)}><Plus className="size-3.5" /></Button>
        {sess && <Button size="icon-sm" variant="ghost" aria-label="Save terminal text to a file" title="Save this terminal's text (screen and scrollback) to a file" onClick={() => downloadBlob(`${sess.title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.txt`, sess.fullText(), "text/plain")}><Download className="size-3.5" /></Button>}
        {active && active !== "console" && <Button size="icon-sm" variant="ghost" aria-label="Close this terminal" onClick={() => void closeTerminal(active)}><X className="size-3.5" /></Button>}
      </div>
      <div ref={host} data-testid="terminal" className="min-h-0 flex-1 bg-[#0b0d12] p-1" />
    </div>
  );
}

/* ------------------------------------------------------------------ Screen */

export function ScreenApp() {
  const { status, display, input } = useComputer();
  const canvas = useRef<HTMLCanvasElement>(null);
  const [pattern, setPattern] = useState(false);
  const [fps, setFps] = useState(0);
  const sdk = useRef<Awaited<ReturnType<typeof loadSdk>> | null>(null);
  useEffect(() => { void loadSdk().then((s) => { sdk.current = s; }); }, []);

  useEffect(() => {
    if (status !== "running") return;
    let raf = 0; let last = 0; let frames = 0; let tick = performance.now();
    const draw = (t: number) => {
      raf = requestAnimationFrame(draw);
      if (t - last < 66) return; last = t; // ~15 frames a second is plenty for a terminal-era screen
      const f = machine()?.frame(); const c = canvas.current; if (!f || !c) return;
      if (c.width !== f.width || c.height !== f.height) { c.width = f.width; c.height = f.height; }
      c.getContext("2d")!.putImageData(new ImageData(f.data as Uint8ClampedArray<ArrayBuffer>, f.width, f.height), 0, 0);
      frames++; if (t - tick > 1000) { setFps(frames); frames = 0; tick = t; }
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [status]);

  if (status !== "running") return <NotRunning what="The screen" />;
  const ev = () => machine()?.evdev;
  const key = (e: React.KeyboardEvent, down: boolean) => {
    const code = sdk.current?.domCodeToLinux(e.code); if (code === undefined || !ev()?.keyboardOpen) return;
    e.preventDefault(); ev()!.key(code, down);
  };
  const pos = (e: React.PointerEvent) => { const r = e.currentTarget.getBoundingClientRect(); return { x: Math.round(((e.clientX - r.left) / r.width) * 32767), y: Math.round(((e.clientY - r.top) / r.height) * 32767) }; };
  const move = (e: React.PointerEvent) => { const v = ev(); if (!v) return; if (v.tabletOpen) { const p = pos(e); v.moveTo(p.x, p.y); } else if (v.mouseOpen) v.move(e.movementX, e.movementY); };
  const button = (e: React.PointerEvent, down: boolean) => {
    const v = ev(); const b = sdk.current?.domButtonToLinux(e.button); if (!v || b === undefined) return;
    if (down) e.currentTarget.setPointerCapture(e.pointerId);
    if (v.tabletOpen) { const p = pos(e); v.moveTo(p.x, p.y); v.tabletButton(b, down); } else if (v.mouseOpen) v.button(b, down);
  };
  const togglePattern = async () => {
    try { await execCommand(pattern ? STOP_PATTERN : PATTERN_SCRIPT, { timeoutMs: 30_000 }); setPattern(!pattern); } catch (e) { fail(e); }
  };
  const shot = () => { const s = screenshotPng(); if (!s) { toast.error("Nothing is on the screen: no program has /dev/fb0 open."); return; } const b64 = atob(s.dataUrl.slice(s.dataUrl.indexOf(",") + 1)); downloadBlob(`screen-${Date.now()}.png`, Uint8Array.from(b64, (c) => c.charCodeAt(0)), "image/png"); };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-2 py-1.5 text-[12px]">
        <Button size="xs" variant="ghost" icon={pattern ? <Square className="size-3.5" /> : <Play className="size-3.5" />} onClick={() => void togglePattern()}>{pattern ? "Stop test pattern" : "Draw test pattern"}</Button>
        <Button size="xs" variant="ghost" icon={<Camera className="size-3.5" />} onClick={shot}>Screenshot (PNG)</Button>
        <span className="text-muted">{display ? `${display.width}×${display.height} · ${fps} fps` : "no program is drawing"}</span>
        <span className="text-muted">input: {[input.keyboard && "keyboard", input.mouse && "mouse", input.tablet && "touch/tablet"].filter(Boolean).join(", ") || "no program is reading it"}</span>
      </div>
      <div className="grid min-h-0 flex-1 place-items-center overflow-hidden bg-black p-2">
        <canvas ref={canvas} width={640} height={480} tabIndex={0} aria-label="Machine screen (/dev/fb0): click to focus, then type"
          className="max-h-full max-w-full touch-none bg-black outline-none [image-rendering:pixelated] focus-visible:ring-2 focus-visible:ring-accent"
          onKeyDown={(e) => key(e, true)} onKeyUp={(e) => key(e, false)} onBlur={() => machine()?.evdev?.releaseAll()}
          onPointerMove={move} onPointerDown={(e) => { e.currentTarget.focus(); button(e, true); }} onPointerUp={(e) => button(e, false)} onPointerCancel={() => ev()?.releaseAll()}
          onWheel={(e) => { ev()?.wheel(e.deltaY > 0 ? -1 : 1); }} onContextMenu={(e) => e.preventDefault()} />
      </div>
      {!display && <p className="shrink-0 px-3 py-2 text-[12px] text-muted">The screen shows <code>/dev/fb0</code> while a program draws on it (try the test pattern, or <code>fbsplash</code>). Keys, mouse and touch go to programs that read <code>/dev/input</code>.</p>}
    </div>
  );
}

/* ------------------------------------------------------------------ Files */

export function FilesApp() {
  const status = useComputer((s) => s.status);
  const [dir, setDir] = useKept("computer.files.dir", "");
  const [entries, setEntries] = useState<GuestEntry[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pick = useRef<HTMLInputElement>(null);
  const cwd = dir || homeDir();
  const load = async (d = cwd) => { setBusy(true); setErr(null); try { setEntries(await listDir(d)); setDir(d); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); } };
  useEffect(() => { if (status === "running") void load(); else setEntries(null); }, [status]); // eslint-disable-line react-hooks/exhaustive-deps
  if (status !== "running") return <NotRunning what="Files" />;
  const upload = async (files: FileList | File[]) => {
    setBusy(true);
    try { for (const f of Array.from(files)) { const p = await uploadFile(cwd, f.name, new Uint8Array(await f.arrayBuffer())); toast.success(`Uploaded ${p}`); } await load(); }
    catch (e) { fail(e); } finally { setBusy(false); }
  };
  const up = cwd === "/" ? "/" : cwd.replace(/\/[^/]+\/?$/, "") || "/";
  return (
    <div className="flex h-full min-h-0 flex-col text-[13px]" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); if (e.dataTransfer.files.length) void upload(e.dataTransfer.files); }}>
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-line px-2 py-1.5">
        <Button size="icon-sm" variant="ghost" aria-label="Up one folder" onClick={() => void load(up)}><ArrowUp className="size-3.5" /></Button>
        <form className="min-w-0 flex-1" onSubmit={(e) => { e.preventDefault(); void load(String(new FormData(e.currentTarget).get("path") || "/")); }}>
          <Input key={cwd} name="path" defaultValue={cwd} aria-label="Folder on the machine" className="h-7 font-mono text-[12px]" spellCheck={false} />
        </form>
        <Button size="icon-sm" variant="ghost" aria-label="Refresh" onClick={() => void load()}><RefreshCw className={cn("size-3.5", busy && "animate-spin")} /></Button>
        <Button size="xs" icon={<Upload className="size-3.5" />} onClick={() => pick.current?.click()}>Upload</Button>
        <input ref={pick} type="file" multiple hidden aria-label="Files to upload" onChange={(e) => { if (e.target.files?.length) void upload(e.target.files); e.target.value = ""; }} />
      </div>
      {err && <p role="alert" className="px-3 py-2 text-bad">{err}</p>}
      <ul className="min-h-0 flex-1 overflow-auto p-1" aria-label={`Contents of ${cwd}`}>
        {entries?.length === 0 && <li className="p-3 text-muted">Empty folder. Drop files here to upload them.</li>}
        {entries?.map((f) => (
          <li key={f.path} className="flex items-center gap-2 rounded-md px-2 py-1 hover:bg-overlay">
            {f.type === "dir" ? <Folder className="size-4 shrink-0 text-accent" /> : f.type === "link" ? <Link2 className="size-4 shrink-0 text-muted" /> : <File className="size-4 shrink-0 text-muted" />}
            {f.type === "dir" || f.type === "link"
              ? <button className="min-w-0 flex-1 truncate text-left font-mono text-[12px] hover:underline" onClick={() => void load(f.path)}>{f.name}</button>
              : <span className="min-w-0 flex-1 truncate font-mono text-[12px]">{f.name}</span>}
            {f.type === "file" && <span className="shrink-0 tabular-nums text-[11px] text-faint">{fmtBytes(f.size)}</span>}
            {f.type === "file" && <Button size="icon-sm" variant="ghost" aria-label={`Download ${f.name}`} onClick={() => void downloadGuestFile(f.path).then((b) => downloadBlob(f.name, b as Uint8Array<ArrayBuffer>, "application/octet-stream")).catch(fail)}><Download className="size-3.5" /></Button>}
          </li>
        ))}
      </ul>
      <p className="shrink-0 border-t border-line px-3 py-1.5 text-[11px] text-faint">Drop files here or use Upload to copy them into <code>{cwd}</code>. {useComputer.getState().booted?.persistent ? "Files under /data are kept." : ""}</p>
    </div>
  );
}

/* ------------------------------------------------------------------ System */

export function SystemApp() {
  const { status, booted, support, display } = useComputer();
  const [stats, setStats] = useState<ReturnType<NonNullable<ReturnType<typeof machine>>["stats"]> | null>(null);
  const [facts, setFacts] = useState<string>("");
  useEffect(() => {
    if (status !== "running") { setStats(null); return; }
    const tick = () => { try { setStats(machine()?.stats() ?? null); } catch { /* stopping */ } };
    tick(); const t = setInterval(tick, 2000);
    void execCommand("uname -a; echo; free -m 2>/dev/null || head -3 /proc/meminfo; echo; nproc; df -h / /data 2>/dev/null", { timeoutMs: 20_000 }).then((r) => setFacts(r.stdout.trim())).catch(() => {});
    return () => clearInterval(t);
  }, [status]);
  return (
    <div className="space-y-3 p-4 text-[13px]">
      {status !== "running" && <NotRunning what="Live system information" />}
      {booted && stats && (
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3">
          <Fact k="CPUs" v={String(stats.cpus)} />
          <Fact k="Memory" v={`${booted.memoryMiB} MiB`} />
          <Fact k="Uptime" v={fmtMs(stats.uptimeMs)} />
          <Fact k="Kernel compile" v={fmtMs(stats.compileMs)} />
          <Fact k="Boot" v={fmtMs(booted.bootMs)} />
          <Fact k="Display" v={display ? `${display.width}×${display.height}` : "idle"} />
        </dl>
      )}
      {booted && <p className="break-all font-mono text-[11px] text-muted">cmdline: {booted.cmdline}</p>}
      {facts && <pre className="max-h-56 overflow-auto whitespace-pre-wrap rounded-lg bg-bg p-2 font-mono text-[11px]">{facts}</pre>}
      <div className="text-[12px] text-muted">
        <p>Browser support: {support ? (support.ok ? "ready" : `not supported: ${support.problems.join("; ")}`) : "checking…"}</p>
        {support && <p>JSPI {support.jspi ? "yes" : "no"} · memory64 {support.memory64 ? "yes" : "no"} · {navigator.hardwareConcurrency ?? "?"} host threads</p>}
        <p>Runtime: unkernel {UNKERNEL_VERSION} (Linux compiled to WebAssembly; aarch64 guest)</p>
      </div>
    </div>
  );
}
const Fact = ({ k, v }: { k: string; v: string }) => <div><dt className="text-[11px] uppercase tracking-wider text-faint">{k}</dt><dd className="font-medium tabular-nums">{v}</dd></div>;

/* ------------------------------------------------------------------ AI operator */

function StepList({ steps, live }: { steps: RunStep[]; live?: boolean }) {
  return (
    <ol className="space-y-2" aria-label="Operator steps">
      {steps.map((s, i) => (
        <li key={s.id} className="rounded-lg border border-line bg-bg" data-testid="operator-step">
          <div className="flex items-center gap-2 px-2.5 py-1.5">
            <StatusDot tone={s.status === "ok" ? "ok" : s.status === "failed" ? "bad" : "warn"} pulse={s.status === "running"} />
            <span className="min-w-0 flex-1 truncate font-mono text-[12px]">{i + 1}. {s.label}</span>
          </div>
          {s.output && <pre className={cn("overflow-auto whitespace-pre-wrap border-t border-line px-2.5 py-1.5 font-mono text-[11px] text-muted", live || i === steps.length - 1 ? "max-h-64" : "max-h-28")}>{s.output}</pre>}
        </li>
      ))}
    </ol>
  );
}

export function OperatorApp() {
  const { models, settings } = useApp();
  const status = useComputer((s) => s.status);
  const usable = useMemo(() => operatorModels(models, settings.localOnly), [models, settings.localOnly]);
  const [modelId, setModelId] = useKept("computer.operator.model", "");
  const [goal, setGoal] = useKept("computer.operator.goal", "Check which shell and BusyBox version this machine has, create /tmp/hello.sh that prints a greeting, run it and report its output.");
  const [maxSteps, setMaxSteps] = useKept("computer.operator.maxSteps", DEFAULT_MAX_STEPS);
  const [last] = useKept<OperatorResult | null>(LAST_OPERATOR_KEY, null);
  const run = useRunByScope(OPERATOR_SCOPE);
  useEffect(() => { if (!usable.some((m) => modelKey(m) === modelId) && usable[0]) setModelId(modelKey(usable[0])); }, [usable, modelId, setModelId]);
  const model = usable.find((m) => modelKey(m) === modelId);
  const go = () => { if (!model) { toast.error("Connect a tool-calling model first (AI Studio → Providers)."); return; } try { startOperator({ goal, model, maxSteps }); } catch (e) { fail(e); } };

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 overflow-auto p-4 text-[13px]">
      {!usable.length && <p role="status" className="rounded-lg border border-warn/30 bg-warn/10 px-3 py-2 text-warn">The operator needs a model that can call tools, the same ones AI Chat uses: connect one in AI Studio{settings.localOnly ? " (local-only mode is on: start a local tool-calling model)" : ""}.</p>}
      <div className="grid gap-2 sm:grid-cols-[1fr_auto]">
        <Select label="Operator model" value={modelId} onValueChange={setModelId} options={usable.map((m) => ({ value: modelKey(m), label: m.name ?? m.id, hint: `${m.local ? "local" : m.provider}${m.capabilities.includes("vision") ? " · sees screenshots" : ""}` }))} placeholder="No tool-calling model" />
        <label className="flex items-center gap-2 text-[12px] text-muted">Step limit
          <Input type="number" min={1} max={MAX_STEPS_LIMIT} value={maxSteps} onChange={(e) => setMaxSteps(Math.max(1, Math.min(MAX_STEPS_LIMIT, Number(e.target.value) || 1)))} className="h-9 w-20" />
        </label>
      </div>
      <Textarea aria-label="Task for the AI operator" value={goal} onChange={(e) => setGoal(e.target.value)} rows={3} placeholder="What should the AI do on the machine?" />
      <div className="flex flex-wrap items-center gap-2">
        {run
          ? <Button variant="danger" icon={<StopCircle className="size-4" />} onClick={() => stopRun(run.id)}>Stop operator</Button>
          : <Button variant="primary" icon={<Play className="size-4" />} disabled={status !== "running" || !goal.trim() || !model} onClick={go}>Run operator</Button>}
        {status !== "running" && <span className="text-muted">Boot the machine first.</span>}
        {run && <span className="flex items-center gap-1.5 text-muted"><StatusDot tone="warn" pulse /> running · {run.steps.length} step(s) · keeps going if you leave this page</span>}
      </div>
      {run && <><StepList steps={run.steps} live />{run.text && <p className="whitespace-pre-wrap rounded-lg bg-bg p-2">{run.text}</p>}</>}
      {!run && last && (
        <div className="space-y-2" data-testid="operator-result">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={last.status === "done" ? "ok" : last.status === "stopped" ? "warn" : "bad"}>{last.status}</Badge>
            <span className="text-muted">{last.model} · {last.steps.length} step(s){last.detail ? ` · ${last.detail}` : ""}</span>
          </div>
          <StepList steps={last.steps} />
          {last.text && <p className="whitespace-pre-wrap rounded-lg bg-bg p-2">{last.text}</p>}
        </div>
      )}
      <p className="text-[11px] text-faint">Tools: run_command, type_text, press_key, screenshot, read_file, write_file. The AI types into its own “AI operator” terminal tab, so you can watch it. Every step is in History.</p>
    </div>
  );
}

/* ------------------------------------------------------------------ Recipes */

const statusTone = (s: RecipeReport["status"] | StepReport["status"]) => (s === "pass" ? "ok" : s === "skipped" ? "warn" : "bad") as "ok" | "warn" | "bad";

export function RecipesApp() {
  const status = useComputer((s) => s.status);
  const booted = useComputer((s) => s.booted);
  const [sel, setSel] = useKept("computer.recipes.sel", RECIPES[0]!.id);
  const [params, setParams] = useKept<Record<string, Record<string, string>>>("computer.recipes.params", {});
  const [reports, setReports] = useKept<RecipeReport[]>(REPORTS_KEY, []);
  const [all, setAll] = useState<{ done: number; total: number } | null>(null);
  const live = useRunByScope(`${RECIPE_SCOPE}:${sel}`);
  const r = RECIPES.find((x) => x.id === sel) ?? RECIPES[0]!;
  const p = params[r.id] ?? {};
  const machineName = booted ? `${DISTROS[booted.distro].label}, ${booted.memoryMiB} MiB, unkernel ${UNKERNEL_VERSION}` : undefined;
  const runOne = async () => { try { await runRecipeTracked(r, p); } catch (e) { fail(e); } };
  const runAll = async () => {
    setAll({ done: 0, total: RECIPES.length });
    try { for (const [i, x] of RECIPES.entries()) { if (!running()) break; await runRecipeTracked(x, params[x.id] ?? {}); setAll({ done: i + 1, total: RECIPES.length }); } }
    catch (e) { fail(e); } finally { setAll(null); }
  };
  return (
    <div className="flex h-full min-h-0 flex-col gap-3 overflow-auto p-4 text-[13px]">
      <div className="grid gap-2 sm:grid-cols-[1fr_auto_auto]">
        <Select label="Recipe" value={r.id} onValueChange={setSel} options={RECIPES.map((x) => ({ value: x.id, label: x.title }))} />
        <Button variant="primary" icon={<Play className="size-4" />} loading={!!live} disabled={status !== "running" || !!all} onClick={() => void runOne()}>Run recipe</Button>
        <Button icon={<Play className="size-4" />} disabled={status !== "running" || !!all || !!live} onClick={() => void runAll()}>{all ? `Running ${all.done}/${all.total}` : "Run all"}</Button>
      </div>
      {all && <Progress value={all.done / all.total} />}
      <p className="text-muted">{r.summary}</p>
      {r.params.map((x) => (
        <label key={x.id} className="block space-y-1"><span className="text-xs font-medium text-muted">{x.label}</span>
          {x.multiline
            ? <Textarea rows={4} className="font-mono text-[12px]" value={p[x.id] ?? x.default} onChange={(e) => setParams((o) => ({ ...o, [r.id]: { ...p, [x.id]: e.target.value } }))} spellCheck={false} />
            : <Input className="font-mono text-[12px]" value={p[x.id] ?? x.default} onChange={(e) => setParams((o) => ({ ...o, [r.id]: { ...p, [x.id]: e.target.value } }))} spellCheck={false} />}
          {x.hint && <span className="block text-[11px] text-faint">{x.hint}</span>}
        </label>
      ))}
      {status !== "running" && <p className="text-muted">Boot the machine to run recipes. They run without AI: fixed commands, checked by assertions.</p>}
      {live && <p role="status" className="flex items-center gap-1.5 text-muted"><StatusDot tone="warn" pulse /> Running {live.steps.length} step(s) done</p>}
      {reports.length > 0 && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-semibold">Reports</h3>
            <span className="text-muted">{reports.filter((x) => x.status === "pass").length} pass · {reports.filter((x) => x.status === "fail").length} fail · {reports.filter((x) => x.status === "skipped").length} skipped</span>
            <span className="flex-1" />
            <ExportMenu what="Computer use test report" options={[
              { label: "Markdown report", hint: ".md", build: () => ({ name: "computer-use-report.md", data: reportMarkdown(reports, { machine: machineName }), type: "text/markdown" }) },
              { label: "JSON report", hint: ".json", build: () => ({ name: "computer-use-report.json", data: reportJson(reports, { machine: machineName }), type: "application/json" }) },
            ]} />
            <Button size="xs" variant="ghost" onClick={() => setReports([])}>Clear</Button>
          </div>
          {reports.map((rep, i) => (
            <details key={`${rep.startedAt}-${i}`} open={i === 0} className="rounded-lg border border-line bg-bg" data-testid="recipe-report">
              <summary className="flex cursor-pointer flex-wrap items-center gap-2 px-2.5 py-1.5">
                <Badge tone={statusTone(rep.status)}>{rep.status.toUpperCase()}</Badge>
                <span className="font-medium">{rep.title}</span>
                <span className="text-[12px] text-muted">{DISTROS[rep.distro].label} · {fmtMs(rep.ms)}</span>
              </summary>
              <div className="space-y-2 border-t border-line p-2.5">
                {rep.skippedReason && <p className="text-warn">Skipped: {rep.skippedReason}</p>}
                {Object.entries(rep.metrics).map(([k, v]) => <p key={k} className="text-[12px]"><span className="text-muted">{k}:</span> <strong className="tabular-nums">{v}</strong></p>)}
                {rep.steps.map((s, j) => (
                  <div key={j} className="space-y-1">
                    <p className="flex items-center gap-2"><StatusDot tone={statusTone(s.status)} /><span className="font-medium">{s.label}</span><span className="text-[11px] text-faint">{fmtMs(s.ms)}{s.exitCode !== null ? ` · exit ${s.exitCode}` : ""}</span></p>
                    <ul className="pl-4 text-[12px]">{s.assertions.map((a, k) => <li key={k} className={a.pass ? "text-ok" : "text-bad"}>{a.pass ? "✓" : "✗"} {a.label}{a.detail ? <span className="text-muted"> ({a.detail})</span> : null}</li>)}</ul>
                    {s.error && <p className="text-[12px] text-bad">{s.error}</p>}
                    {(s.stdout || s.stderr) && <pre className="max-h-32 overflow-auto whitespace-pre-wrap rounded bg-surface p-1.5 font-mono text-[11px] text-muted">{s.stdout}{s.stderr ? `\n[stderr]\n${s.stderr}` : ""}</pre>}
                  </div>
                ))}
              </div>
            </details>
          ))}
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ About */

export function AboutApp() {
  return (
    <div className="space-y-3 p-4 text-[13px] leading-relaxed" data-testid="licence">
      <p>The machine is <strong>unkernel {UNKERNEL_VERSION}</strong>: the Linux kernel compiled to WebAssembly, running entirely in this browser tab. Nothing is sent to a server; the only downloads are the kernel and the system image you boot.</p>
      <ul className="list-disc space-y-1 pl-5">
        <li>The <strong>kernel</strong> (the WebAssembly module: <strong>Linux 7.3</strong> and <strong>BusyBox 1.37.0</strong>) is licensed under the <strong>GNU General Public License, version 2 (GPL-2.0)</strong>; unkernel's own kernel-side code is GPL-2.0-or-later. It runs as a separate program, shipped exactly as published; this app does not link it into its own code or modify it.</li>
        <li>The unkernel <strong>JavaScript SDK</strong> that loads and drives the kernel is licensed under the <strong>MIT License</strong>.</li>
        <li>The Alpine Linux image bundles packages under their own licences (mostly MIT, BSD, GPL-2.0 and LGPL).</li>
        <li>Corresponding source for this exact version: <a className="text-accent underline" href={UNKERNEL_SOURCE} target="_blank" rel="noreferrer">{UNKERNEL_SOURCE}</a></li>
      </ul>
      <p>
        Licence texts shipped with this app: <a className="text-accent underline" href={publicLink("unkernel/LICENSE-GPL-2.0.txt")} target="_blank" rel="noreferrer">GPL-2.0</a> · <a className="text-accent underline" href={publicLink("unkernel/LICENSE-MIT.txt")} target="_blank" rel="noreferrer">MIT</a> · <a className="text-accent underline" href={publicLink("unkernel/THIRD-PARTY.md")} target="_blank" rel="noreferrer">unkernel third-party notices</a> · <a className="text-accent underline" href={publicLink("unkernel/NOTICE.txt")} target="_blank" rel="noreferrer">notice</a>
      </p>
      <p className="text-[12px] text-muted"><FolderOpen className="mr-1 inline size-3.5" />The app's own THIRD_PARTY_NOTICES lists unkernel with the other bundled components.</p>
    </div>
  );
}
