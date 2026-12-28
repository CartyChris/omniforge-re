import { useEffect, useState } from "react";
import { Plus, RotateCcw, SlidersHorizontal, X } from "lucide-react";
import { PERSONAS, type Persona, type Steering } from "@omniforge/core";
import { syncPluginPersonas } from "@/lib/steering";
import { useSteering } from "@/lib/steering";
import { cn } from "@/lib/utils";
import { Button, Input, Segmented, Textarea } from "@/components/ui/primitives";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/overlay";

type Effort = NonNullable<Steering["reasoning"]> | "default";

/** A number input that keeps what the user is typing ("0.", "") and commits parseable values. */
function NumberField({ value, onCommit, label, placeholder, min, max, step, className }: { value?: number; onCommit: (v: number | undefined) => void; label: string; placeholder?: string; min?: number; max?: number; step?: number; className?: string }) {
  const [draft, setDraft] = useState(value === undefined ? "" : String(value));
  useEffect(() => { setDraft((d) => (d.trim() !== "" && Number(d) === value ? d : value === undefined ? "" : String(value))); }, [value]);
  return <Input type="number" inputMode="decimal" aria-label={label} placeholder={placeholder} min={min} max={max} step={step} value={draft} className={cn("h-8", className)}
    onChange={(e) => { const v = e.target.value; setDraft(v); if (v.trim() === "") onCommit(undefined); else if (Number.isFinite(Number(v))) onCommit(Number(v)); }} />;
}

/**
 * Model steering: temperature, output budget, reasoning effort, persona, custom system prompt and notes.
 * With a scopeId the user can steer just this conversation or change the default for all of them.
 */
