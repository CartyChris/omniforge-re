/**
 * Computer use: a real Linux machine (unkernel: the Linux kernel compiled to WebAssembly) on a small desktop: a dock and
 * draggable, resizable windows. You and the AI operator drive the same machine; testing recipes check things on it
 * without AI. The machine lives in lib/computer/machine.ts, so it keeps running when you leave the page.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Bot, Cpu, FlaskConical, FolderOpen, Info, Minus, Monitor, Power, SquareTerminal, X } from "lucide-react";
import { SectionTitle, StatusDot } from "@/components/ui/primitives";
import { useKept } from "@/lib/kept";
import { cn } from "@/lib/utils";
import { useComputer } from "@/lib/computer/machine";
import { DISTROS } from "@/lib/computer/distros";
import { fitWindow, resizeWindow } from "@/lib/computer/windows";
import { AboutApp, FilesApp, MachineApp, OperatorApp, RecipesApp, ScreenApp, SystemApp, TerminalApp } from "@/components/computer/apps";

type AppId = "machine" | "terminal" | "screen" | "files" | "system" | "operator" | "recipes" | "about";
interface Win { x: number; y: number; w: number; h: number; z: number; open: boolean }

const APPS: { id: AppId; title: string; icon: React.ComponentType<{ className?: string }>; C: React.ComponentType; w: number; h: number; x: number; y: number }[] = [
  { id: "machine", title: "Machine", icon: Power, C: MachineApp, x: 16, y: 16, w: 560, h: 520 },
  { id: "terminal", title: "Terminal", icon: SquareTerminal, C: TerminalApp, x: 600, y: 16, w: 720, h: 440 },
  { id: "screen", title: "Screen", icon: Monitor, C: ScreenApp, x: 640, y: 120, w: 560, h: 460 },
  { id: "files", title: "Files", icon: FolderOpen, C: FilesApp, x: 80, y: 120, w: 520, h: 420 },
  { id: "system", title: "System", icon: Cpu, C: SystemApp, x: 120, y: 80, w: 520, h: 440 },
  { id: "operator", title: "AI operator", icon: Bot, C: OperatorApp, x: 200, y: 60, w: 620, h: 560 },
  { id: "recipes", title: "Testing recipes", icon: FlaskConical, C: RecipesApp, x: 240, y: 40, w: 640, h: 580 },
  { id: "about", title: "About & licences", icon: Info, C: AboutApp, x: 300, y: 140, w: 520, h: 380 },
];
const OPEN_AT_START: AppId[] = ["machine", "terminal"];
const initialWins = (): Record<AppId, Win> => Object.fromEntries(APPS.map((a, i) => [a.id, { x: a.x, y: a.y, w: a.w, h: a.h, z: i + 1, open: OPEN_AT_START.includes(a.id) }])) as Record<AppId, Win>;

function useNarrow() {
  const q = "(max-width: 767px)";
  const [narrow, setNarrow] = useState(() => typeof matchMedia === "function" && matchMedia(q).matches);
  useEffect(() => { if (typeof matchMedia !== "function") return; const m = matchMedia(q); const f = () => setNarrow(m.matches); m.addEventListener("change", f); return () => m.removeEventListener("change", f); }, []);
  return narrow;
}

export default function ComputerUse() {
  const [wins, setWins] = useKept<Record<AppId, Win>>("computer.windows", initialWins);
  const desk = useRef<HTMLDivElement>(null);
  const narrow = useNarrow();
  const { status, booted } = useComputer();

  const top = useCallback((id: AppId) => setWins((w) => { const z = Math.max(...Object.values(w).map((x) => x.z)) + 1; return w[id].z === z - 1 ? w : { ...w, [id]: { ...w[id], z } }; }), [setWins]);
  const open = (id: AppId) => setWins((w) => { const z = Math.max(...Object.values(w).map((x) => x.z)) + 1; return { ...w, [id]: { ...w[id], open: true, z } }; });
  const close = (id: AppId) => setWins((w) => ({ ...w, [id]: { ...w[id], open: false } }));

  // a smaller browser window (or a size kept from a bigger one) must not leave a window out of reach
  useEffect(() => {
    const d = desk.current; if (!d || narrow) return;
    const fit = () => { const size = { width: d.clientWidth, height: d.clientHeight }; setWins((w) => { let changed = false; const next = { ...w }; for (const id of Object.keys(w) as AppId[]) { const f = fitWindow(w[id], size); if (f !== w[id]) { next[id] = f; changed = true; } } return changed ? next : w; }); };
    fit(); const ro = new ResizeObserver(fit); ro.observe(d);
    return () => ro.disconnect();
  }, [narrow, setWins]);

  // drag the title bar to move, the corner to resize; kept inside the desktop
  const drag = (id: AppId, mode: "move" | "resize") => (e: React.PointerEvent) => {
    if (narrow || e.button !== 0 || (e.target as HTMLElement).closest("button")) return;
    e.preventDefault(); top(id);
    const d = desk.current!.getBoundingClientRect(); const start = { ...wins[id] }; const sx = e.clientX; const sy = e.clientY;
    const el = e.currentTarget as HTMLElement; el.setPointerCapture(e.pointerId);
    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - sx; const dy = ev.clientY - sy;
      setWins((w) => {
        const cur = w[id];
        if (mode === "move") return { ...w, [id]: { ...cur, x: Math.max(0, Math.min(d.width - 80, start.x + dx)), y: Math.max(0, Math.min(d.height - 40, start.y + dy)) } };
        return { ...w, [id]: { ...cur, ...resizeWindow({ x: start.x, y: start.y, w: start.w, h: start.h }, dx, dy, d) } };
      });
    };
    const onUp = () => { el.removeEventListener("pointermove", onMove); el.removeEventListener("pointerup", onUp); el.removeEventListener("pointercancel", onUp); };
    el.addEventListener("pointermove", onMove); el.addEventListener("pointerup", onUp); el.addEventListener("pointercancel", onUp);
  };
  const nudge = (id: AppId, mode: "move" | "resize") => (e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 40 : 10; const k = e.key;
    const dx = k === "ArrowLeft" ? -step : k === "ArrowRight" ? step : 0; const dy = k === "ArrowUp" ? -step : k === "ArrowDown" ? step : 0;
    if (!dx && !dy) return; e.preventDefault();
    const d = desk.current!; const size = { width: d.clientWidth, height: d.clientHeight };
    setWins((w) => ({ ...w, [id]: mode === "move" ? fitWindow({ ...w[id], x: w[id].x + dx, y: w[id].y + dy }, size) : resizeWindow(w[id], dx, dy, size) }));
  };

  const openApps = APPS.filter((a) => wins[a.id]?.open);
  const tone = status === "running" ? "ok" : status === "error" ? "bad" : status === "off" ? "idle" : "warn";
  return (
    <div className="mx-auto flex w-full max-w-[1600px] flex-col gap-3 p-4 sm:p-6">
      <SectionTitle title="Computer use" sub="A real Linux machine in your browser (the kernel compiled to WebAssembly). Use it yourself, let the AI operator drive it, or run testing recipes on it."
        right={<span className="flex items-center gap-2 text-[13px] text-muted"><StatusDot tone={tone} pulse={status === "booting"} />{status === "running" && booted ? DISTROS[booted.distro].label : status === "booting" ? "Booting…" : status === "error" ? "Failed" : "Off"}</span>} />

      <nav aria-label="Computer apps" className="flex flex-wrap gap-1.5 rounded-xl border border-line bg-surface p-1.5">
        {APPS.map((a) => {
          const isOpen = !!wins[a.id]?.open;
          return (
            <button key={a.id} onClick={() => (isOpen ? top(a.id) : open(a.id))} aria-pressed={isOpen}
              className={cn("flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[13px] transition", isOpen ? "bg-overlay text-fg" : "text-muted hover:bg-overlay hover:text-fg")}>
              <a.icon className="size-4" />{a.title}{isOpen && <span className="size-1 rounded-full bg-accent" aria-hidden />}
            </button>
          );
        })}
      </nav>

      {narrow ? (
        <div className="flex flex-col gap-3">
          {openApps.map((a) => (
            <section key={a.id} aria-label={a.title} className="overflow-hidden rounded-xl border border-line bg-surface">
              <header className="flex items-center gap-2 border-b border-line px-3 py-2"><a.icon className="size-4 text-muted" /><h2 className="flex-1 text-[13px] font-semibold">{a.title}</h2>
                <button aria-label={`Close ${a.title}`} onClick={() => close(a.id)} className="rounded p-1 text-faint hover:text-fg"><X className="size-4" /></button></header>
              <div className={cn("min-w-0", a.id === "terminal" || a.id === "screen" ? "h-[60vh]" : "max-h-[75vh] overflow-auto")}><a.C /></div>
            </section>
          ))}
          {!openApps.length && <p className="text-center text-[13px] text-muted">Open an app from the bar above.</p>}
        </div>
      ) : (
        <div ref={desk} data-testid="desktop" className="relative h-[calc(100dvh-13rem)] min-h-[640px] overflow-hidden rounded-xl border border-line bg-[radial-gradient(ellipse_at_top,var(--color-overlay),transparent_70%)]">
          {!openApps.length && <p className="absolute inset-0 grid place-items-center text-[13px] text-muted">Open an app from the bar above.</p>}
          {openApps.map((a) => {
            const w = wins[a.id];
            return (
              <section key={a.id} role="dialog" aria-label={a.title} onPointerDownCapture={() => top(a.id)}
                style={{ left: w.x, top: w.y, width: w.w, height: w.h, zIndex: w.z }}
                className="absolute flex max-h-full max-w-full flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-2xl">
                <header onPointerDown={drag(a.id, "move")} className="flex shrink-0 cursor-move touch-none select-none items-center gap-2 border-b border-line bg-elevated px-3 py-1.5">
                  <a.icon className="size-4 text-muted" />
                  <h2 className="min-w-0 flex-1 truncate text-[13px] font-semibold">{a.title}</h2>
                  <button aria-label={`Move ${a.title} (arrow keys)`} title="Focus and use the arrow keys to move" onKeyDown={nudge(a.id, "move")} className="sr-only focus:not-sr-only focus:rounded focus:px-1 focus:text-[11px]">move</button>
                  <button aria-label={`Resize ${a.title} (arrow keys)`} title="Focus and use the arrow keys to resize" onKeyDown={nudge(a.id, "resize")} className="sr-only focus:not-sr-only focus:rounded focus:px-1 focus:text-[11px]">resize</button>
                  <button aria-label={`Minimise ${a.title}`} onClick={() => close(a.id)} className="rounded p-1 text-faint hover:text-fg"><Minus className="size-3.5" /></button>
                  <button aria-label={`Close ${a.title}`} onClick={() => close(a.id)} className="rounded p-1 text-faint hover:text-fg"><X className="size-3.5" /></button>
                </header>
                <div className="min-h-0 flex-1 overflow-auto"><a.C /></div>
                <div aria-hidden onPointerDown={drag(a.id, "resize")} className="absolute bottom-0 right-0 size-4 cursor-se-resize touch-none bg-[linear-gradient(135deg,transparent_50%,var(--color-line-strong)_50%)]" />
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
