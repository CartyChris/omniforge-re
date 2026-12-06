import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Camera, FolderUp, History, Monitor, Play, Power, RotateCcw, Send, TerminalSquare, Upload } from "lucide-react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { LINUX_IMAGE, pickEntry, runCommandFor, vmPath } from "@omniforge/core";
import { boot, hasQueuedFiles, onSerial, restoreSnapshot, saveSnapshot, send, sendFiles, shutdown, useLinux } from "@/lib/linux";
import { useApp } from "@/lib/store";
import { downloadBlob } from "@/components/preview/LivePreview";
import { Badge, Button, Card, CardBody, SectionTitle } from "@/components/ui/primitives";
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

export default function LinuxSandbox() {
  const { status, error, bootMs, screen } = useLinux();
  const project = useApp((s) => s.project);
  const termEl = useRef<HTMLDivElement>(null); const screenEl = useRef<HTMLDivElement>(null);
  const fileIn = useRef<HTMLInputElement>(null); const snapIn = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  // the terminal mirrors the VM's serial port; keystrokes go straight to the shell
  useEffect(() => {
    const el = termEl.current; if (!el) return;
    const css = getComputedStyle(document.documentElement);
    const term = new Terminal({ convertEol: false, cursorBlink: true, fontSize: 13, fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", scrollback: 5000,
      theme: { background: "#0b0d12", foreground: "#d7dce5", cursor: css.getPropertyValue("--color-accent").trim() || "#7c9cff" } });
    const fit = new FitAddon(); term.loadAddon(fit); term.open(el); try { fit.fit(); } catch { /* hidden */ }
    const { history, off } = onSerial((s) => term.write(s)); if (history) term.write(history);
    const data = term.onData((d) => send(d));
    const ro = new ResizeObserver(() => { try { fit.fit(); } catch { /* hidden */ } }); ro.observe(el);
    return () => { off(); data.dispose(); ro.disconnect(); term.dispose(); };
  }, []);

  useEffect(() => { if (hasQueuedFiles() && useLinux.getState().status === "off") void start(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const start = async () => { try { await boot(screenEl.current); toast.success("Linux is up — you're root in /root/work"); } catch (e) { toast.error((e as Error).message); } };
  const quick = (cmd: string) => { if (status !== "ready") return; send(`${cmd}\n`); };
  const upload = async (list: FileList | null) => {
    if (!list?.length) return; setBusy(true);
    try {
      const files: Record<string, Uint8Array> = {};
      for (const f of Array.from(list)) files[f.webkitRelativePath || f.name] = new Uint8Array(await f.arrayBuffer());
      const paths = await sendFiles(files); toast.success(`${paths.length} file${paths.length === 1 ? "" : "s"} copied to /root/work`); send("ls -la\n");
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); if (fileIn.current) fileIn.current.value = ""; }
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

  const ready = status === "ready";
  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-4 p-4 sm:p-6">
      <SectionTitle title="Linux Sandbox" sub={<>A real Linux machine running inside this tab — free, private and offline. An x86 PC is emulated in WebAssembly (<a className="underline" href="https://github.com/copy/v86" target="_blank" rel="noreferrer">v86</a>, BSD-2) and boots {LINUX_IMAGE.name} {LINUX_IMAGE.kernel} with {LINUX_IMAGE.tools.join(", ")}. No network inside the VM; nothing leaves your device.</>}
        right={<>
          <Badge tone={ready ? "ok" : status === "booting" ? "info" : status === "error" ? "bad" : "neutral"} dot={status === "booting" || ready}>{ready ? `Running${bootMs ? ` · booted in ${(bootMs / 1000).toFixed(1)} s` : ""}` : status === "booting" ? "Booting…" : status === "error" ? "Failed" : "Off"}</Badge>
          {status === "off" || status === "error"
            ? <Button variant="primary" icon={<Power className="size-4" />} onClick={start} data-testid="linux-boot">Boot Linux</Button>
            : <Button variant="secondary" icon={<Power className="size-4" />} onClick={() => void shutdown()} disabled={status === "booting"}>Power off</Button>}
        </>} />
      {error && <p role="alert" className="rounded-lg border border-bad/40 bg-bad/10 px-3 py-2 text-sm text-bad">{error}</p>}

      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center gap-1.5 border-b border-line p-2" role="toolbar" aria-label="Linux sandbox tools">
          <TerminalSquare className="ml-1 size-4 text-muted" aria-hidden />
          {QUICK.map((q) => <Button key={q.label} size="xs" variant="ghost" disabled={!ready} onClick={() => quick(q.cmd)} className="font-mono">{q.label}</Button>)}
          <span className="mx-1 h-5 w-px bg-line" aria-hidden />
          <Button size="xs" variant="secondary" icon={<Upload className="size-3.5" />} disabled={!ready || busy} onClick={() => fileIn.current?.click()}>Upload files</Button>
          <input ref={fileIn} type="file" multiple hidden aria-label="Upload files to the Linux sandbox" data-testid="linux-upload" onChange={(e) => void upload(e.target.files)} />
          <Button size="xs" variant="secondary" icon={<FolderUp className="size-3.5" />} disabled={!ready || busy || !wsFiles.length} title={wsFiles.length ? `Copy ${wsFiles.length} workspace files into /root/work` : "Your workspace is empty"} onClick={() => void sendWorkspace()}>Send workspace</Button>
          {entry && <Button size="xs" variant="primary" icon={<Play className="size-3.5" />} disabled={!ready} onClick={runEntry} title={`Run ${entry} (send the workspace first)`}>Run {entry.split("/").pop()}</Button>}
          <span className="ml-auto" />
          <Button size="xs" variant="ghost" icon={<Monitor className="size-3.5" />} aria-pressed={screen} onClick={() => useLinux.setState({ screen: !screen })}>Screen</Button>
          <Button size="xs" variant="ghost" icon={<Camera className="size-3.5" />} disabled={!ready} onClick={() => void snapshot()}>Snapshot</Button>
          <Button size="xs" variant="ghost" icon={<History className="size-3.5" />} disabled={!ready} onClick={() => snapIn.current?.click()}>Restore</Button>
          <input ref={snapIn} type="file" accept=".v86state,application/octet-stream" hidden aria-label="Restore a Linux snapshot" onChange={(e) => void restore(e.target.files?.[0])} />
          <Button size="xs" variant="ghost" icon={<RotateCcw className="size-3.5" />} disabled={status === "booting"} onClick={async () => { await shutdown(); await start(); }}>Reset</Button>
        </div>
        <CardBody className="grid gap-3 p-0">
          <div className="relative h-[60dvh] min-h-[22rem] bg-[#0b0d12] p-2" data-testid="linux-terminal">
            <div ref={termEl} className="size-full" />
            {status === "off" && <div className="absolute inset-0 grid place-items-center text-center"><div className="max-w-sm space-y-3 p-6 text-sm text-[#aab2c0]"><p>Boots in about 5 seconds. You get a root shell over the serial console; the VM keeps running while you use the rest of OmniForge.</p><Button variant="primary" icon={<Power className="size-4" />} onClick={start}>Boot Linux</Button></div></div>}
          </div>
          {/* v86 draws the VGA console into these two children */}
          <div ref={screenEl} className={cn("overflow-auto border-t border-line bg-black p-2", !screen && "hidden")} aria-label="Virtual machine screen" data-testid="linux-screen">
            <div style={{ whiteSpace: "pre", font: "14px monospace", lineHeight: "14px", color: "#ccc" }} />
            <canvas style={{ display: "none" }} />
          </div>
        </CardBody>
      </Card>
      <p className="text-xs text-muted"><Send className="mr-1 inline size-3" aria-hidden />Tip: in AI Chat or the Workspace preview, shell and Lua output can be opened here with “Run in Linux”. Files go in over the serial line (≤ 512 KB each). Snapshots save the whole machine — restore one to pick up exactly where you left off. Licences: v86 BSD-2-Clause, SeaBIOS/VGABIOS LGPL-3.0, Linux/BusyBox GPL (sources at buildroot.org).</p>
    </div>
  );
}
