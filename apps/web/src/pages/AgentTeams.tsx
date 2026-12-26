import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Ban, Bot, Palette, Play, Plus, RotateCcw, Save, Send, ShieldCheck, Square, Trash2, UsersRound } from "lucide-react";
import { modelKey, slugify, TEAM_TOOLS, validateTeam, type AgentRun, type AgentSpec } from "@omniforge/core";
import { useApp } from "@/lib/store";
import { newAgentSpec, TEAM_TEMPLATES, useTeams } from "@/lib/teams";
import { elapsedText, retryPlan, runSummary } from "@/lib/teamBoard";
import { attachQaPreview } from "@/lib/qaPreview";
import { JEV_DISCLOSURE, JUICE_DISCLOSURE, JUICE_KEY, TYPESAFE_KEY, juiceGenerate, unavailable, useSpecialists, verifyKey } from "@/lib/specialists";
import { projectFS } from "@/lib/ai";
import { vault } from "@/lib/vault";
import { Badge, Button, Card, CardBody, CardHeader, CardTitle, CopyButton, EmptyState, Field, Input, SectionTitle, Textarea } from "@/components/ui/primitives";
import { Select } from "@/components/ui/overlay";
import { RunnerFrame } from "@/components/preview/DeviceFrame";
import { useDraft } from "@/lib/draft";

const STATUS_TONE: Record<AgentRun["status"], "neutral" | "info" | "ok" | "bad" | "warn"> = { queued: "neutral", running: "info", done: "ok", failed: "bad", blocked: "warn", stopped: "warn", skipped: "neutral" };
const list = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);

function AgentEditor({ a, onChange, onRemove }: { a: AgentSpec; onChange: (a: AgentSpec) => void; onRemove: () => void }) {
  const models = useApp((s) => s.models).filter((m) => m.capabilities.includes("tools"));
  return (
    <Card data-testid={`agent-${a.id}`}>
      <CardBody className="space-y-3">
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Name" className="min-w-40 flex-1"><Input value={a.name} onChange={(e) => onChange({ ...a, name: e.target.value })} /></Field>
          <div className="min-w-56 flex-1"><span className="mb-1 block text-xs text-muted">Model</span><Select label={`Model for ${a.name}`} value={a.model ?? "auto"} onValueChange={(v) => onChange({ ...a, model: v === "auto" ? undefined : v })} options={[{ value: "auto", label: `Auto (best for ${a.kind})` }, ...models.map((m) => ({ value: modelKey(m), label: `${m.name ?? m.id} · ${m.provider}${m.local ? " (local)" : ""}` }))]} /></div>
          <Button size="sm" variant="ghost" icon={<Trash2 className="size-4" />} aria-label={`Remove ${a.name}`} onClick={onRemove} />
        </div>
        <Field label="Role / instructions"><Textarea rows={2} value={a.role} onChange={(e) => onChange({ ...a, role: e.target.value })} /></Field>
        <div className="flex flex-wrap gap-2">
          <Field label="Write scope (globs, comma-separated; empty = read-only)" className="min-w-64 flex-[2]"><Input value={a.scope.join(", ")} onChange={(e) => onChange({ ...a, scope: list(e.target.value) })} placeholder="web/**, !web/*.env" /></Field>
          <Field label="Max steps" className="w-24"><Input type="number" min={1} max={60} value={a.maxSteps} onChange={(e) => onChange({ ...a, maxSteps: Math.max(1, Math.min(60, Number(e.target.value) || 1)) })} /></Field>
          <Field label="Temperature" className="w-28"><Input type="number" min={0} max={2} step={0.1} value={a.temperature ?? ""} placeholder="default" onChange={(e) => onChange({ ...a, temperature: e.target.value === "" ? undefined : Number(e.target.value) })} /></Field>
        </div>
        <fieldset><legend className="mb-1 text-xs text-muted">Tools</legend>
          <div className="flex flex-wrap gap-x-4 gap-y-1">{TEAM_TOOLS.map((t) => <label key={t.name} className="flex items-center gap-1.5 text-xs"><input type="checkbox" checked={a.tools.includes(t.name)} onChange={(e) => onChange({ ...a, tools: e.target.checked ? [...a.tools, t.name] : a.tools.filter((x) => x !== t.name) })} />{t.label}</label>)}</div>
        </fieldset>
      </CardBody>
    </Card>
  );
}

