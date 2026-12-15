import { useMemo, useSyncExternalStore, type CSSProperties } from "react";
import { Check, Sparkles } from "lucide-react";
import { themeVars } from "@/lib/themes";
import { BACKGROUNDS, DEFAULT_BG_INTENSITY, backgroundKind, drawPalette } from "@/lib/backgrounds";
import { DEFAULT_GLASS_STRENGTH, GLASS_PRESETS, glassBlocked, glassPreset, glassVars, type GlassReason } from "@/lib/glass";
import { useApp } from "@/lib/store";
import { cn } from "@/lib/utils";
import { BackgroundLayer } from "@/components/fx/AppBackground";

const QUERIES = ["(prefers-reduced-transparency: reduce)", "(prefers-contrast: more)", "(forced-colors: active)"];
/** Why the system draws glass solid here (live: follows the OS settings as they change). */
function useGlassBlocked(): GlassReason | null {
  return useSyncExternalStore((cb) => {
    const qs = typeof matchMedia === "function" ? QUERIES.map((q) => matchMedia(q)) : [];
    qs.forEach((q) => q.addEventListener("change", cb));
    return () => qs.forEach((q) => q.removeEventListener("change", cb));
  }, glassBlocked, () => null);
}
const BLOCKED: Record<GlassReason, string> = {
  transparency: "Your system asks for reduced transparency, so panels are drawn solid. Glass comes back when that setting is off.",
  contrast: "Your system asks for more contrast, so panels are drawn solid. Glass comes back when that setting is off.",
  "forced-colors": "Forced colours are on, so panels are drawn solid.",
  unsupported: "This browser cannot blur what is behind a panel (no backdrop-filter), so panels are drawn solid.",
};
const pct = (x: number) => `${Math.round(x * 100)}%`;

