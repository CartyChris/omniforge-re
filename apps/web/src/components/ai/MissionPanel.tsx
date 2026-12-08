import { useState } from "react";
import { ArrowDown, ArrowUp, CheckCircle2, CircleAlert, CircleDashed, Flag, History, Loader2, Play, Plus, RotateCcw, Square, Trash2, X } from "lucide-react";
import { addCriterion, addStep, editCriterion, editStep, modelKey, moveStep, removeCriterion, removeStep, resetRun, restoreCheckpoint, type Criterion, type Mission, type ModelInfo, type StepStatus } from "@omniforge/core";
import { missionOf, patchScope, setMission, useMissionStore, useScope } from "@/lib/mission";
import { cn } from "@/lib/utils";
import { Badge, Button, Input, Textarea } from "@/components/ui/primitives";
import { Dialog, DialogContent, DialogTrigger, Select, Switch } from "@/components/ui/overlay";
import { VerifyReportView } from "./AnswerChecks";

const STEP: StepStatus[] = ["todo", "doing", "done", "blocked", "skipped"];
const critTone = (c: Criterion) => (c.status === "verified" ? "ok" : c.status === "failed" ? "bad" : c.status === "done" ? "info" : "neutral") as "ok" | "bad" | "info" | "neutral";
const statusTone: Record<Mission["status"], "ok" | "bad" | "warn" | "info" | "neutral"> = { draft: "neutral", running: "info", done: "ok", blocked: "warn", budget: "warn", stopped: "neutral", "needs-review": "warn", error: "bad" };

function NumberInput({ label, value, onChange, step = 1, min = 0 }: { label: string; value?: number; onChange: (v: number | undefined) => void; step?: number; min?: number }) {
  return <label className="space-y-1 text-xs text-muted"><span>{label}</span><Input type="number" aria-label={label} min={min} step={step} value={value ?? ""} onChange={(e) => onChange(e.target.value === "" ? undefined : Number(e.target.value))} className="h-8" /></label>;
}

/**
 * Mission mode: goal, testable done-criteria, constraints and the plan ledger for one scope (a chat or Build Studio),
 * with "Run until done" (when the host supports it), budgets, checkpoints and the last verification.
 */