function Elapsed({ r }: { r: AgentRun }) {
  const [, tick] = useState(0); const live = r.status === "running";
  useEffect(() => { if (!live) return; const h = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(h); }, [live]);
  const t = elapsedText(r.startedAt, r.finishedAt); return t ? <> · {t}</> : null;
}

function RunCard({ r }: { r: AgentRun }) {
  const ctl = useTeams((s) => s.ctl); const [msg, setMsg] = useState("");
  return (
    <Card data-testid={`run-${r.agentId}`}>
      <CardHeader><CardTitle>{r.agentName}</CardTitle><Badge tone={STATUS_TONE[r.status]} dot>{r.status}</Badge></CardHeader>
      <CardBody className="space-y-2 text-xs [overflow-wrap:anywhere]">
        <p className="text-muted">{r.objective.slice(0, 200)}</p>
        <p>Step {r.step}/{r.maxSteps}{r.current ? ` · ${r.current}` : ""} · {r.model ?? "—"} · {(r.tokens.input + r.tokens.output).toLocaleString("en")} tokens{r.costUsd !== undefined ? ` · $${r.costUsd.toFixed(4)}` : ""}<Elapsed r={r} /></p>
        {!!r.files.length && <p>Files: <span className="font-mono">{r.files.join(", ")}</span></p>}
        {!!r.violations.length && <p className="text-bad">Blocked outside scope: <span className="font-mono">{r.violations.join(", ")}</span></p>}
        {r.gate && <p>Completion gate: P(done)={r.gate.p.toFixed(2)} — {r.gate.passed ? "passed" : "not passed"}</p>}
        {r.routedBy && <p>Routed by {r.routedBy}</p>}
        {r.output && <p className="whitespace-pre-wrap" data-testid="run-output">{r.output.slice(0, 1500)}</p>}
        {r.output && r.status !== "running" && <CopyButton text={r.output} label={`Copy ${r.agentName}'s result`} />}
        <details><summary className="cursor-pointer text-muted">Transcript ({r.transcript.length})</summary><ol className="mt-1 max-h-64 space-y-1 overflow-auto">{r.transcript.map((t, i) => <li key={i} className="whitespace-pre-wrap break-words"><b>{t.kind}{t.tool ? ` ${t.tool}` : ""}:</b> {t.text.slice(0, 600)}</li>)}</ol></details>
        {(r.status === "running" || r.status === "queued") && (
          <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (msg.trim() && ctl?.message(r.taskId, msg.trim())) { toast.success(`Sent to ${r.agentName}`); setMsg(""); } }}>
            <Input aria-label={`Message ${r.agentName}`} value={msg} onChange={(e) => setMsg(e.target.value)} placeholder="Message this agent" />
            <Button size="sm" type="submit" icon={<Send className="size-4" />} aria-label={`Send to ${r.agentName}`} />
            <Button size="sm" variant="ghost" icon={<Square className="size-4" />} onClick={() => ctl?.stop(r.taskId)}>Stop</Button>
          </form>
        )}
      </CardBody>
    </Card>
  );
}