export function SteeringPanel({ scopeId, scopeLabel = "This chat", className, align = "end" }: { scopeId?: string; /** what the scope is called in the "This chat / Default for all" switch */ scopeLabel?: string; className?: string; align?: "start" | "center" | "end" }) {
  const { steering, global, own, active, put, reset } = useSteering(scopeId);
  const [personas, setPersonas] = useState<Persona[]>(PERSONAS);
  useEffect(() => { let live = true; void syncPluginPersonas().then((l) => { if (live) setPersonas(l); }); return () => { live = false; }; }, []);
  const [target, setTarget] = useState<"scope" | "global">(scopeId ? "scope" : "global");
  const [note, setNote] = useState("");
  const scoped = target === "scope" && !!scopeId;
  const cur: Steering = scoped ? own ?? {} : global;
  const inherited: Steering = scoped ? global : {};
  const set = (patch: Partial<Steering>) => put(scoped ? scopeId : undefined, { ...cur, ...patch });
  const addNote = () => { const n = note.trim(); if (!n) return; set({ notes: [...(cur.notes ?? []), n] }); setNote(""); };
  const effort: Effort = cur.reasoning ?? "default";
  const summary = [steering.temperature !== undefined && `T ${steering.temperature}`, steering.persona && personas.find((p) => p.id === steering.persona)?.label, steering.notes?.length && `${steering.notes.length} note${steering.notes.length === 1 ? "" : "s"}`].filter(Boolean).join(" · ");

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button size="sm" variant={active ? "primary" : "secondary"} className={className} icon={<SlidersHorizontal className="size-3.5" />} title={active ? `Steering: ${summary || "custom"}` : "Steer how the model behaves"} data-testid="steer-button">Steering</Button>
      </PopoverTrigger>
      <PopoverContent align={align} className="max-h-[min(80dvh,40rem)] w-[min(24rem,calc(100vw-1.5rem))] space-y-3 overflow-y-auto" aria-label="Model steering">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-[13px] font-semibold text-fg">Model steering</h3>
          <Button size="sm" variant="ghost" icon={<RotateCcw className="size-3.5" />} onClick={() => reset(scoped ? scopeId : undefined)}>Reset</Button>
        </div>
        {scopeId && <Segmented size="sm" value={target} onChange={setTarget} options={[{ value: "scope", label: scopeLabel }, { value: "global", label: "Default for all" }]} />}

        <fieldset className="space-y-1.5">
          <legend className="text-xs font-medium text-muted">Temperature</legend>
          <div className="flex items-center gap-2">
            <input type="range" min={0} max={2} step={0.05} aria-label="Temperature slider" disabled={cur.temperature === undefined} value={cur.temperature ?? inherited.temperature ?? 0.7} onChange={(e) => set({ temperature: Number(e.target.value) })} className="h-5 min-w-0 flex-1 accent-[var(--color-accent)] disabled:opacity-50" />
            <NumberField label="Temperature" value={cur.temperature} placeholder={inherited.temperature !== undefined ? String(inherited.temperature) : "default"} min={0} max={2} step={0.05} onCommit={(v) => set({ temperature: v })} className="w-24" />
          </div>
          <label className="flex items-center gap-1.5 text-xs text-muted"><input type="checkbox" checked={cur.temperature === undefined} onChange={(e) => set({ temperature: e.target.checked ? undefined : inherited.temperature ?? 0.7 })} />Use the default{scoped && inherited.temperature !== undefined ? ` (${inherited.temperature})` : ""}</label>
        </fieldset>

        <div className="space-y-1.5">
          <div className="text-xs font-medium text-muted" id="steer-max">Max output tokens</div>
          <NumberField label="Max output tokens" value={cur.maxTokens} placeholder={inherited.maxTokens !== undefined ? String(inherited.maxTokens) : "default"} min={1} step={256} onCommit={(v) => set({ maxTokens: v === undefined ? undefined : Math.max(1, Math.round(v)) })} />
        </div>

        <div className="space-y-1.5">
          <div className="text-xs font-medium text-muted">Reasoning effort</div>
          <Segmented<Effort> size="sm" className="flex w-full flex-wrap" value={effort} onChange={(v) => set({ reasoning: v === "default" ? undefined : v })} options={(["default", "off", "low", "medium", "high"] as const).map((v) => ({ value: v, label: v === "default" ? "Default" : v[0]!.toUpperCase() + v.slice(1) }))} />
        </div>

        <div className="space-y-1.5">
          <div className="text-xs font-medium text-muted">Persona</div>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Persona">
            {personas.map((p) => { const on = cur.persona === p.id; return <button key={p.id} type="button" aria-pressed={on} title={p.system} onClick={() => set({ persona: on ? undefined : p.id })} className={cn("rounded-full border px-2.5 py-1 text-xs font-medium transition", on ? "border-accent bg-accent-soft text-fg" : "border-line text-muted hover:border-line-strong hover:text-fg")}>{p.label}</button>; })}
          </div>
          {scoped && !cur.persona && inherited.persona && <p className="text-[11px] text-muted">Default persona: {personas.find((p) => p.id === inherited.persona)?.label}</p>}
        </div>

        <div className="space-y-1.5">
          <div className="text-xs font-medium text-muted">Custom system prompt</div>
          <Textarea aria-label="Custom system prompt" rows={3} value={cur.systemPrompt ?? ""} placeholder="Extra instructions, added after the built-in rules" onChange={(e) => set({ systemPrompt: e.target.value })} className="text-xs" />
        </div>

        <div className="space-y-1.5">
          <div className="text-xs font-medium text-muted">Steering notes</div>
          <form className="flex gap-1.5" onSubmit={(e) => { e.preventDefault(); addNote(); }}>
            <Input aria-label="New steering note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Prefer Tailwind" className="h-8 flex-1" />
            <Button type="submit" size="sm" icon={<Plus className="size-3.5" />} disabled={!note.trim()}>Add note</Button>
          </form>
          {(cur.notes?.length || (scoped && inherited.notes?.length)) ? (
            <ul className="flex flex-wrap gap-1.5" aria-label="Steering notes">
              {scoped && inherited.notes?.map((n) => <li key={`g:${n}`} className="rounded-full border border-dashed border-line px-2.5 py-1 text-xs text-muted" title="From the default for all chats">{n}</li>)}
              {cur.notes?.map((n, i) => <li key={`${i}:${n}`} className="flex max-w-full items-center gap-1 rounded-2xl border border-line bg-bg py-0.5 pl-2.5 pr-1 text-xs text-fg"><span className="min-w-0 [overflow-wrap:anywhere]">{n}</span><button type="button" aria-label={`Remove note ${n}`} className="grid size-5 shrink-0 place-items-center rounded-full text-muted hover:bg-overlay hover:text-fg" onClick={() => set({ notes: cur.notes!.filter((_, j) => j !== i) })}><X className="size-3" /></button></li>)}
            </ul>
          ) : null}
        </div>
        <p className="text-[11px] leading-snug text-muted">Your text is added after OmniForge's security rules, which always come first. Temperature is left out for models that refuse it alongside reasoning.</p>
      </PopoverContent>
    </Popover>
  );
}
