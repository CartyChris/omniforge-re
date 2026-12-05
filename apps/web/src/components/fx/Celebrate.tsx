import { useEffect, useRef, useState } from "react";
import { CELEBRATE_EVENT, useApp } from "@/lib/store";
import { themeColors } from "./HeroCanvas";

const DURATION = 1300; // ms, well under 1.5 s

/** Fire the celebration manually (the store fires it when a job flips to "done"). */
export const celebrate = () => window.dispatchEvent(new CustomEvent(CELEBRATE_EVENT));

/**
 * A short confetti burst on a full-screen canvas when an analysis finishes. Off when Settings → Celebrations is off or the OS asks for reduced motion.
 */
export function Celebrate() {
  const enabled = useApp((s) => s.settings.celebrations);
  const [run, setRun] = useState(0);
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const on = () => {
      if (!useApp.getState().settings.celebrations) return;
      if (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches) return;
      setRun((n) => n + 1);
    };
    window.addEventListener(CELEBRATE_EVENT, on);
    return () => window.removeEventListener(CELEBRATE_EVENT, on);
  }, []);

  useEffect(() => {
    if (!run) return;
    const canvas = ref.current; const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2); const w = window.innerWidth, h = window.innerHeight;
    canvas.width = w * dpr; canvas.height = h * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const colors = [...themeColors(), "#fbbf24", "#f472b6"];
    const ox = w / 2, oy = h * 0.42;
    const ps = Array.from({ length: 110 }, (_, i) => {
      const a = Math.random() * Math.PI * 2; const v = 4 + Math.random() * 9;
      return { x: ox, y: oy, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 4, r: Math.random() * Math.PI, vr: (Math.random() - 0.5) * 0.4, s: 4 + Math.random() * 5, c: colors[i % colors.length]! };
    });
    let raf = 0; const t0 = performance.now();
    const frame = (now: number) => {
      const k = (now - t0) / DURATION;
      ctx.clearRect(0, 0, w, h);
      if (k >= 1) { setRun(0); return; }
      ctx.globalAlpha = k < 0.6 ? 1 : 1 - (k - 0.6) / 0.4;
      for (const p of ps) {
        p.vy += 0.32; p.vx *= 0.985; p.vy *= 0.985; p.x += p.vx; p.y += p.vy; p.r += p.vr;
        ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.r); ctx.fillStyle = p.c; ctx.fillRect(-p.s / 2, -p.s / 4, p.s, p.s / 2); ctx.restore();
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [run]);

  if (!enabled || !run) return null;
  return <canvas ref={ref} aria-hidden="true" data-testid="celebrate" className="pointer-events-none fixed inset-0 z-[90] size-full" />;
}
