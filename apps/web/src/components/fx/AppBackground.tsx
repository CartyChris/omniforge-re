import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import { useApp } from "@/lib/store";
import { DEFAULT_BG_INTENSITY, backgroundKind, bgRenderer, drawPalette, isThreeKind, revealFor, safeReveal, type BackgroundKind, type RendererKind } from "@/lib/backgrounds";
import { cn } from "@/lib/utils";
import type { BgEngine, BgPalette } from "./bg3d/engine";
import { afterLoss } from "./bg3d/pace";

const READ = ["bg", "surface", "fg", "muted", "faint", "accent", "teal", "info"] as const;
const readVars = () => { const cs = getComputedStyle(document.documentElement); return Object.fromEntries(READ.map((k) => [k, cs.getPropertyValue(`--${k}`).trim()])) as Record<string, string>; };

/** The current theme colours, re-read whenever <html>'s theme attributes or variables change. */
function useThemeVars(): Record<string, string> {
  const [vars, setVars] = useState(readVars);
  useEffect(() => {
    let raf = 0;
    const mo = new MutationObserver(() => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => setVars((prev) => { const next = readVars(); return READ.every((k) => prev[k] === next[k]) ? prev : next; })); });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["style", "data-theme", "data-palette"] });
    return () => { cancelAnimationFrame(raf); mo.disconnect(); };
  }, []);
  return vars;
}
function useReducedMotion(): boolean {
  const q = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null;
  return useSyncExternalStore((cb) => { q?.addEventListener("change", cb); return () => q?.removeEventListener("change", cb); }, () => !!q?.matches, () => false);
}
export const useBgRenderer = () => useSyncExternalStore(bgRenderer.subscribe, bgRenderer.get, () => null);

/** The app's background, behind everything (fixed, below the content, no pointer events, hidden from assistive tech). Renders nothing for "none". */
export function AppBackground() {
  const s = useApp((st) => st.settings);
  const kind = backgroundKind(s.background);
  if (kind === "none") return null;
  return <BackgroundLayer kind={kind} intensity={s.bgIntensity ?? DEFAULT_BG_INTENSITY} motion={s.bgMotion !== false} className="app-bg" testId="app-background" report />;
}

/**
 * One background: the CSS or 3D layer, then a scrim of the theme's own background colour at (1 − reveal) opacity, where reveal is the
 * share `safeReveal` allows for this theme scaled by intensity. Also used, smaller, as the live preview in Settings.
 */
export function BackgroundLayer({ kind, intensity, motion, className, testId, report }: { kind: Exclude<BackgroundKind, "none">; intensity: number; motion: boolean; className?: string; testId?: string; report?: boolean }) {
  const vars = useThemeVars();
  const reduced = useReducedMotion();
  const animate = motion && !reduced;
  const safe = useMemo(() => safeReveal(vars), [vars]);
  const reveal = revealFor(intensity, safe);
  const colors = useMemo(() => drawPalette(vars), [vars]);
  const palette = useMemo<BgPalette>(() => ({ bg: vars.bg || "#000000", colors: [colors[0] ?? vars.bg!, colors[1] ?? colors[0] ?? vars.bg!, colors[2] ?? colors[0] ?? vars.bg!] }), [vars.bg, colors]);
  const three = isThreeKind(kind);
  const host = useRef<HTMLDivElement>(null);
  const engine = useRef<BgEngine | null>(null);
  const [renderer, setRenderer] = useState<RendererKind | null>(three ? null : "css");
  // latest values for the async start, without restarting the engine when they change
  const [restart, setRestart] = useState(0); const losses = useRef<number[]>([]);
  const live = useRef({ palette, animate }); live.current = { palette, animate };

  useEffect(() => {
    if (!three) { setRenderer("css"); return; }
    let cancelled = false, timer = 0; setRenderer(null);
    const el = host.current; if (!el) return;
    // the GPU took the context away (driver reset, sleep, too many tabs): show the CSS look, then start again on a new canvas
    const onLost = () => {
      if (cancelled) return;
      const next = afterLoss(losses.current, Date.now()); losses.current = next.times;
      engine.current?.dispose(); engine.current = null; setRenderer("css");
      if (next.retry) timer = window.setTimeout(() => setRestart((n) => n + 1), 1000);
    };
    import("./bg3d/engine")
      .then(({ startBackground }) => startBackground(el, { kind, palette: live.current.palette, animate: live.current.animate, onLost }))
      .then((e) => { if (cancelled) { e?.dispose(); return; } engine.current = e; setRenderer(e ? e.renderer : "css"); if (e) { e.setPalette(live.current.palette); e.setAnimate(live.current.animate); } })
      .catch(() => { if (!cancelled) setRenderer("css"); });
    return () => { cancelled = true; clearTimeout(timer); engine.current?.dispose(); engine.current = null; };
  }, [kind, three, restart]);
  useEffect(() => { engine.current?.setPalette(palette); }, [palette]);
  useEffect(() => { engine.current?.setAnimate(animate); }, [animate]);
  useEffect(() => { if (!report) return; bgRenderer.set(renderer); return () => bgRenderer.set(null); }, [report, renderer]);

  const style = { "--bg-c1": palette.colors[0], "--bg-c2": palette.colors[1], "--bg-c3": palette.colors[2] } as CSSProperties;
  const cssKind = kind === "grid" ? "grid" : "gradient"; // a 3D background that could not start shows the gradient
  return (
    <div aria-hidden="true" className={cn("bg-layer", className)} style={style} data-testid={testId} data-background={kind} data-renderer={renderer ?? "pending"} data-reveal={reveal.toFixed(2)}>
      {(!three || renderer === "css") && <div className={cn("bg-layer-fill", cssKind === "grid" ? "bg-css-grid" : "bg-css-gradient")} />}
      {three && <div ref={host} className="bg-layer-fill bg-canvas-host" />}
      <div className="bg-layer-fill bg-scrim" style={{ opacity: 1 - reveal }} />
    </div>
  );
}
