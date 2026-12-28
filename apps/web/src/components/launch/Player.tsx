/** Runs one program on a browser engine, in an isolated frame, and keeps its saves. */
import { useCallback, useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { Camera, HardDriveDownload, Keyboard, Maximize2, MousePointer2, Pause, Play, RotateCcw, Save, X } from "lucide-react";
import { LAUNCH_SANDBOX, LaunchSession, type LaunchPayload } from "@omniforge/core";
import { Button, Progress } from "@/components/ui/primitives";
import { useApp } from "@/lib/store";
import { library, type LaunchItem } from "@/lib/launch/library";
import { frameUrl, startItem } from "@/lib/launch/run";
import { cn } from "@/lib/utils";

const AUTOSAVE_MS = 60_000;
const mb = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)} MB` : `${Math.max(1, Math.round(n / 1000))} KB`);
export function saveBlob(blob: Blob, name: string) { const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60_000); }

/** Keys a phone or a browser shortcut would swallow. Held for as long as the button is. */
const PAD: Record<string, [string, string][]> = {
  pc: [["Esc", "Escape"], ["Tab", "Tab"], ["Enter", "Enter"], ["Space", "Space"], ["Ctrl", "ControlLeft"], ["Alt", "AltLeft"], ["Shift", "ShiftLeft"], ["F1", "F1"], ["F2", "F2"], ["F5", "F5"], ["F8", "F8"], ["F10", "F10"], ["Y", "KeyY"], ["N", "KeyN"], ["←", "ArrowLeft"], ["↑", "ArrowUp"], ["↓", "ArrowDown"], ["→", "ArrowRight"]],
  rae: [["←", "ArrowLeft"], ["↑", "ArrowUp"], ["↓", "ArrowDown"], ["→", "ArrowRight"], ["A", "KeyX"], ["B", "KeyZ"], ["X", "KeyS"], ["Y", "KeyA"], ["Start", "Enter"], ["Select", "ShiftRight"]],
};

export function Player({ item, file, fresh, discs, onClose }: { item: LaunchItem; file?: Blob; /** Start from the beginning, keeping saved games. */ fresh?: boolean; discs?: { media: "cdrom" | "disk" | "floppy"; name: string; file: Blob }[]; onClose: () => void }) {
  const bridge = useApp((s) => s.bridge); const box = useRef<HTMLDivElement>(null); const frame = useRef<HTMLIFrameElement>(null); const session = useRef<LaunchSession | null>(null);
  const [payload, setPayload] = useState<LaunchPayload | null>(null); const [status, setStatus] = useState("Getting ready"); const [done, setDone] = useState<{ done: number; total: number } | null>(null);
  const [state, setState] = useState<"loading" | "running" | "failed" | "ended">("loading"); const [error, setError] = useState(""); const [can, setCan] = useState<string[]>([]); const [paused, setPaused] = useState(false);
  const [note, setNote] = useState(""); const [busy, setBusy] = useState(false); const [keys, setKeys] = useState(() => matchMedia("(pointer: coarse)").matches);
  const web = useRef<Record<string, string> | null>(null); const webTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    const ctl = new AbortController(); setPayload(null); setState("loading"); setError(""); setDone(null);
    void (async () => {
      try {
        const saves = await library.saves(item.id); if (fresh) delete saves.state;
        setPayload(await startItem(item, { file, saves, bridge, discs, signal: ctl.signal, onProgress: (p) => { setDone(p); setStatus(p.done < p.total ? "Downloading the engine" : "Checking the engine"); } }));
      } catch (e) { if (!ctl.signal.aborted) { setError((e as Error).message); setState("failed"); } }
    })();
    return () => ctl.abort();
  }, [item.id]); // eslint-disable-line react-hooks/exhaustive-deps -- one start per opened program

  useEffect(() => {
    if (!payload || !frame.current) return;
    const s = new LaunchSession(frame.current, payload, {
      onStatus: setStatus, onError: (t) => { setError(t); setState("failed"); }, onExit: () => setState("ended"),
      onStarted: (c) => { setCan(c); setState("running"); s.focus(); },
      onWebStore: (d) => { web.current = d; clearTimeout(webTimer.current); webTimer.current = setTimeout(() => { web.current = null; void library.save(item.id, { webStore: d }).catch(() => {}); }, 800); },
    });
    session.current = s; return () => { s.dispose(); session.current = null; clearTimeout(webTimer.current); if (web.current) void library.save(item.id, { webStore: web.current }).catch(() => {}); };
  }, [payload]); // eslint-disable-line react-hooks/exhaustive-deps

  /** What the program saved by itself (battery saves, files it wrote), and with `all` the whole machine as it stands. */
  const save = useCallback(async (all: boolean) => {
    const s = session.current; if (!s) return; const only = (all ? ["state", "sram", "files"] : ["sram", "files"]).filter((k) => s.can.includes(k)) as ("state" | "sram" | "files")[]; if (!only.length) return;
    await library.save(item.id, await s.save(only));
  }, [item.id]);

  useEffect(() => {
    if (state !== "running") return; let stop = false; let t: ReturnType<typeof setTimeout>;
    // a large Windows drive takes a while to pack: wait longer after a slow save, so saving never dominates the program
    const loop = (wait: number) => { t = setTimeout(async () => { const t0 = performance.now(); await save(false).catch(() => {}); if (!stop) loop(Math.max(AUTOSAVE_MS, (performance.now() - t0) * 20)); }, wait); }; loop(AUTOSAVE_MS);
    const hide = () => { if (document.visibilityState === "hidden") void save(false).catch(() => {}); }; document.addEventListener("visibilitychange", hide);
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); }; window.addEventListener("beforeunload", warn);
    return () => { stop = true; clearTimeout(t); document.removeEventListener("visibilitychange", hide); window.removeEventListener("beforeunload", warn); };
  }, [state, save]);

  const act = async (job: () => Promise<unknown>, ok = "") => { setBusy(true); setNote(""); try { await job(); setNote(ok); } catch (e) { setNote((e as Error).message); } finally { setBusy(false); session.current?.focus(); } };
  const close = async () => { if (state === "running") { setBusy(true); setNote("Saving"); try { await save(true); } catch (e) { setBusy(false); setNote(""); if (!confirm(`${(e as Error).message}. Close without saving where you are?`)) return; } } onClose(); };
  const shot = async () => { const url = await session.current!.shot(); saveBlob(await (await fetch(url)).blob(), `${item.title}.png`); };
  const press = (code: string) => ({ onPointerDown: (e: PointerEvent) => { e.preventDefault(); (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); session.current?.key(code, true); }, onPointerUp: () => session.current?.key(code, false), onPointerCancel: () => session.current?.key(code, false) });
  const pad = item.way.engine === "retro" ? PAD.rae! : PAD.pc!; const has = (k: string) => state === "running" && can.includes(k);

  return (
    <section ref={box} aria-label={`${item.title} running`} className="flex flex-col overflow-hidden rounded-xl border border-line bg-surface">
      <header className="flex flex-wrap items-center gap-1.5 border-b border-line px-3 py-2">
        <h2 className="mr-auto min-w-0 truncate text-sm font-medium" title={item.name}>{item.title}</h2>
        <span aria-live="polite" className="text-[13px] text-muted" data-testid="launch-note">{note}</span>
        {(has("state") || has("files") || has("sram")) && <Button size="xs" icon={<Save />} loading={busy} onClick={() => act(() => save(true), "Saved")}>Save</Button>}
        {has("pause") && <Tool label={paused ? "Resume" : "Pause"} onClick={() => act(async () => { await session.current!.run(paused ? "resume" : "pause"); setPaused(!paused); })}>{paused ? <Play /> : <Pause />}</Tool>}
        {has("reset") && <Tool label="Restart the program" onClick={() => act(() => session.current!.run("reset"))}><RotateCcw /></Tool>}
        {has("lock") && <Tool label="Capture the mouse (Esc frees it)" onClick={() => act(() => session.current!.run("lock"))}><MousePointer2 /></Tool>}
        {item.way.engine === "pc" && state === "running" && <Button size="xs" variant="ghost" onClick={() => void session.current?.tap("ControlLeft", "AltLeft", "Delete")}>Ctrl+Alt+Del</Button>}
        {has("disk") && item.preset === undefined && <Tool label="Download the disk with its changes" onClick={() => act(async () => { const { disk } = await session.current!.disk(); saveBlob(new Blob([disk as Uint8Array<ArrayBuffer>]), item.name.replace(/(\.\w+)?$/, "-changed.img")); })}><HardDriveDownload /></Tool>}
        {state === "running" && item.way.engine !== "web" && <Tool label="Save a picture" onClick={() => act(shot, "Picture saved")}><Camera /></Tool>}
        {has("key") && <Tool label="Show keys" pressed={keys} onClick={() => setKeys(!keys)}><Keyboard /></Tool>}
        <Tool label="Full screen" onClick={() => void box.current?.requestFullscreen?.().catch(() => setNote("This browser does not allow full screen here"))}><Maximize2 /></Tool>
        <Tool label="Close" onClick={() => void close()} disabled={busy}><X /></Tool>
      </header>
      <div className="relative min-h-0 flex-1 bg-black" style={{ aspectRatio: "4 / 3", maxHeight: "calc(100dvh - 11rem)" }}>
        {payload && <iframe ref={frame} title={`${item.title} screen`} src={frameUrl(bridge)} sandbox={LAUNCH_SANDBOX} allow="fullscreen; autoplay; gamepad" className="absolute inset-0 size-full border-0" data-testid="launch-frame" />}
        {state !== "running" && (
          <div className="absolute inset-0 grid place-items-center bg-black/80 p-6 text-center text-sm text-white" role={state === "failed" ? "alert" : "status"} data-testid="launch-state">
            {state === "failed" ? <div className="max-w-md space-y-3"><p className="font-medium">It did not start</p><p className="text-white/80">{error}</p></div>
              : state === "ended" ? <p>The program ended.</p>
              : <div className="w-72 max-w-full space-y-3"><p>{status}</p>{done && done.done < done.total && <><Progress value={(done.done / done.total) * 100} /><p className="text-xs text-white/70">{mb(done.done)} of {mb(done.total)}. Kept for next time.</p></>}</div>}
          </div>
        )}
      </div>
      {keys && has("key") && <div className="flex flex-wrap gap-1.5 border-t border-line p-2" role="group" aria-label="Keys">{pad.map(([label, code]) => <button key={code} type="button" className="min-h-11 min-w-11 touch-none select-none rounded-lg border border-line bg-overlay px-3 text-sm active:bg-accent active:text-on-accent" {...press(code)}>{label}</button>)}</div>}
    </section>
  );
}
export function Tool({ label, children, pressed, ...p }: { label: string; children: ReactNode; pressed?: boolean; onClick: () => void; disabled?: boolean }) {
  return <Button size="icon-sm" variant="ghost" aria-label={label} title={label} aria-pressed={pressed} className={cn(pressed && "bg-overlay")} {...p}>{children}</Button>;
}