export function MissionPanel({ scope, models = [], running = false, onRun, onStop, runLabel = "Run until done", contextInfo }: { scope: string; models?: ModelInfo[]; running?: boolean; onRun?: () => void; onStop?: () => void; runLabel?: string; contextInfo?: { used: number; budget: number; window: number; modelKey?: string } }) {
  const s = useScope(scope);
  const m = s.mission ?? missionOf(scope);
  const prefs = useMissionStore((x) => x.prefs); const setPrefs = useMissionStore((x) => x.setPrefs);
  const [crit, setCrit] = useState(""); const [step, setStep] = useState("");
  const put = (f: (m: Mission) => Mission) => setMission(scope, f(missionOf(scope)));
  const on = !!s.missionOn;
  const verified = m.criteria.filter((c) => c.status === "verified").length;
  const ctxKey = contextInfo?.modelKey;

  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button size="sm" variant={on ? "primary" : "secondary"} icon={running ? <Loader2 className="size-3.5 animate-spin" /> : <Flag className="size-3.5" />} data-testid="mission-button" title={on ? `Mission: ${verified}/${m.criteria.length} criteria verified` : "Set a goal, done-criteria and a plan"}>Mission{on && m.criteria.length ? ` ${verified}/${m.criteria.length}` : ""}</Button>
      </DialogTrigger>
      <DialogContent side="right" title="Mission" description="A goal, testable done-criteria and a plan the model keeps up to date. Run until done keeps going until every criterion is verified — or it is blocked, or the budget runs out.">
        <div className="space-y-5 text-[13px]" data-testid="mission-panel">
          <label className="flex items-center justify-between gap-3"><span className="font-medium">Use this mission in every turn</span><Switch aria-label="Use mission" checked={on} onCheckedChange={(v) => patchScope(scope, (x) => ({ ...x, missionOn: v, mission: x.mission ?? m }))} /></label>

          <section className="space-y-1.5"><div className="text-xs font-medium text-muted">Goal</div>
            <Textarea aria-label="Mission goal" rows={2} value={m.goal} placeholder="e.g. A landing page for a coffee shop with menu and opening hours" onChange={(e) => put((x) => ({ ...x, goal: e.target.value }))} className="text-[13px]" />
          </section>

          <section className="space-y-1.5" aria-label="Done criteria"><div className="flex items-center justify-between text-xs font-medium text-muted"><span>Done criteria (testable)</span><span>{verified}/{m.criteria.length} verified</span></div>
            <ul className="space-y-1.5" data-testid="mission-criteria">
              {m.criteria.map((c) => <li key={c.id} className="space-y-1 rounded-lg border border-line p-2" data-testid="mission-criterion" data-status={c.status}>
                <div className="flex items-center gap-2"><Badge tone={critTone(c)}>{c.id} · {c.status}</Badge><Input aria-label={`Criterion ${c.id}`} value={c.text} onChange={(e) => put((x) => editCriterion(x, c.id, { text: e.target.value }))} className="h-7 flex-1 text-[13px]" /><Button size="icon-sm" variant="ghost" aria-label={`Remove criterion ${c.id}`} onClick={() => put((x) => removeCriterion(x, c.id))}><X className="size-3.5" /></Button></div>
                {c.evidence && <p className="text-xs text-muted">Evidence: {c.evidence}</p>}
                {c.status === "failed" && c.feedback && <p className="text-xs text-bad">Verifier: {c.feedback}</p>}
              </li>)}
            </ul>
            <form className="flex gap-1.5" onSubmit={(e) => { e.preventDefault(); if (crit.trim()) { put((x) => addCriterion(x, crit)); setCrit(""); } }}><Input aria-label="New criterion" value={crit} onChange={(e) => setCrit(e.target.value)} placeholder="e.g. index.html has a menu section" className="h-8 flex-1" /><Button type="submit" size="sm" icon={<Plus className="size-3.5" />} disabled={!crit.trim()}>Add criterion</Button></form>
          </section>

          <section className="space-y-1.5"><div className="text-xs font-medium text-muted">Constraints (one per line)</div>
            <Textarea aria-label="Constraints" rows={2} value={m.constraints.join("\n")} placeholder="e.g. No external libraries" onChange={(e) => put((x) => ({ ...x, constraints: e.target.value.split("\n") }))} className="text-[13px]" onBlur={() => put((x) => ({ ...x, constraints: x.constraints.map((c) => c.trim()).filter(Boolean) }))} />
          </section>

          <section className="space-y-1.5" aria-label="Plan"><div className="text-xs font-medium text-muted">Plan ledger — the model updates it with update_plan; you can edit it any time, also mid-run</div>
            <ol className="space-y-1" data-testid="mission-plan">
              {m.plan.map((p, i) => <li key={p.id} className="flex items-center gap-1.5" data-testid="mission-step" data-status={p.status}>
                <span className="w-6 shrink-0 text-xs text-faint">{p.id}</span>
                <select aria-label={`Status of ${p.id}`} value={p.status} onChange={(e) => put((x) => editStep(x, p.id, { status: e.target.value as StepStatus }))} className={cn("h-7 rounded-md border border-line bg-bg px-1 text-xs", p.status === "done" ? "text-ok" : p.status === "blocked" ? "text-warn" : "text-fg")}>{STEP.map((v) => <option key={v} value={v}>{v}</option>)}</select>
                <Input aria-label={`Step ${p.id}`} value={p.text} onChange={(e) => put((x) => editStep(x, p.id, { text: e.target.value }))} className="h-7 min-w-0 flex-1 text-[13px]" title={p.note} />
                <Button size="icon-sm" variant="ghost" aria-label={`Move ${p.id} up`} disabled={i === 0} onClick={() => put((x) => moveStep(x, p.id, -1))}><ArrowUp className="size-3.5" /></Button>
                <Button size="icon-sm" variant="ghost" aria-label={`Move ${p.id} down`} disabled={i === m.plan.length - 1} onClick={() => put((x) => moveStep(x, p.id, 1))}><ArrowDown className="size-3.5" /></Button>
                <Button size="icon-sm" variant="ghost" aria-label={`Remove ${p.id}`} onClick={() => put((x) => removeStep(x, p.id))}><Trash2 className="size-3.5" /></Button>
              </li>)}
              {!m.plan.length && <li className="text-xs text-faint">No plan yet — the model writes one on its first turn, or add steps yourself.</li>}
            </ol>
            <form className="flex gap-1.5" onSubmit={(e) => { e.preventDefault(); if (step.trim()) { put((x) => addStep(x, step)); setStep(""); } }}><Input aria-label="New step" value={step} onChange={(e) => setStep(e.target.value)} placeholder="Add a step" className="h-8 flex-1" /><Button type="submit" size="sm" icon={<Plus className="size-3.5" />} disabled={!step.trim()}>Add step</Button></form>
          </section>

          <section className="space-y-2"><div className="text-xs font-medium text-muted">Budget for Run until done</div>
            <div className="grid grid-cols-3 gap-2">
              <NumberInput label="Max turns" value={m.budget.maxTurns} min={1} onChange={(v) => put((x) => ({ ...x, budget: { ...x.budget, maxTurns: Math.max(1, Math.round(v ?? 1)) } }))} />
              <NumberInput label="Max minutes" value={m.budget.maxMinutes} min={1} onChange={(v) => put((x) => ({ ...x, budget: { ...x.budget, maxMinutes: Math.max(1, v ?? 1) } }))} />
              <NumberInput label="Max cost ($)" value={m.budget.maxCostUsd} step={0.1} onChange={(v) => put((x) => ({ ...x, budget: { ...x.budget, maxCostUsd: v } }))} />
            </div>
            <p className="text-[11px] text-muted">Used: {m.usage.turns} turns · {(m.usage.ms / 60_000).toFixed(1)} min · {m.usage.input + m.usage.output} tokens · {m.usage.priced ? `$${m.usage.costUsd.toFixed(3)}` : "cost unknown (no price for this model — turn and time limits still apply)"}</p>
          </section>

          {models.length > 0 && <section className="space-y-1.5"><div className="text-xs font-medium text-muted">Verifier (checks criteria marked done)</div>
            <Select label="Verifier model" value={prefs.judgeModel ?? "same"} onValueChange={(v) => setPrefs({ judgeModel: v === "same" ? undefined : v })} options={[{ value: "same", label: "Same model as the answer" }, ...models.map((x) => ({ value: modelKey(x), label: x.name ?? x.id, hint: x.local ? "local" : x.provider }))]} />
          </section>}

          {contextInfo && <section className="space-y-1.5"><div className="text-xs font-medium text-muted">Context</div>
            <p className="text-xs text-muted" data-testid="context-meter">~{contextInfo.used.toLocaleString()} of {contextInfo.budget.toLocaleString()} prompt tokens (window {contextInfo.window.toLocaleString()}). Older turns are compacted automatically near the limit.</p>
            <div className="flex items-end gap-2">{ctxKey && <NumberInput label="Context window override (tokens)" value={prefs.ctx[ctxKey]} min={256} onChange={(v) => setPrefs({ ctx: { ...prefs.ctx, [ctxKey]: v ?? 0 } })} />}<label className="flex items-center gap-1.5 pb-2 text-xs text-muted"><input type="checkbox" checked={prefs.autoCompact} onChange={(e) => setPrefs({ autoCompact: e.target.checked })} />Auto-compact</label></div>
          </section>}

          <section className="space-y-2 border-t border-line pt-4">
            <div className="flex flex-wrap items-center gap-2" role="status" data-testid="mission-status"><Badge tone={statusTone[m.status]}>{m.status}</Badge>{m.stopReason && <span className="text-xs text-muted">{m.stopReason}</span>}</div>
            <div className="flex flex-wrap gap-2">
              {onRun && (running ? <Button variant="danger" size="sm" icon={<Square className="size-3.5" />} onClick={onStop}>Stop</Button> : <Button variant="primary" size="sm" icon={<Play className="size-3.5" />} disabled={!m.goal.trim() || !m.criteria.length} title={!m.criteria.length ? "Add at least one done-criterion" : undefined} onClick={() => { if (!s.missionOn) patchScope(scope, (x) => ({ ...x, missionOn: true, mission: x.mission ?? m })); onRun(); }}>{runLabel}</Button>)}
              {!running && m.usage.turns > 0 && <Button size="sm" variant="ghost" icon={<RotateCcw className="size-3.5" />} onClick={() => put(resetRun)}>Reset budget</Button>}
            </div>
            {m.lastVerify && <VerifyReportView report={m.lastVerify} />}
            {m.checkpoints.length > 0 && <details className="rounded-lg border border-line text-xs"><summary className="cursor-pointer px-2.5 py-1.5 text-muted"><History className="mr-1 inline size-3.5" />Checkpoints ({m.checkpoints.length})</summary>
              <ul className="space-y-1 border-t border-line p-2">{[...m.checkpoints].reverse().map((c) => <li key={c.id} className="flex items-center gap-2"><span className="min-w-0 flex-1 truncate">After turn {c.turn}: {c.criteria.filter((x) => x.status === "verified").length}/{c.criteria.length} verified, {c.plan.filter((x) => x.status === "done").length}/{c.plan.length} steps — {c.note}</span><Button size="xs" variant="ghost" disabled={running} onClick={() => put((x) => restoreCheckpoint(x, c.id))}>Restore</Button></li>)}</ul>
            </details>}
            {m.log.length > 0 && <details className="rounded-lg border border-line text-xs"><summary className="cursor-pointer px-2.5 py-1.5 text-muted">Activity ({m.log.length})</summary>
              <ul className="max-h-48 space-y-0.5 overflow-y-auto border-t border-line p-2" data-testid="mission-log">{m.log.slice(-60).map((l, i) => <li key={i} className="flex gap-1.5">{l.kind === "verify" ? <CheckCircle2 className="mt-0.5 size-3 shrink-0 text-ok" /> : l.kind === "stop" || l.kind === "error" ? <CircleAlert className="mt-0.5 size-3 shrink-0 text-warn" /> : <CircleDashed className="mt-0.5 size-3 shrink-0 text-faint" />}<span><span className="text-faint">T{l.turn}</span> {l.text}</span></li>)}</ul>
            </details>}
          </section>
        </div>
      </DialogContent>
    </Dialog>
  );
}
