/** Runs one program on a browser engine, in an isolated frame, and keeps its saves. */
import { useCallback, useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { Camera, ExternalLink, HardDriveDownload, Keyboard, Maximize2, Minimize2, MousePointer2, Pause, Play, RotateCcw, Save, X } from "lucide-react";
import { LAUNCH_SANDBOX, LaunchSession, type LaunchPayload } from "@omniforge/core";
import { Button, Progress } from "@/components/ui/primitives";
import { useApp } from "@/lib/store";
import { library, type LaunchItem } from "@/lib/launch/library";
import { canFull } from "@/lib/launch/fullscreen";
import { launchFrame, startItem } from "@/lib/launch/run";
import { hold, openTab, tabLabel } from "@/lib/launch/tab";
import { useFullScreen } from "@/lib/launch/useFullScreen";
import { cn } from "@/lib/utils";

const AUTOSAVE_MS = 60_000;
const mb = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)} MB` : `${Math.max(1, Math.round(n / 1000))} KB`);
export function saveBlob(blob: Blob, name: string) { const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60_000); }

/** Keys a phone or a browser shortcut would swallow. Held for as long as the button is. */
const PAD: Record<string, [string, string][]> = {
  pc: [["Esc", "Escape"], ["Tab", "Tab"], ["Enter", "Enter"], ["Space", "Space"], ["Ctrl", "ControlLeft"], ["Alt", "AltLeft"], ["Shift", "ShiftLeft"], ["F1", "F1"], ["F2", "F2"], ["F5", "F5"], ["F8", "F8"], ["F10", "F10"], ["Y", "KeyY"], ["N", "KeyN"], ["←", "ArrowLeft"], ["↑", "ArrowUp"], ["↓", "ArrowDown"], ["→", "ArrowRight"]],
  rae: [["←", "ArrowLeft"], ["↑", "ArrowUp"], ["↓", "ArrowDown"], ["→", "ArrowRight"], ["A", "KeyX"], ["B", "KeyZ"], ["X", "KeyS"], ["Y", "KeyA"], ["Start", "Enter"], ["Select", "ShiftRight"]],
};

export function Player({ item, file, fresh, discs, alone, onClose }: { item: LaunchItem; file?: Blob; /** Start from the beginning, keeping saved games. */ fresh?: boolean; discs?: { media: "cdrom" | "disk" | "floppy"; name: string; file: Blob }[]; /** The player is the whole page: a tab or window of its own. */ alone?: boolean; onClose: () => void }) {
  const bridge = useApp((s) => s.bridge); const box = useRef<HTMLDivElement>(null); const frame = useRef<HTMLIFrameElement>(null); const session = useRef<LaunchSession | null>(null);
  const [payload, setPayload] = useState<LaunchPayload | null>(null); const [status, setStatus] = useState("Getting ready"); const [done, setDone] = useState<{ done: number; total: number } | null>(null);
  const [state, setState] = useState<"loading" | "running" | "failed" | "ended">("loading"); const [error, setError] = useState(""); const [can, setCan] = useState<string[]>([]); const [paused, setPaused] = useState(false);
  const [note, setNote] = useState(""); const [busy, setBusy] = useState(false); const [keys, setKeys] = useState(() => matchMedia("(pointer: coarse)").matches);
  const { cover, full, big, toggle } = useFullScreen(box, alone); const side = useMedia("(orientation: landscape) and (max-height: 500px)") && big;
  const web = useRef<Record<string, string> | null>(null); const last = useRef<Promise<unknown>>(undefined); const webTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    const ctl = new AbortController(); let free = () => {}; setPayload(null); setState("loading"); setError(""); setDone(null); setStatus("Getting ready");
    void (async () => {
      try {
        free = await hold(item.id, ctl.signal, () => setStatus("This program is open in another tab. Close it there, and it continues here."));
        const saves = await library.saves(item.id); if (fresh) delete saves.state;
        setPayload(await startItem(item, { file, saves, bridge, discs, signal: ctl.signal, onProgress: (p) => { setDone(p); setStatus(p.done < p.total ? "Downloading the engine" : "Checking the engine"); } }));
      } catch (e) { if (!ctl.signal.aborted) { setError((e as Error).message); setState("failed"); } }
    })();
    return () => { ctl.abort(); void Promise.resolve(last.current).then(() => free()); }; // the next page may start it once the last write is done
  }, [item.id]); // eslint-disable-line react-hooks/exhaustive-deps -- one start per opened program

  useEffect(() => {
    if (!payload || !frame.current) return;
    const s = new LaunchSession(frame.current, payload, {
      onStatus: setStatus, onError: (t) => { setError(t); setState("failed"); }, onExit: () => setState("ended"),
      onStarted: (c) => { setCan(c); setState("running"); s.focus(); },
      onWebStore: (d) => { web.current = d; clearTimeout(webTimer.current); webTimer.current = setTimeout(() => { web.current = null; void library.save(item.id, { webStore: d }).catch(() => {}); }, 800); },
    });
    session.current = s; return () => { s.dispose(); session.current = null; clearTimeout(webTimer.current); if (web.current) last.current = library.save(item.id, { webStore: web.current }).catch(() => {}); };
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
  useEffect(() => { if (!alone) box.current?.scrollIntoView({ block: "nearest" }); }, [alone]); // on a phone it may start below the fold
  const pad = item.way.engine === "retro" ? PAD.rae! : PAD.pc!; const has = (k: string) => state === "running" && can.includes(k);
  const tab = async () => {
    setBusy(true); setNote("");
    try {
      await openTab(item.title, (t) => `#/play/${item.id}?hand=${t}`, async () => { if (state === "running") { setNote("Saving"); await save(true); } if (web.current) { const d = web.current; web.current = null; await library.save(item.id, { webStore: d }); } return { item, file, discs, fresh: state === "running" ? false : fresh }; }, onClose);
    } catch (e) { setNote((e as Error).message); setBusy(false); }
  };

  return (
    <section ref={box} aria-label={`${item.title} running`} data-testid="launch-player" className={cn("flex scroll-mb-24 scroll-mt-2 overflow-hidden bg-surface lg:scroll-mb-2", side ? "flex-row" : "flex-col", big ? "size-full" : "rounded-xl border border-line", cover && COVER)}>
      <Bar side={side} title={item.title} hint={item.name} note={note} window={<>
        {!alone && <Tool label={tabLabel()} disabled={busy} onClick={() => void tab()}><ExternalLink /></Tool>}
        <FullTool full={full} alone={alone} onClick={() => void toggle()} />
        <Tool label="Close" onClick={() => void close()} disabled={busy}><X /></Tool></>}>
        {(has("state") || has("files") || has("sram")) && (side ? <Tool label="Save" disabled={busy} onClick={() => void act(() => save(true), "Saved")}><Save /></Tool> : <Button size="xs" className="pointer-coarse:h-10" icon={<Save />} loading={busy} onClick={() => act(() => save(true), "Saved")}>Save</Button>)}
        {has("pause") && <Tool label={paused ? "Resume" : "Pause"} onClick={() => act(async () => { await session.current!.run(paused ? "resume" : "pause"); setPaused(!paused); })}>{paused ? <Play /> : <Pause />}</Tool>}
        {has("reset") && <Tool label="Restart the program" onClick={() => act(() => session.current!.run("reset"))}><RotateCcw /></Tool>}
        {has("lock") && <Tool label="Capture the mouse (Esc frees it)" onClick={() => act(() => session.current!.run("lock"))}><MousePointer2 /></Tool>}
        {has("disk") && item.preset === undefined && <Tool label="Download the disk with its changes" onClick={() => act(async () => { const { disk } = await session.current!.disk(); saveBlob(new Blob([disk as Uint8Array<ArrayBuffer>]), item.name.replace(/(\.\w+)?$/, "-changed.img")); })}><HardDriveDownload /></Tool>}
        {state === "running" && item.way.engine !== "web" && <Tool label="Save a picture" onClick={() => act(shot, "Picture saved")}><Camera /></Tool>}
        {has("key") && <Tool label="Show keys" pressed={keys} onClick={() => setKeys(!keys)}><Keyboard /></Tool>}
      </Bar>
      <div className="relative min-h-0 min-w-0 flex-1 bg-black" style={big ? undefined : STAGE}>
        {payload && <iframe ref={frame} title={`${item.title} screen`} {...launchFrame(bridge)} sandbox={LAUNCH_SANDBOX} allow="fullscreen; autoplay; gamepad" className="absolute inset-0 size-full border-0" data-testid="launch-frame" />}
        {state !== "running" && (
          <div className="absolute inset-0 grid place-items-center overflow-auto bg-black/80 p-6 text-center text-sm text-white" role={state === "failed" ? "alert" : "status"} data-testid="launch-state">
            {state === "failed" ? <div className="max-w-md space-y-3 [overflow-wrap:anywhere]"><p className="font-medium">It did not start</p><p className="text-white/80">{error}</p></div>
              : state === "ended" ? <p>The program ended.</p>
              : <div className="w-72 max-w-full space-y-3"><p>{status}</p>{done && done.done < done.total && <><Progress value={(done.done / done.total) * 100} /><p className="text-xs text-white/70">{mb(done.done)} of {mb(done.total)}. Kept for next time.</p></>}</div>}
          </div>
        )}
      </div>
      {keys && has("key") && <div className={cn("flex shrink-0 flex-wrap content-start gap-1.5 border-line p-2", side ? "order-first w-48 overflow-y-auto border-r" : "border-t")} role="group" aria-label="Keys">
        {item.way.engine !== "retro" && <TypeBox session={session} />}
        {pad.map(([label, code]) => <button key={code} type="button" className={PADKEY} {...press(code)}>{label}</button>)}
        {item.way.engine === "pc" && <button type="button" className={PADKEY} onClick={() => void session.current?.tap("ControlLeft", "AltLeft", "Delete")}>Ctrl+Alt+Del</button>}
      </div>}
    </section>
  );
}
const PADKEY = "min-h-11 min-w-11 touch-none select-none rounded-lg border border-line bg-overlay px-3 text-sm active:bg-accent active:text-on-accent";
/** Over everything, inside the parts of the screen a notch or the home bar does not cover. */
export const COVER = "fixed inset-0 z-[60] pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)]";
/** A height, not an aspect ratio with a height limit: Safari then narrows the box and leaves the screen at the left. The program centres itself. */
export const STAGE = { flex: "none", height: "max(12rem, min(75vw, calc(100dvh - 11rem)))" } as const;