function KeyCard({ which }: { which: "jev" | "juice" }) {
  const s = useSpecialists(); const enabled = which === "jev" ? s.jev.enabled : s.juice.enabled;
  const [key, setKey] = useState(""); const [saved, setSaved] = useState(false); const [busy, setBusy] = useState(false);
  const name = which === "jev" ? "Jev (TypeSafe System One)" : "Juice-1 (MagicPath)";
  useEffect(() => { void vault.get(which === "jev" ? TYPESAFE_KEY : JUICE_KEY).then((k) => setSaved(!!k)).catch(() => {}); }, [which]);
  const toggle = (v: boolean) => (which === "jev" ? s.set({ jev: { ...s.jev, enabled: v } }) : s.set({ juice: { enabled: v } }));
  return (
    <Card>
      <CardHeader><CardTitle>{which === "jev" ? <ShieldCheck className="mr-1 inline size-4" /> : <Palette className="mr-1 inline size-4" />}{name}</CardTitle><Badge tone={enabled && saved ? "ok" : "neutral"}>{enabled ? (saved ? "On" : "Needs key") : "Off"}</Badge></CardHeader>
      <CardBody className="space-y-2 text-xs">
        <p className="rounded-lg border border-line bg-bg p-2 text-muted" role="note">{which === "jev" ? JEV_DISCLOSURE : JUICE_DISCLOSURE}</p>
        <label className="flex items-center gap-2"><input type="checkbox" checked={enabled} onChange={(e) => toggle(e.target.checked)} />Use {name} (I understand what is sent)</label>
        {which === "jev" && enabled && <div className="flex flex-wrap gap-3">{(["completion", "commands", "routing"] as const).map((u) => <label key={u} className="flex items-center gap-1.5"><input type="checkbox" checked={s.jev[u]} onChange={(e) => s.set({ jev: { ...s.jev, [u]: e.target.checked } })} />{u === "completion" ? "Completion gates" : u === "commands" ? "Command risk" : "Task routing"}</label>)}</div>}
        <form className="flex gap-2" onSubmit={async (e) => { e.preventDefault(); if (!key.trim()) return; setBusy(true); try { const m = await verifyKey(which, key.trim()); await vault.set(which === "jev" ? TYPESAFE_KEY : JUICE_KEY, key.trim()); setSaved(true); setKey(""); toast.success(m); } catch (x) { toast.error(`${name}: ${(x as Error).message}`); } finally { setBusy(false); } }}>
          <Input type="password" aria-label={`${name} API key`} value={key} onChange={(e) => setKey(e.target.value)} placeholder={saved ? "Key saved — paste to replace" : "API key"} autoComplete="off" />
          <Button size="sm" type="submit" loading={busy}>Verify & save</Button>
          {saved && <Button size="sm" variant="ghost" onClick={async () => { await vault.del(which === "jev" ? TYPESAFE_KEY : JUICE_KEY); setSaved(false); }}>Remove</Button>}
        </form>
      </CardBody>
    </Card>
  );
}

function JuiceDesign() {
  const [brief, setBrief] = useState(""); const [busy, setBusy] = useState<AbortController | null>(null); const [status, setStatus] = useState(""); const [html, setHtml] = useState("");
  const go = async () => {
    const why = await unavailable("juice"); if (why) { toast.error(`Juice-1: ${why}`); return; }
    const ctl = new AbortController(); setBusy(ctl); setStatus("Waiting for your approval…");
    try {
      const r = await juiceGenerate(brief, { signal: ctl.signal, onProgress: setStatus });
      const path = `design/juice-${slugify(r.title || brief.slice(0, 40)) || r.id}.html`;
      const fs = projectFS(); fs.write(path, r.html); await fs.flush();
      setHtml(r.html); setStatus(`Saved ${path} (generation ${r.id})${r.warnings.length ? ` — ${r.warnings.join(" ")}` : ""}`); toast.success(`Juice-1 design saved to ${path}`);
    } catch (e) { setStatus((e as Error).name === "AbortError" ? "Cancelled — the job was cancelled on Juice." : (e as Error).message); }
    finally { setBusy(null); }
  };
  return (
    <Card>
      <CardHeader><CardTitle>Design with Juice-1</CardTitle></CardHeader>
      <CardBody className="space-y-2 text-xs">
        <Textarea rows={3} aria-label="Design brief" value={brief} onChange={(e) => setBrief(e.target.value)} placeholder="A landing page for a neighbourhood coffee roaster: hero, menu, opening hours" />
        <div className="flex gap-2"><Button size="sm" variant="primary" disabled={!brief.trim() || !!busy} loading={!!busy} onClick={go}>Design with Juice-1</Button>{busy && <Button size="sm" variant="ghost" onClick={() => busy.abort()}>Cancel</Button>}</div>
        {status && <p data-testid="juice-status" role="status">{status}</p>}
        {html && <div className="h-80 overflow-hidden rounded-lg border border-line"><RunnerFrame html={html} title="Juice-1 design preview" /></div>}
      </CardBody>
    </Card>
  );
}

