import { useEffect, useRef } from "react";

/** Read theme colours at runtime so the animation follows theme/accent changes. */
export function themeColors(): string[] {
  const cs = getComputedStyle(document.documentElement);
  return ["--accent", "--teal", "--info"].map((v) => cs.getPropertyValue(v).trim()).filter(Boolean);
}

const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * A lightweight flow-field: particles drift along a slowly changing angle field and leave fading trails in the theme's accent colours.
 * Decorative only (aria-hidden, pointer-events: none). Paused while the tab is hidden; a single static frame under reduced motion.
 */
export function HeroCanvas({ className = "" }: { className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current; const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    let w = 0, h = 0, raf = 0, last = 0, t = Math.random() * 100;
    let colors = themeColors();
    type P = { x: number; y: number; c: number; life: number };
    let ps: P[] = [];
    const spawn = (p?: P): P => Object.assign(p ?? ({} as P), { x: Math.random() * w, y: Math.random() * h, c: Math.floor(Math.random() * 3), life: 80 + Math.random() * 160 });
    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2); const r = canvas.getBoundingClientRect();
      w = Math.max(1, r.width); h = Math.max(1, r.height);
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ps = Array.from({ length: Math.min(160, Math.round((w * h) / 4200)) }, () => spawn());
    };
    const angle = (x: number, y: number) => (Math.sin(x * 0.0042 + t * 0.6) + Math.cos(y * 0.0051 - t * 0.45) + Math.sin((x + y) * 0.0023 + t * 0.3)) * Math.PI * 0.7;
    const step = (fade: boolean) => {
      if (fade) { ctx.globalCompositeOperation = "destination-out"; ctx.fillStyle = "rgba(0,0,0,0.07)"; ctx.fillRect(0, 0, w, h); ctx.globalCompositeOperation = "source-over"; }
      ctx.lineWidth = 1.2; ctx.globalAlpha = 0.55;
      for (const p of ps) {
        const a = angle(p.x, p.y); const nx = p.x + Math.cos(a) * 1.4; const ny = p.y + Math.sin(a) * 1.4;
        ctx.strokeStyle = colors[p.c % colors.length] ?? "#8b7bff";
        ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(nx, ny); ctx.stroke();
        p.x = nx; p.y = ny; p.life--;
        if (p.life <= 0 || p.x < -4 || p.y < -4 || p.x > w + 4 || p.y > h + 4) spawn(p);
      }
      ctx.globalAlpha = 1; t += 0.004;
    };
    const staticFrame = () => { ctx.clearRect(0, 0, w, h); for (let i = 0; i < 90; i++) step(false); };
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      if (now - last < 1000 / 60 - 1) return; // ~60 fps cap (high-refresh displays)
      last = now; step(true);
    };
    const start = () => { cancelAnimationFrame(raf); if (reducedMotion()) staticFrame(); else if (!document.hidden) raf = requestAnimationFrame(loop); };
    const onVis = () => { if (document.hidden) cancelAnimationFrame(raf); else start(); };
    resize(); start();
    const ro = new ResizeObserver(() => { resize(); start(); }); ro.observe(canvas);
    const mo = new MutationObserver(() => { colors = themeColors(); if (reducedMotion()) staticFrame(); });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["style", "data-theme", "class"] });
    const mq = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null;
    mq?.addEventListener("change", start);
    document.addEventListener("visibilitychange", onVis);
    return () => { cancelAnimationFrame(raf); ro.disconnect(); mo.disconnect(); mq?.removeEventListener("change", start); document.removeEventListener("visibilitychange", onVis); };
  }, []);
  return (
    <canvas
      ref={ref}
      aria-hidden="true"
      data-testid="hero-canvas"
      className={`pointer-events-none absolute inset-0 size-full opacity-50 [mask-image:radial-gradient(75%_90%_at_50%_10%,black,transparent)] ${className}`}
      style={{ pointerEvents: "none" }}
    />
  );
}