/** Settings → Appearance → Glass: the preset, its strength, what the readability floor did, and a live preview. */
export function GlassPicker() {
  const { settings, patchSettings } = useApp();
  const current = settings.themeId ?? settings.theme;
  const tv = themeVars(current, settings.accent, { customAccent: settings.customAccent, tint: settings.bgTint });
  const key = JSON.stringify(tv.vars);
  const preset = glassPreset(settings.glass);
  const strength = settings.glassStrength ?? DEFAULT_GLASS_STRENGTH;
  // every preset at the current strength, for the swatches (each is a few ms and cached per theme)
  const all = useMemo(() => GLASS_PRESETS.map((p) => glassVars(tv.vars, tv.mode, p.id, strength)), [key, tv.mode, strength]);
  const g = all.find((x) => x.preset === preset.id)!;
  const blocked = useGlassBlocked();
  const bg = backgroundKind(settings.background);
  const previewKind = bg === "grid" ? "grid" : "gradient";
  const swatch = useMemo(() => { const c = drawPalette(tv.vars); return { "--bg-c1": c[0], "--bg-c2": c[1] ?? c[0], "--bg-c3": c[2] ?? c[0] } as CSSProperties; }, [key]);

  return (
    <div className="space-y-3" data-testid="glass-settings" data-preset={preset.id} data-alpha={g.alpha.toFixed(2)} data-float-alpha={g.floatAlpha.toFixed(2)} data-floor={g.floor.toFixed(2)}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div><p className="flex items-center gap-1.5 text-sm font-medium"><Sparkles className="size-3.5 text-muted" aria-hidden />Glass</p>
          <p className="text-xs text-muted">Cards, the sidebar, the top bar, the composer, menus and dialogs turn to glass over the background. Text keeps its contrast: panels never get more see-through than this theme allows.</p></div>
      </div>
      <div role="radiogroup" aria-label="Glass style" className="grid grid-cols-3 gap-2 sm:grid-cols-6">
        {GLASS_PRESETS.map((p) => { const on = preset.id === p.id; const pv = all.find((x) => x.preset === p.id)!; return (
          <button key={p.id} role="radio" aria-checked={on} aria-label={`${p.label} glass`} title={p.hint} onClick={() => patchSettings({ glass: p.id === "off" ? undefined : p.id })}
            className={cn("overflow-hidden rounded-xl border text-left transition focus-visible:outline-2", on ? "border-accent ring-2 ring-accent/40" : "border-line hover:border-line-strong")}>
            <span className="relative block h-14 overflow-hidden bg-bg" aria-hidden {...(p.id !== "off" ? { "data-glass": p.id } : {})} style={{ ...swatch, ...Object.fromEntries(Object.entries(pv.vars).map(([k, v]) => [`--${k}`, v])) }}>
              <span className="bg-css-gradient absolute inset-0 opacity-90" />
              <span className="absolute left-1/2 top-1/2 size-5 -translate-x-[140%] -translate-y-[60%] rounded-full" style={{ background: tv.vars.accent }} />
              <span className={cn("absolute inset-x-2.5 bottom-2 top-3.5 flex flex-col justify-center gap-1 rounded-lg border border-line bg-surface px-2", p.id !== "off" && "glass glass-solo")}>
                <span className="h-1 w-3/4 rounded-full" style={{ background: tv.vars.fg }} /><span className="h-1 w-1/2 rounded-full" style={{ background: tv.vars.muted }} />
              </span>
            </span>
            <span className="flex items-center justify-between gap-1 border-t border-line px-2 py-1.5 text-[12px] font-medium"><span className="truncate">{p.label}</span>{on && <Check className="size-3.5 shrink-0 text-accent" aria-hidden />}</span>
          </button>
        ); })}
      </div>
      <div className="grid gap-3 md:grid-cols-[1fr_minmax(0,18rem)]">
        <div className="space-y-2.5">
          <div className={cn("space-y-1.5", !g.on && "opacity-60")}>
            <div className="flex items-center justify-between text-xs"><span className="font-medium text-muted">Strength</span><span className="font-mono text-faint">{strength}</span></div>
            <input type="range" min={0} max={100} step={5} value={strength} disabled={!g.on} onChange={(e) => patchSettings({ glassStrength: Number(e.target.value) })} aria-label="Glass strength" className="h-5 w-full cursor-pointer accent-accent disabled:cursor-default" />
          </div>
          {g.on ? (
            <div className="space-y-1 text-xs text-muted" data-testid="glass-readout">
              <p>{preset.hint}. Panels are <span className="font-medium text-fg">{pct(g.alpha)}</span> opaque with a {g.blur}px blur; menus and dialogs <span className="font-medium text-fg">{pct(g.floatAlpha)}</span>.</p>
              {g.target < g.floor - 0.001 && <p data-testid="glass-raised">Raised from {pct(g.target)}: on this theme text needs panels at least {pct(g.floor)} opaque to keep its contrast over the background.</p>}
              {g.floatAlpha > g.target + 0.001 && <p>Menus and dialogs can open over anything (page text, a website preview), so they stay at least {pct(g.floatFloor)} opaque.</p>}
              {(preset.sheen[g.mode] + preset.refract[g.mode] > 0 && g.sheenScale < 1) && <p>The sheen is drawn at {pct(g.sheenScale)} on this theme to leave contrast for the text.</p>}
              {preset.id === "tinted" && g.tintMix === 0 && <p>This theme has no contrast to spare for an accent tint, so the glass is untinted.</p>}
              {bg === "none" && <p>Glass shows the app background through it: choose a background above to see it at its best.</p>}
            </div>
          ) : <p className="text-xs text-muted">Off: solid panels, as before.</p>}
          {g.on && blocked && <p role="status" className="rounded-lg border border-warn/30 bg-warn/10 px-2.5 py-1.5 text-xs text-warn" data-testid="glass-system-note">{BLOCKED[blocked]}</p>}
        </div>
        <div className="relative h-40 overflow-hidden rounded-xl border border-line bg-bg" data-testid="glass-preview-frame">
          <BackgroundLayer kind={previewKind} intensity={settings.bgIntensity ?? DEFAULT_BG_INTENSITY} motion={false} className="absolute inset-0" />
          <div className="relative flex h-full items-end gap-2 p-3">
            <div className="glass glass-solo lift min-w-0 flex-1 rounded-xl border border-line bg-surface p-3" data-testid="glass-preview" title="Hover to see the sheen move">
              <p className="text-[13px] font-semibold">Glass panel</p>
              <p className="text-xs text-muted">Muted text stays readable. <span className="text-accent">Accent link</span></p>
              <p className="text-[11px] text-faint">Over the {BACKGROUNDS.find((b) => b.id === previewKind)?.label.toLowerCase()} background</p>
            </div>
            <div className="glass-float mb-6 w-24 shrink-0 rounded-lg border border-line bg-elevated p-1 text-[11px]" aria-hidden>
              <p className="rounded-md bg-overlay px-1.5 py-1">Menu item</p><p className="px-1.5 py-1 text-muted">Another</p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