export default function AgentTeams() {
  const { teams, selected, run, ctl, edits, starting, last, earlier } = useTeams(); const t = teams.find((x) => x.id === selected) ?? teams[0];
  const draft = t && (edits[t.id] ?? t); const setDraft = useTeams.getState().edit; const [goal, setGoal] = useDraft("team-goal"); const [budget, setBudget] = useState("");
  const qaRef = useRef<HTMLDivElement>(null);
  useEffect(() => { attachQaPreview(qaRef.current); return () => attachQaPreview(null); }, []);
  const v = draft ? validateTeam(draft) : { errors: [], warnings: [] };
  const running = run?.status === "running";
  const launch = async () => {
    if (!draft || !goal.trim()) return;
    if (v.errors.length) { toast.error(v.errors[0]!); return; }
    useTeams.getState().save(draft);
    try { const r = await useTeams.getState().launch({ team: draft, goal: goal.trim(), maxTokens: Number(budget) || undefined }); toast[r.status === "done" ? "success" : "warning"](`Team run ${r.status}`); }
    catch (e) { toast.error((e as Error).message); }
  };
  const board = run ? [...earlier, ...run.agents] : [];
  const projectId = useApp((s) => s.project?.id); // a retry writes into the open project, so only offer it in the one the run belongs to
  const canRetry = !!last && last.projectId === projectId && !!run && !running && run.agents.some((a) => a.status !== "done");
  const retry = async () => {
    if (!last || !run) return;
    const team = teams.some((x) => x.id === last.team.id) ? edits[last.team.id] ?? teams.find((x) => x.id === last.team.id)! : last.team; // the model may have been changed since
    try { const r = await useTeams.getState().launch({ team, goal: last.goal, tasks: retryPlan(board, last.tasks), maxTokens: last.maxTokens, earlier: board.filter((a) => a.status === "done") }); toast[r.status === "done" ? "success" : "warning"](`Team run ${r.status}`); }
    catch (e) { toast.error((e as Error).message); }
  };
  return (
    <div className="mx-auto max-w-7xl space-y-5 p-4 sm:p-6" data-testid="agent-teams-page">
      <SectionTitle className="justify-center text-center sm:justify-between sm:text-left [&_p]:mx-auto sm:[&_p]:mx-0" title="Agent Teams" sub="Build teams of agents, each on the model you pick, with its own tools and write scope. Launch them on a goal and watch them work — they write only inside their scopes." />
      <div className="flex flex-wrap items-center justify-center gap-2 sm:justify-start">
        <div className="w-full sm:w-60"><Select label="Team" value={t?.id} onValueChange={(id) => useTeams.getState().select(id)} options={teams.map((x) => ({ value: x.id, label: x.name }))} /></div>
        {TEAM_TEMPLATES.map((tp) => <Button key={tp.id} size="sm" variant="ghost" icon={<Plus className="size-4" />} onClick={() => useTeams.getState().addFromTemplate(tp.id)}>{tp.name}</Button>)}
      </div>
      {!draft ? <EmptyState icon={<UsersRound />} title="No team yet" body="Start from a template above." /> : (
        <div className="grid gap-5 xl:grid-cols-2">
          <section className="space-y-3" aria-label="Team editor">
            <div className="flex flex-wrap items-end gap-2">
              <Field label="Team name" className="min-w-48 flex-1"><Input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></Field>
              <Button size="sm" icon={<Plus className="size-4" />} onClick={() => setDraft({ ...draft, agents: [...draft.agents, newAgentSpec()] })}>Add agent</Button>
              <Button size="sm" icon={<Save className="size-4" />} onClick={() => { useTeams.getState().save(draft); toast.success("Team saved"); }}>Save team</Button>
              <Button size="sm" variant="ghost" icon={<Trash2 className="size-4" />} onClick={() => { const gone = draft; useTeams.getState().remove(gone.id); toast(`Deleted ${gone.name || "the team"}`, { action: { label: "Undo", onClick: () => { useTeams.getState().save(gone); useTeams.getState().select(gone.id); } } }); }}>Delete team</Button>
            </div>
            {[...v.errors, ...v.warnings].map((w) => <p key={w} className={v.errors.includes(w) ? "text-xs text-bad" : "text-xs text-warn"}>{w}</p>)}
            {draft.agents.map((a, i) => <AgentEditor key={a.id} a={a} onChange={(n) => setDraft({ ...draft, agents: draft.agents.map((x, j) => (j === i ? n : x)) })} onRemove={() => setDraft({ ...draft, agents: draft.agents.filter((_, j) => j !== i) })} />)}
          </section>
          <section className="space-y-3" aria-label="Run">
            <Card><CardBody className="space-y-2">
              <Field label="Goal"><Textarea rows={3} value={goal} onChange={(e) => setGoal(e.target.value)} placeholder="Build a to-do app with a REST API, test it in the preview and scan it" /></Field>
              <div className="flex flex-wrap items-end gap-2">
                <Field label="Token budget (optional)" className="w-48"><Input type="number" min={0} value={budget} onChange={(e) => setBudget(e.target.value)} /></Field>
                <Button variant="primary" icon={<Play className="size-4" />} disabled={!goal.trim() || running || !!starting} loading={!!starting} onClick={launch}>Launch team</Button>
                {running && <Button variant="ghost" icon={<Ban className="size-4" />} onClick={() => ctl?.stop()}>Stop all</Button>}
              </div>
              <p className="text-xs text-muted">Agents write into this project's Code Workspace. Commands need a desktop-approved folder and your approval for each one.</p>
            </CardBody></Card>
            {run && (
              <div className="space-y-2" aria-label="Live board">
                <p className="text-sm" data-testid="team-status">Run {run.status}{run.stoppedReason ? ` — ${run.stoppedReason}` : ""} · {(run.tokens.input + run.tokens.output).toLocaleString("en")} tokens{run.costUsd !== undefined ? ` · $${run.costUsd.toFixed(4)}` : ""}</p>
                <p className="text-xs text-muted" data-testid="team-summary" role="status">{runSummary(run, board)}</p>
                {canRetry && <Button size="sm" icon={<RotateCcw className="size-4" />} disabled={!!starting} onClick={retry}>Retry unfinished</Button>}
                {!!run.conflicts.length && <Card><CardBody className="text-xs"><b>Conflicts</b><ul>{run.conflicts.map((c, i) => <li key={i}>{c.detail}</li>)}</ul></CardBody></Card>}
                {board.map((r) => <RunCard key={r.taskId} r={r} />)}
              </div>
            )}
            <Card><CardHeader><CardTitle><Bot className="mr-1 inline size-4" />QA live preview</CardTitle></CardHeader><div ref={qaRef} className="h-72 bg-white" role="region" aria-label="QA live preview" /></Card>
          </section>
        </div>
      )}
      <div className="grid gap-4 lg:grid-cols-3"><KeyCard which="jev" /><KeyCard which="juice" /><JuiceDesign /></div>
    </div>
  );
}
