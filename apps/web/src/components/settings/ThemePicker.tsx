import { useState } from "react";
import { Check, Monitor, Moon, Mountain, Palette, RotateCcw, Sun } from "lucide-react";
import { ACCENTS, CUSTOM_ACCENT, DEFAULT_CUSTOM_ACCENT, SCENE_PAIRS, THEMES, TINT_MAX, resolveTheme, themeById, themeVars } from "@/lib/themes";
import { BACKGROUNDS, DEFAULT_BG_INTENSITY, backgroundKind } from "@/lib/backgrounds";
import { useApp } from "@/lib/store";
import { cn } from "@/lib/utils";
import { Button, Segmented } from "@/components/ui/primitives";
import { Switch } from "@/components/ui/overlay";
import { BackgroundLayer, useBgRenderer } from "@/components/fx/AppBackground";

const RENDERER_LABEL = { webgpu: "WebGPU", webgl: "WebGL", css: "CSS" } as const;
const DEFAULT_TINT = "#3b82f6";

/** Appearance: quick mode, a grid of themes drawn in their own colours, accent swatches (and a custom colour), a background tint, the app background and its live preview. All keyboard-accessible. */
export function ThemePicker() {
  const { settings, patchSettings } = useApp();
  const current = settings.themeId ?? settings.theme;
  const mode = current === "system" ? "system" : current === "light" ? "light" : current === "dark" ? "dark" : "custom";
  const effective = resolveTheme(current);
  const custom = { customAccent: settings.customAccent, tint: settings.bgTint };
  const resolved = themeVars(current, settings.accent, custom);
  const customColour = settings.customAccent ?? DEFAULT_CUSTOM_ACCENT;
  const [tintColour, setTintColour] = useState(settings.bgTint ?? DEFAULT_TINT);
  const bg = backgroundKind(settings.background);
  const intensity = settings.bgIntensity ?? DEFAULT_BG_INTENSITY;
  const motion = settings.bgMotion !== false;
  const renderer = useBgRenderer();
  const isDefault = (current === "dark" || current === undefined) && !settings.accent && !settings.customAccent && !settings.bgTint && bg === "none" && settings.bgIntensity === undefined && settings.bgMotion === undefined;
  const reset = () => patchSettings({ themeId: "dark", accent: null, customAccent: undefined, bgTint: null, background: undefined, bgIntensity: undefined, bgMotion: undefined });

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><p className="text-sm font-medium">Theme</p><p className="text-xs text-muted">Applies instantly and is remembered on this device. Every theme and accent meets WCAG AA contrast.</p></div>
        <div className="flex flex-wrap items-center gap-2">
          <div role="group" aria-label="Quick theme"><Segmented size="sm" value={mode} onChange={(v) => v !== "custom" && patchSettings({ themeId: v })} options={[{ value: "dark", label: <span className="flex items-center gap-1.5"><Moon className="size-3.5" />Dark</span> }, { value: "light", label: <span className="flex items-center gap-1.5"><Sun className="size-3.5" />Light</span> }, { value: "system", label: <span className="flex items-center gap-1.5"><Monitor className="size-3.5" />System</span> }]} /></div>
          <Button size="sm" variant="ghost" icon={<RotateCcw className="size-3.5" />} onClick={reset} disabled={isDefault}>Reset to default</Button>
        </div>
      </div>
      <div className="space-y-2" data-testid="scene-presets">
        <div className="flex items-center gap-2"><Mountain className="size-3.5 text-muted" aria-hidden /><p className="text-xs font-medium text-muted">Scenes</p><p className="text-xs text-faint">A theme and the moving 3D background made for it, in one click.</p></div>
        <div role="radiogroup" aria-label="Scene" className="flex flex-wrap gap-1.5">
          {SCENE_PAIRS.map((s) => { const t = themeById(s.theme); const v = themeVars(t.id, null).vars; const on = current === s.theme && bg === s.background; return (
            <button key={s.theme} role="radio" aria-checked={on} aria-label={`${s.label} scene`} title={`${t.label} theme with the ${s.label.toLowerCase()} background`}
              onClick={() => patchSettings({ themeId: s.theme, accent: null, background: s.background })}
              className={cn("flex h-9 items-center gap-2 rounded-full border pl-1 pr-3 text-xs font-medium transition", on ? "border-accent bg-accent-soft text-fg" : "border-line text-muted hover:text-fg")}>
              <span className="flex h-7 w-10 items-center justify-center gap-0.5 rounded-full" style={{ background: v.bg, border: `1px solid ${v.line}` }} aria-hidden>
                <span className="size-2 rounded-full" style={{ background: v.accent }} /><span className="size-2 rounded-full" style={{ background: v.teal }} /><span className="size-2 rounded-full" style={{ background: v.info }} />
              </span>
              {s.label}{on && <Check className="size-3.5 text-accent" aria-hidden />}
            </button>
          ); })}
        </div>
      </div>
      <div role="radiogroup" aria-label="Theme" className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
        {THEMES.map((t) => {
          const { vars } = themeVars(t.id, settings.accent, custom); const on = effective.id === t.id && current !== "system";
          return (
            <button key={t.id} role="radio" aria-checked={on} aria-label={`${t.label} theme`} onClick={() => patchSettings({ themeId: t.id })}
              className={cn("group overflow-hidden rounded-xl border text-left transition focus-visible:outline-2", on ? "border-accent ring-2 ring-accent/40" : "border-line hover:border-line-strong")}>
              <div className="flex h-14 gap-1.5 p-2" style={{ background: vars.bg }} aria-hidden>
                <div className="w-1/4 rounded-md" style={{ background: vars.surface, border: `1px solid ${vars.line}` }} />
                <div className="flex flex-1 flex-col gap-1 rounded-md p-1.5" style={{ background: vars.surface, border: `1px solid ${vars.line}` }}>
                  <div className="h-1.5 w-3/4 rounded-full" style={{ background: vars.fg }} /><div className="h-1.5 w-1/2 rounded-full" style={{ background: vars.muted }} />
                  <div className="mt-auto flex items-center gap-1"><div className="h-2 w-8 rounded-full" style={{ background: vars.accent }} /><div className="size-2 rounded-full" style={{ background: vars.teal }} /><div className="size-2 rounded-full" style={{ background: vars.info }} /></div>
                </div>
              </div>
              <div className="flex items-center justify-between gap-2 border-t border-line bg-surface px-2.5 py-1.5 text-[12px] font-medium"><span className="truncate">{t.label}</span>{on && <Check className="size-3.5 shrink-0 text-accent" aria-hidden />}</div>
            </button>
          );
        })}
      </div>

      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-xs font-medium text-muted">Accent colour</p>
          <div role="radiogroup" aria-label="Accent colour" className="flex flex-wrap items-center gap-1.5">
            <button role="radio" aria-checked={!settings.accent} onClick={() => patchSettings({ accent: null })} className={cn("h-8 rounded-full border px-3 text-xs font-medium", !settings.accent ? "border-accent bg-accent-soft text-fg" : "border-line text-muted hover:text-fg")}>Theme default</button>
            {ACCENTS.map((a) => { const on = settings.accent === a.id; const c = a[effective.mode]; return (
              <button key={a.id} role="radio" aria-checked={on} aria-label={`${a.label} accent`} title={a.label} onClick={() => patchSettings({ accent: a.id })}
                className={cn("grid size-8 place-items-center rounded-full border-2 transition", on ? "border-fg" : "border-transparent hover:border-line-strong")}>
                <span className="grid size-6 place-items-center rounded-full" style={{ background: c.accent, color: c.fg }}>{on && <Check className="size-3.5" aria-hidden />}</span>
              </button>
            ); })}
            <button role="radio" aria-checked={settings.accent === CUSTOM_ACCENT} aria-label="Custom accent" onClick={() => patchSettings({ accent: CUSTOM_ACCENT, customAccent: customColour })}
              className={cn("flex h-8 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium", settings.accent === CUSTOM_ACCENT ? "border-accent bg-accent-soft text-fg" : "border-line text-muted hover:text-fg")}>
              <span className="size-4 rounded-full border border-line" style={{ background: settings.accent === CUSTOM_ACCENT ? resolved.vars.accent : customColour }} aria-hidden />Custom
            </button>
            <label className="relative grid size-8 cursor-pointer place-items-center rounded-full border border-line text-muted hover:text-fg" title="Pick a custom accent colour">
              <Palette className="size-4" aria-hidden />
              <input type="color" aria-label="Custom accent colour" value={customColour} onChange={(e) => patchSettings({ accent: CUSTOM_ACCENT, customAccent: e.target.value })} className="absolute inset-0 cursor-pointer opacity-0" />
            </label>
          </div>
        </div>
        {settings.accent === CUSTOM_ACCENT && (
          <p role="status" className="text-xs text-muted" data-testid="custom-accent-note">
            {resolved.accentAdjusted
              ? <>Your colour <code className="font-mono">{resolved.accentAdjusted.from}</code> was {effective.mode === "dark" ? "lightened" : "darkened"} to <code className="font-mono">{resolved.accentAdjusted.to}</code> so text in it reads at 4.5:1 on this theme.</>
              : <>Custom accent <code className="font-mono">{resolved.vars.accent}</code> meets 4.5:1 on this theme as it is.</>}
            {" "}Text on it is {resolved.vars["accent-fg"] === "#000000" ? "black" : "white"}.
          </p>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <p className="text-xs font-medium text-muted">Background tint</p>
        <Switch checked={!!settings.bgTint} onCheckedChange={(v) => patchSettings({ bgTint: v ? tintColour : null })} aria-label="Background tint" />
        <label className={cn("flex h-8 cursor-pointer items-center gap-2 rounded-full border border-line px-2.5 text-xs", !settings.bgTint && "opacity-60")}>
          <span className="size-4 rounded-full border border-line" style={{ background: tintColour }} aria-hidden />
          <span className="font-mono text-muted">{tintColour}</span>
          <input type="color" aria-label="Background tint colour" value={tintColour} onChange={(e) => { setTintColour(e.target.value); patchSettings({ bgTint: e.target.value }); }} className="sr-only" />
        </label>
        {settings.bgTint && resolved.tintStrength !== undefined && resolved.tintStrength < TINT_MAX && (
          <p className="text-xs text-muted" role="status">{resolved.tintStrength > 0 ? `Applied at ${Math.round(resolved.tintStrength * 100)}%: more would lower text contrast below AA on this theme.` : "This theme has no contrast to spare for a tint, so it is not applied."}</p>
        )}
      </div>

      <div className="space-y-3">
        <div><p className="text-sm font-medium">Background</p><p className="text-xs text-muted">Shown behind the app under a veil of the theme's own background colour, so text keeps its contrast. The 3D ones start only when chosen.</p></div>
        <div className="grid gap-3 md:grid-cols-[1fr_minmax(0,18rem)]">
          <div className="space-y-3">
            <div role="radiogroup" aria-label="Background" className="flex flex-wrap gap-1.5">
              {BACKGROUNDS.map((b) => { const on = bg === b.id; return (
                <button key={b.id} role="radio" aria-checked={on} aria-label={`${b.label} background`} title={b.hint} onClick={() => patchSettings({ background: b.id === "none" ? undefined : b.id })}
                  className={cn("h-8 rounded-full border px-3 text-xs font-medium transition", on ? "border-accent bg-accent-soft text-fg" : "border-line text-muted hover:text-fg")}>{b.label}{b.three && <span className="ml-1 text-[10px] text-faint">3D</span>}</button>
              ); })}
            </div>
            <div className={cn("grid gap-3 sm:grid-cols-2", bg === "none" && "opacity-60")}>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs"><span className="font-medium text-muted">Intensity</span><span className="font-mono text-faint">{intensity}</span></div>
                <input type="range" min={0} max={100} step={5} value={intensity} disabled={bg === "none"} onChange={(e) => patchSettings({ bgIntensity: Number(e.target.value) })} aria-label="Background intensity" className="h-5 w-full cursor-pointer accent-accent disabled:cursor-default" />
              </div>
              <div className="flex items-center justify-between gap-3 text-xs">
                <div><p className="font-medium text-muted">Motion</p><p className="text-faint">Still when your system asks for reduced motion.</p></div>
                <Switch checked={motion} disabled={bg === "none"} onCheckedChange={(v) => patchSettings({ bgMotion: v ? undefined : false })} aria-label="Background motion" />
              </div>
            </div>
            {bg !== "none" && <p className="text-xs text-muted" data-testid="bg-renderer-label">Renderer: <span className="font-medium text-fg">{renderer ? RENDERER_LABEL[renderer] : "starting…"}</span>{renderer === "css" && BACKGROUNDS.find((b) => b.id === bg)?.three && " (3D is not available here, so a gradient is shown)"}</p>}
          </div>
          <div className="relative h-36 overflow-hidden rounded-xl border border-line bg-bg" data-testid="background-preview-frame">
            {bg !== "none" && <BackgroundLayer kind={bg} intensity={intensity} motion={motion} className="absolute inset-0" testId="background-preview" />}
            <div className="relative flex h-full flex-col justify-end gap-1 p-3">
              <p className="text-[13px] font-semibold">Preview</p>
              <p className="text-xs text-muted">Muted text stays readable. <span className="text-accent">Accent link</span></p>
              <p className="text-[11px] text-faint">{bg === "none" ? "No background" : BACKGROUNDS.find((b) => b.id === bg)?.hint}</p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