export function useMedia(q: string) { const [on, setOn] = useState(() => matchMedia(q).matches); useEffect(() => { const m = matchMedia(q); const f = () => setOn(m.matches); f(); m.addEventListener("change", f); return () => m.removeEventListener("change", f); }, [q]); return on; }

/** A field that brings up a phone's own keyboard and passes on what is typed. It always holds one space, so Backspace is noticed. */
function TypeBox({ session }: { session: { current: LaunchSession | null } }) {
  return <input aria-label="Type into the program" placeholder="Type here" autoCapitalize="off" autoCorrect="off" autoComplete="off" spellCheck={false} enterKeyHint="enter" className="h-11 w-28 min-w-0 flex-auto rounded-lg border border-line bg-bg px-3 text-base text-transparent caret-fg placeholder:text-faint"
    onFocus={(e) => { e.target.value = " "; }} onBlur={(e) => { e.target.value = ""; }} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void session.current?.type("\n"); } }}
    onInput={(e) => { const el = e.currentTarget; if ((e.nativeEvent as InputEvent).isComposing) return; const v = el.value; el.value = " "; if (!v) void session.current?.type("\b"); else void session.current?.type(v.startsWith(" ") ? v.slice(1) : v); }} />;
}

/** The player's controls. Title and window buttons on one row, the program's own beside them, or below on a phone, or down the side when the screen is low. */
export function Bar({ side, title, hint, note, window: win, children }: { side: boolean; title: string; hint?: string; note: string; window: ReactNode; children: ReactNode }) {
  if (side) return <header className="order-last flex w-12 shrink-0 flex-col items-center gap-1 overflow-y-auto border-l border-line py-1"><h2 className="sr-only">{title}</h2>{win}{children}<span aria-live="polite" className="max-w-full px-0.5 text-center text-[10px] text-muted [overflow-wrap:anywhere]" data-testid="launch-note">{note}</span></header>;
  return <header className="flex shrink-0 flex-wrap items-center gap-x-1.5 gap-y-1 border-b border-line px-3 py-2">
    <h2 className="min-w-0 flex-1 truncate text-sm font-medium" title={hint ?? title}>{title}</h2>
    <div className="flex shrink-0 items-center gap-1 sm:order-last">{win}</div>
    <div className="flex w-full min-w-0 flex-wrap items-center gap-1 empty:hidden sm:w-auto sm:justify-end"><span aria-live="polite" className="order-last min-w-0 text-[13px] text-muted empty:hidden sm:order-first" data-testid="launch-note">{note}</span>{children}</div>
  </header>;
}
export function FullTool({ full, alone, onClick }: { full: boolean; alone?: boolean; onClick: () => void }) {
  if (alone && !canFull()) return null; // it already has the whole window, and there is nothing larger here
  return <Tool label={full ? "Leave full screen" : "Full screen"} onClick={onClick}>{full ? <Minimize2 /> : <Maximize2 />}</Tool>;
}
export function Tool({ label, children, pressed, ...p }: { label: string; children: ReactNode; pressed?: boolean; onClick: () => void; disabled?: boolean }) {
  return <Button size="icon-sm" variant="ghost" aria-label={label} title={label} aria-pressed={pressed} className={cn("shrink-0 pointer-coarse:size-10", pressed && "bg-overlay")} {...p}>{children}</Button>;
}
