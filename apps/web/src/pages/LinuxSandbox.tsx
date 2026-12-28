import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
  Camera, ClipboardPaste, Download, FileDown, FolderUp, History, Maximize2, Minimize2, Monitor, Play, Power, RotateCcw, Search, Send,
  Settings2, SquareTerminal, TerminalSquare, Trash2, Upload, ZoomIn, ZoomOut,
} from "lucide-react";
import { Terminal, type ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import "@xterm/xterm/css/xterm.css";
import { LINUX_IMAGE, LINUX_MEMORY_OPTIONS, maxUploadBytes, pickEntry, runCommandFor, stripAnsi, vmPath, type LinuxNetworkMode } from "@omniforge/core";
import {
  boot, discardSavedMachine, downloadFile, getTranscript, hasQueuedFiles, onSerial, onVmFile, restoreSnapshot, saveSnapshot, send, sendFiles,
  shutdown, updateSettings, useLinux,
} from "@/lib/linux";
import { useApp } from "@/lib/store";
import { LEAVE_HINT, leavesTerminal } from "@/lib/hostterm";
import { downloadBlob } from "@/components/preview/LivePreview";
import { Badge, Button, Card, CardBody, Input, Progress, SectionTitle } from "@/components/ui/primitives";
import { cn } from "@/lib/utils";

const QUICK = [
  { label: "uname -a", cmd: "uname -a" },
  { label: "ls -la", cmd: "ls -la" },
  { label: "Lua", cmd: `lua -e 'print("Hello from Lua " .. _VERSION)'` },
  { label: "awk", cmd: "printf '3\\n4\\n5\\n' | awk '{s+=$1} END {print \"sum\", s}'" },
  { label: "free", cmd: "free" },
  { label: "ps", cmd: "ps" },
  { label: "clear", cmd: "clear" },
];
const SNIPPETS = [
  { label: "Network status", cmd: "ifconfig eth0; route -n" },
  { label: "Fetch this app's notice file", cmd: `wget -q -O - ${typeof location !== "undefined" ? location.origin : ""}/linux/NOTICE.txt` },
  { label: "Disk & memory", cmd: "df -h; free" },
  { label: "Hash every file here", cmd: "sha256sum *" },
  { label: "Send a file to the browser", cmd: "omni send " },
  { label: "Host runtimes available", cmd: "ls /usr/local/bin" },
  { label: "Lua REPL", cmd: "lua" },
  { label: "Kernel messages", cmd: "dmesg | tail -20" },
];
const THEMES: Record<string, ITheme> = {
  Midnight: { background: "#0b0d12", foreground: "#d7dce5", cursor: "#7c9cff", selectionBackground: "#3b4a6b" },
  Solarized: { background: "#002b36", foreground: "#93a1a1", cursor: "#b58900", selectionBackground: "#0f4b5a" },
  Light: { background: "#fbfbf8", foreground: "#1f2328", cursor: "#0969da", selectionBackground: "#cfe0ff", black: "#1f2328", white: "#6e7781", brightWhite: "#8c959f" },
  Green: { background: "#020a02", foreground: "#40ff70", cursor: "#40ff70", selectionBackground: "#145a24" },
};
const PREFS_KEY = "omniforge.linux.term";
interface TermPrefs { fontSize: number; theme: string; copyOnSelect: boolean; history: string[] }
const loadPrefs = (): TermPrefs => { try { return { fontSize: 13, theme: "Midnight", copyOnSelect: false, history: [], ...JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}") }; } catch { return { fontSize: 13, theme: "Midnight", copyOnSelect: false, history: [] }; } };
const fmtBytes = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const fmtUptime = (ms: number) => { const s = Math.floor(ms / 1000); return `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`; };

export default function LinuxSandbox() {
  const { status, error, bootMs, screen, settings, net, hostfs, startedAt, bytesIn, bytesOut, transfer, hasSavedMachine, resumed } = useLinux();
  const project = useApp((s) => s.project);
  const termEl = useRef<HTMLDivElement>(null); const screenEl = useRef<HTMLDivElement>(null); const shell = useRef<HTMLDivElement>(null); const statusEl = useRef<HTMLDivElement>(null);
  const fileIn = useRef<HTMLInputElement>(null); const snapIn = useRef<HTMLInputElement>(null);
  const termRef = useRef<Terminal | null>(null); const searchRef = useRef<SearchAddon | null>(null); const fitRef = useRef<FitAddon | null>(null);
  const [busy, setBusy] = useState(false);
  const [prefs, setPrefsState] = useState<TermPrefs>(loadPrefs);
  const prefsRef = useRef(prefs); prefsRef.current = prefs;
  const setPrefs = (p: Partial<TermPrefs>) => setPrefsState((old) => { const n = { ...old, ...p }; try { localStorage.setItem(PREFS_KEY, JSON.stringify(n)); } catch { /* private mode */ } return n; });
  const [showSettings, setShowSettings] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false); const [query, setQuery] = useState("");
  const [palette, setPalette] = useState(false);
  const [full, setFull] = useState(false);
  const [dlPath, setDlPath] = useState("");
  const [dragging, setDragging] = useState(false);
  const [, tick] = useState(0);
  const line = useRef("");

  useEffect(() => { const t = setInterval(() => tick((x) => x + 1), 1000); return () => clearInterval(t); }, []);
  useEffect(() => { onVmFile((name, bytes) => { downloadBlob(name, bytes as Uint8Array<ArrayBuffer>, "application/octet-stream"); toast.success(`${name} saved from the VM (${fmtBytes(bytes.length)}, sha256 verified)`); }); return () => onVmFile(null); }, []);

  // the terminal mirrors the VM's serial port; keystrokes go straight to the shell
  useEffect(() => {
    const el = termEl.current; if (!el) return;
    const p = prefsRef.current;
    const term = new Terminal({ convertEol: false, cursorBlink: true, fontSize: p.fontSize, fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", scrollback: 10000, allowProposedApi: true, theme: THEMES[p.theme] ?? THEMES.Midnight });
    const fit = new FitAddon(); const search = new SearchAddon();
    term.loadAddon(fit); term.loadAddon(search); term.loadAddon(new WebLinksAddon((_e, uri) => window.open(uri, "_blank", "noopener,noreferrer")));
    term.loadAddon(new Unicode11Addon()); term.unicode.activeVersion = "11";
    term.open(el); try { fit.fit(); } catch { /* hidden */ }
    termRef.current = term; searchRef.current = search; fitRef.current = fit;
    const { history, off } = onSerial((s) => term.write(s)); if (history) term.write(history);
    const data = term.onData((d) => {
      send(d);
      // remember typed commands for the history palette
      if (d === "\r") { const c = line.current.trim(); line.current = ""; if (c) setPrefs({ history: [c, ...prefsRef.current.history.filter((h) => h !== c)].slice(0, 50) }); }
      else if (d === "\x7f") line.current = line.current.slice(0, -1);
      else if (d.length === 1 && d >= " ") line.current += d; else if (!d.startsWith("\x1b")) line.current = "";
    });
    const sel = term.onSelectionChange(() => { if (prefsRef.current.copyOnSelect && term.hasSelection()) void navigator.clipboard?.writeText(term.getSelection()).catch(() => {}); });
    term.attachCustomKeyEventHandler((e) => {
      if (e.type !== "keydown") return true;
      if (leavesTerminal(e)) { e.preventDefault(); statusEl.current?.focus(); return false; }
      const mod = e.ctrlKey || e.metaKey;
      if (mod && !e.shiftKey && e.key.toLowerCase() === "f") { e.preventDefault(); setSearchOpen(true); return false; }
      if ((e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "v") || (e.metaKey && e.key.toLowerCase() === "v")) { e.preventDefault(); void paste(); return false; }
      if ((e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "c") || (e.metaKey && e.key.toLowerCase() === "c")) { if (term.hasSelection()) { void navigator.clipboard?.writeText(term.getSelection()).catch(() => {}); return false; } }
      if (mod && e.shiftKey && e.key.toLowerCase() === "p") { e.preventDefault(); setPalette(true); return false; }
      return true;
    });
    const ro = new ResizeObserver(() => { try { fit.fit(); } catch { /* hidden */ } }); ro.observe(el);
    return () => { off(); data.dispose(); sel.dispose(); ro.disconnect(); term.dispose(); termRef.current = null; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { const t = termRef.current; if (!t) return; t.options.fontSize = prefs.fontSize; t.options.theme = THEMES[prefs.theme] ?? THEMES.Midnight; try { fitRef.current?.fit(); } catch { /* hidden */ } }, [prefs.fontSize, prefs.theme]);
  useEffect(() => { const f = () => setFull(document.fullscreenElement === shell.current); document.addEventListener("fullscreenchange", f); return () => document.removeEventListener("fullscreenchange", f); }, []);
  useEffect(() => { setTimeout(() => { try { fitRef.current?.fit(); } catch { /* hidden */ } }, 50); }, [full]);

  useEffect(() => { if (hasQueuedFiles() && useLinux.getState().status === "off") void start(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const start = async () => { try { await boot(screenEl.current); if (useLinux.getState().status !== "ready") return; toast.success(useLinux.getState().resumed ? "Resumed your saved machine" : "Linux is up — you're root in /root/work"); } catch (e) { toast.error((e as Error).message); } };
  const quick = (cmd: string) => { if (status !== "ready") return; send(`${cmd}\n`); termRef.current?.focus(); };
  const paste = async () => { try { const t = await navigator.clipboard.readText(); if (t) send(t.replace(/\r?\n/g, "\r")); } catch { toast.error("The browser didn't allow reading the clipboard — use your browser's paste (right-click) instead"); } };
  const uploadFiles = async (list: File[]) => {
    if (!list.length) return; setBusy(true); const t0 = performance.now(); let total = 0;
    try {
      const files: Record<string, Uint8Array> = {};
      for (const f of list) { files[f.webkitRelativePath || f.name] = new Uint8Array(await f.arrayBuffer()); total += f.size; }
      const paths = await sendFiles(files);
      const secs = (performance.now() - t0) / 1000;
      toast.success(`${paths.length} file${paths.length === 1 ? "" : "s"} copied to /root/work${total > 1048576 ? ` · ${fmtBytes(total)} in ${secs.toFixed(1)} s, sha256 verified` : ""}`); send("ls -la\n");
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); if (fileIn.current) fileIn.current.value = ""; }
  };
  const download = async () => {
    const p = dlPath.trim(); if (!p) return; setBusy(true);
    try { const f = await downloadFile(p); downloadBlob(f.name, f.bytes as Uint8Array<ArrayBuffer>, "application/octet-stream"); toast.success(`${f.name} downloaded (${fmtBytes(f.bytes.length)}, sha256 ${f.sha256.slice(0, 12)}… verified)`); }
    catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  };
  const wsFiles = Object.entries(project?.workspace.files ?? {}).filter(([, c]) => typeof c === "string" && c.length < 512 * 1024);
  const sendWorkspace = async () => {
    setBusy(true);
    try {
      const paths = await sendFiles(Object.fromEntries(wsFiles));
      const entry = pickEntry(wsFiles.map(([p]) => p));
      toast.success(`${paths.length} workspace file${paths.length === 1 ? "" : "s"} copied to /root/work${entry ? ` — run ${entry} with the Run button` : ""}`);
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  };
  const entry = pickEntry(wsFiles.map(([p]) => p));
  const runEntry = () => { if (entry) send(`${runCommandFor(vmPath(entry))}\n`); };
  const snapshot = async () => { try { const s = await saveSnapshot(); downloadBlob(`omniforge-linux-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.v86state`, s, "application/octet-stream"); toast.success(`Snapshot saved (${(s.byteLength / 1048576).toFixed(1)} MB)`); } catch (e) { toast.error((e as Error).message); } };
  const restore = async (f?: File) => { if (!f) return; try { await restoreSnapshot(await f.arrayBuffer()); toast.success("Snapshot restored"); } catch (e) { toast.error((e as Error).message); } finally { if (snapIn.current) snapIn.current.value = ""; } };
  const saveTranscript = () => downloadBlob(`linux-session-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.txt`, stripAnsi(getTranscript()).replace(/\r/g, ""), "text/plain");
  const toggleFull = () => { if (document.fullscreenElement) void document.exitFullscreen(); else void shell.current?.requestFullscreen?.().catch(() => setFull((f) => !f)); };
  const find = (dir: "next" | "prev") => { const s = searchRef.current; if (!s || !query) return; const ok = dir === "next" ? s.findNext(query) : s.findPrevious(query); if (!ok) toast.message(`“${query}” not found`); };

  const ready = status === "ready"; const off = status === "off" || status === "error";
  const netLabel = net.mode === "off" ? "Network off" : net.state === "up" ? `Network ${net.mode === "fetch" ? "(browser fetch)" : "(Wisp)"} · ${net.ip}` : net.state === "no-address" ? "Network: no address" : `Network ${net.mode}`;
  const limit = maxUploadBytes(settings.memoryMb);
  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-4 p-4 sm:p-6">
      <SectionTitle title="Linux Sandbox" sub={<>A real Linux machine running inside this tab — free and private. An x86 PC is emulated in WebAssembly (<a className="underline" href="https://github.com/copy/v86" target="_blank" rel="noreferrer">v86</a>, BSD-2) and boots {LINUX_IMAGE.name} with Linux {LINUX_IMAGE.kernel} and {LINUX_IMAGE.tools.join(", ")}. Networking is optional: by default the VM's HTTP requests are made by your browser (this site and CORS-enabled hosts; use http:// URLs). Code you run stays on your device unless you fetch something.</>}
        right={<>
          <Badge tone={ready ? "ok" : status === "booting" ? "info" : status === "error" ? "bad" : "neutral"} dot={status === "booting" || ready}>{ready ? `Running · ${resumed ? "resumed" : "booted"} in ${((bootMs ?? 0) / 1000).toFixed(1)} s` : status === "booting" ? "Booting…" : status === "error" ? "Failed" : "Off"}</Badge>
          <Button variant="ghost" icon={<Settings2 className="size-4" />} aria-expanded={showSettings} onClick={() => setShowSettings((s) => !s)}>Settings</Button>
          {off
            ? <Button variant="primary" icon={<Power className="size-4" />} onClick={start} data-testid="linux-boot">Boot Linux</Button>
            : <Button variant="secondary" icon={<Power className="size-4" />} onClick={() => void shutdown()}>{status === "booting" ? "Stop booting" : "Power off"}</Button>}
        </>} />
      {error && <p role="alert" className="rounded-lg border border-bad/40 bg-bad/10 px-3 py-2 text-sm text-bad">{error}</p>}

      {showSettings && (
        <Card><CardBody className="grid gap-4 sm:grid-cols-2" data-testid="linux-settings">
          <label className="grid gap-1 text-sm"><span className="font-medium">Memory</span>
            <select aria-label="Memory" className="h-9 rounded-lg border border-line bg-bg px-2 text-sm" value={settings.memoryMb} disabled={!off} onChange={(e) => updateSettings({ memoryMb: Number(e.target.value) })}>
              {LINUX_MEMORY_OPTIONS.map((m) => <option key={m} value={m}>{m} MB (files up to {Math.round(maxUploadBytes(m) / 1048576)} MB)</option>)}
            </select>
            <span className="text-xs text-muted">Files live in RAM. Applies at the next boot.</span></label>
          <label className="grid gap-1 text-sm"><span className="font-medium">Network</span>
            <select aria-label="Network" className="h-9 rounded-lg border border-line bg-bg px-2 text-sm" value={settings.network} disabled={!off} onChange={(e) => updateSettings({ network: e.target.value as LinuxNetworkMode })}>
              <option value="fetch">Browser fetch — HTTP via your browser (default)</option>
              <option value="wisp">Wisp relay — full TCP through a relay you run</option>
              <option value="off">Off — no network card</option>
            </select>
            <span className="text-xs text-muted">{settings.network === "fetch" ? "Requests go out from your browser, so sites must allow CORS — or set a CORS proxy below (it sees every URL you fetch)." : settings.network === "wisp" ? "Every TCP connection from the VM goes through the relay you enter — only use one you trust." : "The VM has no network interface at all."}</span></label>
          {settings.network === "fetch" && <label className="grid gap-1 text-sm"><span className="font-medium">CORS proxy (optional)</span>
            <Input aria-label="CORS proxy" placeholder="https://proxy.example/?url=" value={settings.corsProxy} disabled={!off} onChange={(e) => updateSettings({ corsProxy: e.target.value })} /></label>}
          {settings.network === "wisp" && <label className="grid gap-1 text-sm"><span className="font-medium">Wisp relay URL</span>
            <Input aria-label="Wisp relay URL" placeholder="wisps://relay.example/" value={settings.wispUrl} disabled={!off} onChange={(e) => updateSettings({ wispUrl: e.target.value })} /></label>}
          <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={settings.autosave} onChange={(e) => updateSettings({ autosave: e.target.checked })} aria-label="Save the machine on power off" />
            <span><span className="font-medium">Save the machine on power off</span><br /><span className="text-xs text-muted">The whole VM is stored in this browser (IndexedDB) and resumes instantly on the next boot.</span></span></label>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <label className="flex items-center gap-2"><input type="checkbox" checked={prefs.copyOnSelect} onChange={(e) => setPrefs({ copyOnSelect: e.target.checked })} /> Copy on select</label>
            <select aria-label="Terminal theme" className="h-8 rounded-lg border border-line bg-bg px-2 text-sm" value={prefs.theme} onChange={(e) => setPrefs({ theme: e.target.value })}>
              {Object.keys(THEMES).map((t) => <option key={t}>{t}</option>)}
            </select>
            {hasSavedMachine && <Button size="xs" variant="ghost" icon={<Trash2 className="size-3.5" />} onClick={() => void discardSavedMachine().then(() => toast.success("Saved machine discarded — next boot starts fresh"))}>Discard saved machine</Button>}
          </div>
        </CardBody></Card>
      )}

      <div ref={shell} className={cn(full && "fixed inset-0 z-50 flex flex-col bg-bg p-2")}>
      <Card className={cn("overflow-hidden", full && "flex flex-1 flex-col")}>
        <div className="flex flex-wrap items-center gap-1.5 border-b border-line p-2" role="toolbar" aria-label="Linux sandbox tools">
          <TerminalSquare className="ml-1 size-4 text-muted" aria-hidden />
          {QUICK.map((q) => <Button key={q.label} size="xs" variant="ghost" disabled={!ready} onClick={() => quick(q.cmd)} className="font-mono">{q.label}</Button>)}
          <span className="mx-1 h-5 w-px bg-line" aria-hidden />
          <Button size="xs" variant="secondary" icon={<Upload className="size-3.5" />} disabled={!ready || busy} onClick={() => fileIn.current?.click()} title={`Up to ${Math.round(limit / 1048576)} MB per file with ${settings.memoryMb} MB RAM — or drop files on the terminal`}>Upload files</Button>
          <input ref={fileIn} type="file" multiple hidden aria-label="Upload files to the Linux sandbox" data-testid="linux-upload" onChange={(e) => void uploadFiles(Array.from(e.target.files ?? []))} />
          <Button size="xs" variant="secondary" icon={<FolderUp className="size-3.5" />} disabled={!ready || busy || !wsFiles.length} title={wsFiles.length ? `Copy ${wsFiles.length} workspace files into /root/work` : "Your workspace is empty"} onClick={() => void sendWorkspace()}>Send workspace</Button>
          {entry && <Button size="xs" variant="primary" icon={<Play className="size-3.5" />} disabled={!ready} onClick={runEntry} title={`Run ${entry} (send the workspace first)`}>Run {entry.split("/").pop()}</Button>}
          <span className="ml-auto" />
          <Button size="xs" variant="ghost" icon={<Search className="size-3.5" />} onClick={() => setSearchOpen((s) => !s)} title="Search the terminal (Ctrl/Cmd+F)">Find</Button>
          <Button size="xs" variant="ghost" icon={<SquareTerminal className="size-3.5" />} disabled={!ready} onClick={() => setPalette((p) => !p)} title="Command history and snippets (Ctrl/Cmd+Shift+P)">Commands</Button>
          <Button size="xs" variant="ghost" icon={<ClipboardPaste className="size-3.5" />} disabled={!ready} onClick={() => void paste()} title="Paste (Ctrl+Shift+V / Cmd+V)" aria-label="Paste" />
          <Button size="xs" variant="ghost" icon={<ZoomOut className="size-3.5" />} onClick={() => setPrefs({ fontSize: Math.max(9, prefs.fontSize - 1) })} aria-label="Smaller text" />
          <Button size="xs" variant="ghost" icon={<ZoomIn className="size-3.5" />} onClick={() => setPrefs({ fontSize: Math.min(28, prefs.fontSize + 1) })} aria-label="Bigger text" />
          <Button size="xs" variant="ghost" icon={<FileDown className="size-3.5" />} onClick={saveTranscript} title="Save the terminal transcript as text">Transcript</Button>
          <Button size="xs" variant="ghost" icon={full ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />} onClick={toggleFull} aria-label={full ? "Exit full screen" : "Full screen"} />
          <Button size="xs" variant="ghost" icon={<Monitor className="size-3.5" />} aria-pressed={screen} onClick={() => useLinux.setState({ screen: !screen })}>Screen</Button>
          <Button size="xs" variant="ghost" icon={<Camera className="size-3.5" />} disabled={!ready} onClick={() => void snapshot()}>Snapshot</Button>
          <Button size="xs" variant="ghost" icon={<History className="size-3.5" />} disabled={!ready} onClick={() => snapIn.current?.click()}>Restore</Button>
          <input ref={snapIn} type="file" accept=".v86state,application/octet-stream" hidden aria-label="Restore a Linux snapshot" onChange={(e) => void restore(e.target.files?.[0])} />
          <Button size="xs" variant="ghost" icon={<RotateCcw className="size-3.5" />} disabled={status === "booting"} onClick={async () => { await shutdown({ save: false }); await start(); }}>Reset</Button>
        </div>
        {searchOpen && <form className="flex items-center gap-2 border-b border-line p-2" onSubmit={(e) => { e.preventDefault(); find("next"); }}>
          <Input autoFocus aria-label="Search the terminal" className="h-8 max-w-xs" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") { setSearchOpen(false); searchRef.current?.clearDecorations(); termRef.current?.focus(); } }} placeholder="Find in terminal" />
          <Button size="xs" type="submit">Next</Button><Button size="xs" variant="ghost" type="button" onClick={() => find("prev")}>Previous</Button>
          <Button size="xs" variant="ghost" type="button" onClick={() => { setSearchOpen(false); searchRef.current?.clearDecorations(); }}>Close</Button>
        </form>}
        {palette && <div className="grid max-h-56 gap-1 overflow-auto border-b border-line p-2 sm:grid-cols-2" role="listbox" aria-label="Commands">
          {[...prefs.history.slice(0, 10).map((h) => ({ label: h, cmd: h, recent: true })), ...SNIPPETS.map((s) => ({ ...s, recent: false }))].map((c, i) => (
            <button key={`${c.label}-${i}`} role="option" aria-selected={false} className="truncate rounded px-2 py-1 text-left font-mono text-xs hover:bg-overlay" title={c.cmd}
              onClick={() => { setPalette(false); send(c.cmd.endsWith(" ") ? c.cmd : `${c.cmd}\n`); termRef.current?.focus(); }}>
              <span className="mr-2 text-faint">{c.recent ? "↺" : "›"}</span>{c.label}</button>))}
        </div>}
        <CardBody className={cn("grid gap-0 p-0", full && "flex-1")}>
          <div className={cn("relative min-h-[22rem] p-2", full ? "h-full" : "h-[60dvh]", dragging && "ring-2 ring-inset ring-accent")} style={{ background: (THEMES[prefs.theme] ?? THEMES.Midnight)!.background }} data-testid="linux-terminal"
            onDragOver={(e) => { if (ready && e.dataTransfer.types.includes("Files")) { e.preventDefault(); setDragging(true); } }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => { e.preventDefault(); setDragging(false); if (ready) void uploadFiles(Array.from(e.dataTransfer.files)); }}>
            <div ref={termEl} className="size-full" />
            {status === "off" && <div className="absolute inset-0 grid place-items-center text-center"><div className="max-w-sm space-y-3 p-6 text-sm text-[#aab2c0]"><p>Boots in a few seconds{hasSavedMachine && settings.autosave ? " (your saved machine resumes)" : ""}. You get a root shell over the serial console; the VM keeps running while you use the rest of OmniForge.</p><Button variant="primary" icon={<Power className="size-4" />} onClick={start}>Boot Linux</Button></div></div>}
            {dragging && <div className="pointer-events-none absolute inset-0 grid place-items-center bg-black/40 text-sm text-white">Drop to copy into /root/work</div>}
          </div>
          {transfer && <div className="flex items-center gap-3 border-t border-line px-3 py-2 text-xs" data-testid="linux-transfer">
            <span className="shrink-0">{transfer.dir === "up" ? "Uploading" : "Downloading"} {transfer.name.split("/").pop()}</span>
            <Progress value={transfer.total ? transfer.done / transfer.total : 0} className="flex-1" />
            <span className="shrink-0 tabular-nums">{fmtBytes(transfer.done)} / {fmtBytes(transfer.total)}</span>
          </div>}
          <div ref={statusEl} tabIndex={-1} className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line px-3 py-1.5 text-[11px] text-muted" data-testid="linux-statusbar">
            <span data-testid="linux-net">{netLabel}</span>
            <span>RAM {settings.memoryMb} MB</span>
            <span>Uptime {startedAt ? fmtUptime(Date.now() - startedAt) : "—"}</span>
            <span>Serial in {fmtBytes(bytesIn)} · out {fmtBytes(bytesOut)}</span>
            <span>{ready ? (hostfs ? "File share ready" : "File share unavailable (serial uploads ≤ 512 KB)") : ""}</span>
            <span className="max-sm:hidden">{LEAVE_HINT}</span>
          </div>
          {/* v86 draws the VGA console into these two children */}
          <div ref={screenEl} className={cn("overflow-auto border-t border-line bg-black p-2", !screen && "hidden")} aria-label="Virtual machine screen" data-testid="linux-screen">
            <div style={{ whiteSpace: "pre", font: "14px monospace", lineHeight: "14px", color: "#ccc" }} />
            <canvas style={{ display: "none" }} />
          </div>
        </CardBody>
      </Card>
      </div>

      <Card><CardBody className="flex flex-wrap items-center gap-2 p-3">
        <Download className="size-4 text-muted" aria-hidden />
        <span className="text-sm">Download from the VM</span>
        <form className="flex min-w-0 flex-1 flex-wrap items-center gap-2 sm:flex-nowrap" onSubmit={(e) => { e.preventDefault(); void download(); }}>
          <Input aria-label="Path in the VM to download" className="h-8 min-w-0 flex-1" placeholder="/root/work/output.tar or a name in /root/work" value={dlPath} onChange={(e) => setDlPath(e.target.value)} />
          <Button size="xs" type="submit" variant="secondary" disabled={!ready || busy || !dlPath.trim()}>Download</Button>
        </form>
        <span className="w-full text-xs text-muted">Or run <code>omni send &lt;file&gt;</code> in the terminal. Every transfer is checked with SHA-256 on both sides.</span>
      </CardBody></Card>

      <p className="text-xs text-muted"><Send className="mr-1 inline size-3" aria-hidden />Tip: in AI Chat or the Workspace preview, shell and Lua output can be opened here with “Run in Linux”. Drop files on the terminal to upload them (up to {Math.round(limit / 1048576)} MB each with {settings.memoryMb} MB RAM). Inside the VM, <code>python</code>, <code>node</code>, <code>go</code>, <code>rustc</code>, <code>gcc</code> … hand your file to OmniForge's in-browser runtimes when this build has them, and say so plainly when it doesn't. Snapshots save the whole machine. Licences: v86 BSD-2-Clause, SeaBIOS/VGABIOS LGPL-3.0, Linux/BusyBox GPL-2.0 (kernel: Ubuntu linux-source-6.8.0; build script and config in scripts/linux-image), Lua MIT.</p>
    </div>
  );
}
