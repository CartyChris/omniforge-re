import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { toast } from "sonner";
import { ArrowLeft, FileDiff, GitBranch, History as HistoryIcon, RotateCcw, Search, ShieldCheck, Trash2, Upload, Undo2 } from "lucide-react";
import { describeEvent, lineDiff, textAt, type TraceEvent, type TraceRun } from "@omniforge/core";
import { journal, flushJournal } from "@/lib/trace";
import { useRuns } from "@/lib/runs";
import { useApp } from "@/lib/store";
import { branchChat, pointBefore, previewRewind, restoreFile, rewindWorkspace, type RewindPreview } from "@/lib/history";
import { checkBackup, restoreBackup, type BackupCheck } from "@/lib/backup";
import { ago, cn, fmtBytes } from "@/lib/utils";
import { exportRunZip, readWork, runMarkdown, slug, type RunExport } from "@/lib/exportWork";
import { ExportMenu, type ExportOption } from "@/components/ui/ExportMenu";
import { Badge, Button, Card, CardBody, CardHeader, CardTitle, EmptyState, Input, SectionTitle, Segmented, Spinner } from "@/components/ui/primitives";

type Filter = "all" | "chat" | "build" | "edits";
const KIND: Record<string, string> = { chat: "AI Chat", mission: "Mission", plan: "Plan", team: "Agent team", "studio-chat": "Studio chat", ask: "Ask", panel: "Workspace AI", cli: "CLI agent", analysis: "Analysis", computer: "Computer use", edit: "Your edits", rewind: "Rewind", restore: "Restore" };
const TONE = { running: "info", done: "ok", error: "bad", stopped: "warn", interrupted: "warn" } as const;
const matches = (r: TraceRun, f: Filter) => f === "all" || (f === "chat" ? ["chat", "mission", "studio-chat", "ask", "panel", "cli"].includes(r.kind) : f === "build" ? ["plan", "team", "analysis"].includes(r.kind) : ["edit", "rewind", "restore"].includes(r.kind));
const secs = (ms: number) => (ms < 1000 ? `${ms} ms` : ms < 60_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`);

/** Every AI run and file change, browsable at any point, with restore, rewind and branch. */
export default function History() {
  const [params, setParams] = useSearchParams(); const selected = params.get("run");
  const [runs, setRuns] = useState<TraceRun[] | null>(null);
  const [filter, setFilter] = useState<Filter>("all"); const [q, setQ] = useState("");
  const live = useRuns((s) => Object.keys(s.runs).join(","));
  const reload = () => void flushJournal().then(() => journal.list()).then(setRuns).catch((e) => toast.error(`Could not read history: ${(e as Error).message}`));
  useEffect(reload, [live]); // a run starting or finishing refreshes the list
  const shown = useMemo(() => (runs ?? []).filter((r) => matches(r, filter) && (!q || `${r.title} ${r.model ?? ""} ${r.kind}`.toLowerCase().includes(q.toLowerCase()))), [runs, filter, q]);
  const open = (id: string | null) => setParams(id ? { run: id } : {});

  const importFile = async (f: File) => {
    try {
      const bytes = new Uint8Array(await f.arrayBuffer()); let items: RunExport[];
      try { const w = readWork(f.name, bytes); if (w.kind !== "run") throw new Error(`that is a ${w.kind} export, not a run`); items = w.runs; }
      catch (e) { const data = (() => { try { return JSON.parse(new TextDecoder().decode(bytes)) as unknown; } catch { return null; } })(); if (!Array.isArray(data)) throw e; items = data as RunExport[]; } // an array of runs
      const n = await journal.importRuns(items);
      toast.success(n ? `Imported ${n} run${n === 1 ? "" : "s"}.` : "Nothing new to import (those runs are already here)."); reload();
    } catch (e) { toast.error(`That file is not a run export: ${(e as Error).message}`); }
  };

  const [backup, setBackup] = useState<{ name: string; bytes: Uint8Array; check: BackupCheck } | null>(null); const [restoring, setRestoring] = useState(false);
  const openBackup = async (f: File) => {
    setBackup(null);
    try { const bytes = new Uint8Array(await f.arrayBuffer()); setBackup({ name: f.name, bytes, check: await checkBackup(bytes) }); }
    catch (e) { toast.error(`${f.name}: ${(e as Error).message}`); }
  };
  const restoreIt = async () => {
    if (!backup) return; setRestoring(true);
    try { const r = await restoreBackup(backup.bytes); toast.success(`Restored ${r.projects} project(s)${r.skipped ? ` (${r.skipped} already up to date)` : ""} and ${r.runs} recorded run(s)`); setBackup(null); }
    catch (e) { toast.error((e as Error).message); }
    finally { setRestoring(false); reload(); }
  };

  return (
    <div className="mx-auto max-w-7xl space-y-4 p-4 sm:p-6">
      <SectionTitle title="History" sub="Every AI run, tool call and file change, kept in this browser. Scrub any run to any point, see each file's diff, restore a version, rewind the whole workspace, or branch a chat. Nothing here is lost when you switch sections or reload."
        right={<div className="flex flex-wrap gap-2"><label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-line px-3 py-1.5 text-[13px] text-muted focus-within:ring-2 focus-within:ring-accent hover:text-fg"><ShieldCheck className="size-4" />Check a backup<input type="file" accept="application/zip" className="sr-only" onChange={(e) => { const f = e.target.files?.[0]; if (f) void openBackup(f); e.target.value = ""; }} /></label><label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-line px-3 py-1.5 text-[13px] text-muted hover:text-fg"><Upload className="size-4" />Import run<input type="file" accept="application/json,.json,.zip" className="sr-only" onChange={(e) => { const f = e.target.files?.[0]; if (f) void importFile(f); e.target.value = ""; }} /></label></div>} />
      {backup && <BackupReport name={backup.name} check={backup.check} busy={restoring} onRestore={() => void restoreIt()} onClose={() => setBackup(null)} />}
      <div className="grid gap-4 lg:grid-cols-[minmax(280px,360px)_1fr]">
        <Card className={cn(selected && "hidden lg:block")}>
          <CardHeader className="flex-col items-stretch gap-2">
            <Segmented size="sm" value={filter} onChange={setFilter} options={[{ value: "all", label: "All" }, { value: "chat", label: "Chats" }, { value: "build", label: "Builds" }, { value: "edits", label: "Edits" }]} />
            <div className="relative"><Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-faint" /><Input aria-label="Search runs" placeholder="Search runs" value={q} onChange={(e) => setQ(e.target.value)} className="pl-8" /></div>
          </CardHeader>
          <div className="max-h-[70vh] overflow-y-auto" data-testid="history-list">
            {runs === null ? <div className="grid place-items-center p-8"><Spinner /></div>
              : !shown.length ? <EmptyState icon={<HistoryIcon className="size-5" />} title={runs.length ? "No runs match" : "No runs yet"} body={runs.length ? "Try another filter." : "Ask something in AI Chat, run a build, or edit a file: it shows up here."} />
              : <ul className="divide-y divide-line">{shown.map((r) => (
                <li key={r.id}><button onClick={() => open(r.id)} aria-current={r.id === selected} className={cn("w-full px-4 py-3 text-left transition hover:bg-overlay", r.id === selected && "bg-accent-soft")}>
                  <div className="flex items-center gap-2"><span className="min-w-0 flex-1 truncate text-[13px] font-medium">{r.title || KIND[r.kind]}</span><Badge tone={TONE[r.status]} dot={r.status === "running"}>{r.status}</Badge></div>
                  <div className="mt-1 flex flex-wrap gap-x-2 text-xs text-faint"><span>{KIND[r.kind] ?? r.kind}</span><span>{ago(r.startedAt)}</span>{r.tools > 0 && <span>{r.tools} tool call{r.tools === 1 ? "" : "s"}</span>}{r.files > 0 && <span>{r.files} file change{r.files === 1 ? "" : "s"}</span>}{r.model && <span className="truncate">{r.model}</span>}</div>
                </button></li>))}</ul>}
          </div>
        </Card>
        {selected ? <RunView key={selected} id={selected} onBack={() => open(null)} onChanged={reload} />
          : <Card className="hidden lg:block"><EmptyState icon={<HistoryIcon className="size-5" />} title="Pick a run" body="Its text, tool calls and file changes appear here, with a slider to see any point of it." /></Card>}
      </div>
    </div>
  );
}

const BACKUP_STATE = { new: { tone: "ok", label: "will be added" }, newer: { tone: "warn", label: "newer than yours" }, here: { tone: "neutral", label: "already up to date" } } as const;

/** What a backup file holds and what restoring it would do; nothing changes until Restore. */
function BackupReport({ name, check, busy, onRestore, onClose }: { name: string; check: BackupCheck; busy: boolean; onRestore: () => void; onClose: () => void }) {
  const todo = check.projects.filter((p) => p.state !== "here").length + check.newRuns;
  return (
    <Card role="region" aria-label="Backup check" data-testid="backup-check">
      <CardHeader><CardTitle className="min-w-0 break-words">{name}</CardTitle></CardHeader>
      <CardBody className="space-y-3 text-[13px]">
        <p role="status">{check.projects.length} project{check.projects.length === 1 ? "" : "s"} and {check.runs} recorded run{check.runs === 1 ? "" : "s"} can be read{check.runs ? ` (${check.newRuns} not here yet)` : ""}. {todo ? "Nothing has changed yet." : "Everything readable is already here."}</p>
        {check.projects.length > 0 && <ul className="max-h-60 divide-y divide-line overflow-y-auto">{check.projects.map((p) => (
          <li key={p.id} className="flex flex-wrap items-center gap-2 py-2"><span className="min-w-0 flex-1 truncate">{p.name}</span><span className="text-xs text-faint">{p.files} file{p.files === 1 ? "" : "s"}, changed {new Date(p.updatedAt).toLocaleString()}</span><Badge tone={BACKUP_STATE[p.state].tone}>{BACKUP_STATE[p.state].label}</Badge></li>))}</ul>}
        {check.projects.some((p) => p.state === "newer") && <p className="text-muted">Where the backup is newer, your current version is kept as a separate project.</p>}
        {check.unreadable.length > 0 && <p className="break-words text-bad">{check.unreadable.length} item{check.unreadable.length === 1 ? " is" : "s are"} damaged or from a newer version and can't be restored: {check.unreadable.slice(0, 5).join(", ")}{check.unreadable.length > 5 ? "…" : ""}</p>}
        <div className="flex gap-2">{todo > 0 && <Button size="sm" variant="primary" loading={busy} onClick={onRestore}>Restore</Button>}<Button size="sm" variant="ghost" disabled={busy} onClick={onClose}>Close</Button></div>
      </CardBody>
    </Card>
  );
}

function RunView({ id, onBack, onChanged }: { id: string; onBack: () => void; onChanged: () => void }) {
  const nav = useNavigate();
  const { project, mutate } = useApp();
  const [run, setRun] = useState<TraceRun | null | undefined>(undefined);
  const [events, setEvents] = useState<TraceEvent[]>([]);
  // null = follow the end of the run (it may still be going); a number = the point the user picked
  const [pick, setPick] = useState<number | null>(null);
  const point = pick === null ? events.length : Math.min(pick, events.length);
  const setPoint = (n: number) => setPick(n >= events.length ? null : Math.max(0, n));
  const [diff, setDiff] = useState<{ g: number; lines: ReturnType<typeof lineDiff> } | null>(null);
  const [preview, setPreview] = useState<RewindPreview | null>(null); const [busy, setBusy] = useState(false);
  const liveRun = useRuns((s) => s.runs[id]);
  const liveText = liveRun?.text;

  useEffect(() => {
    let alive = true;
    void (async () => {
      await flushJournal();
      const [r, evs] = await Promise.all([journal.run(id), journal.events(id)]);
      if (!alive) return;
      setRun(r ?? null); setEvents(evs);
    })();
    return () => { alive = false; };
  }, [id, liveText, liveRun?.steps.length]); // follow a run that is still going

  const text = useMemo(() => textAt(events, point), [events, point]);
  const fileEvents = useMemo(() => events.filter((e) => e.type === "file"), [events]);
  const at = events[point - 1];
  const t0 = events[0]?.t ?? 0;
  const sameProject = !!run?.projectId && run.projectId === project?.id;

  if (run === undefined) return <Card><div className="grid place-items-center p-10"><Spinner /></div></Card>;
  if (run === null) return <Card><EmptyState title="Run not found" body="It may have been deleted or pruned." action={<Button size="sm" onClick={onBack}>Back to the list</Button>} /></Card>;

  const showDiff = async (e: TraceEvent) => {
    if (diff?.g === e.g) { setDiff(null); return; }
    const [a, b] = await Promise.all([e.before ? journal.blob(e.before) : Promise.resolve(""), e.after ? journal.blob(e.after) : Promise.resolve("")]);
    if (a === undefined || b === undefined) { toast.error("That version is no longer stored (history was pruned)."); return; }
    setDiff({ g: e.g, lines: lineDiff(a, b) });
  };
  const restore = async (e: TraceEvent, which: "before" | "after") => {
    try {
      const rid = await restoreFile(e.path!, (which === "before" ? e.before : e.after) ?? null);
      onChanged();
      toast.success(`${e.path} ${which === "after" ? "restored to this version" : "restored to before this change"}.`, { action: { label: "Undo", onClick: () => void undo(rid) } });
    } catch (err) { toast.error((err as Error).message); }
  };
  const undo = async (rid: string) => {
    const g = await pointBefore(rid); if (g === undefined) return;
    const r = await rewindWorkspace(g, "before the last restore"); onChanged();
    toast.success(`Undone (${r.changed} file${r.changed === 1 ? "" : "s"}).`);
  };
  const planRewind = async () => { if (!at || !run.projectId) return; setBusy(true); try { setPreview(await previewRewind(run.projectId, at.g)); } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); } };
  const doRewind = async () => {
    if (!at) return; setBusy(true);
    try {
      const r = await rewindWorkspace(at.g, `${new Date(at.t).toLocaleString()}`);
      setPreview(null); onChanged();
      toast.success(`Workspace rewound: ${r.changed} file${r.changed === 1 ? "" : "s"} changed.${r.missing.length ? ` ${r.missing.length} could not be restored (pruned).` : ""}`, { action: { label: "Undo", onClick: () => void undo(r.runId) } });
    } catch (err) { toast.error((err as Error).message); } finally { setBusy(false); }
  };
  const branch = () => {
    if (!project) return;
    const b = branchChat(run, events, point, project);
    if (!b) { toast.error("This chat is not in the open project."); return; }
    mutate(() => b.project);
    nav(`/chat?c=${encodeURIComponent(b.chatId)}`);
  };
  const runData = async () => { await flushJournal(); return journal.exportRun(id); };
  const exportOptions: ExportOption[] = [
    { label: "Run ZIP", hint: "transcript, every file it wrote, and run.json to import elsewhere", build: async () => { const d = await runData(); return d && exportRunZip(d); } },
    { label: "Transcript (Markdown)", hint: "timeline of tool calls, files and the final text", build: async () => { const d = await runData(); return d && { name: `run-${slug(d.run.title, "run")}.md`, data: runMarkdown(d), type: "text/markdown" }; } },
    { label: "JSON", hint: "the full trace, re-importable in History", build: async () => { const d = await runData(); return d && { name: `omniforge-run-${id}.json`, data: JSON.stringify(d, null, 2), type: "application/json" }; } },
  ];
  const remove = async () => { if (liveRun) { toast.error("Stop the run first."); return; } await journal.remove([id]); toast.success("Run deleted."); onChanged(); onBack(); };

  return (
    <div className="min-w-0 space-y-4" data-testid="history-run">
      <Card>
        <CardBody className="space-y-3">
          <div className="flex flex-wrap items-start gap-2">
            <Button size="sm" variant="ghost" className="lg:hidden" icon={<ArrowLeft className="size-4" />} onClick={onBack}>Runs</Button>
            <div className="min-w-0 flex-1"><h2 className="truncate text-base font-semibold">{run.title || KIND[run.kind]}</h2>
              <p className="text-xs text-muted">{KIND[run.kind] ?? run.kind} · {new Date(run.startedAt).toLocaleString()}{run.endedAt ? ` · took ${secs(run.endedAt - run.startedAt)}` : ""}{run.model ? ` · ${run.model}` : ""} · {run.events} events · {fmtBytes(run.bytes)}</p></div>
            <Badge tone={TONE[run.status]} dot={run.status === "running"}>{run.status}</Badge>
          </div>
          {run.error && <p className="rounded-lg border border-bad/25 bg-bad/10 px-3 py-2 text-xs text-bad">{run.error}</p>}
          <div className="flex flex-wrap gap-2">
            {run.route && <Button size="sm" variant="secondary" onClick={() => nav(run.route!)}>Open in its section</Button>}
            {run.kind === "chat" && <Button size="sm" variant="secondary" icon={<GitBranch className="size-4" />} onClick={branch} disabled={!point}>Branch chat from this point</Button>}
            <ExportMenu what="this run" options={exportOptions} />
            <Button size="sm" variant="ghost" icon={<Trash2 className="size-4" />} onClick={() => void remove()}>Delete</Button>
          </div>
        </CardBody>
      </Card>

      <Card>
        <CardHeader><CardTitle>Timeline</CardTitle><span className="text-xs text-muted">{at ? `event ${point} of ${events.length} · +${secs(at.t - t0)}` : "start"}</span></CardHeader>
        <CardBody className="space-y-3">
          <input type="range" min={0} max={events.length} value={point} onChange={(e) => setPoint(Number(e.target.value))} aria-label="Point in the run" className="w-full accent-[var(--accent)]" data-testid="history-scrubber" />
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="ghost" onClick={() => setPoint(Math.max(0, point - 1))} disabled={point <= 0}>Previous</Button>
            <Button size="sm" variant="ghost" onClick={() => setPoint(Math.min(events.length, point + 1))} disabled={point >= events.length}>Next</Button>
            {sameProject && <Button size="sm" variant="secondary" icon={<RotateCcw className="size-4" />} onClick={() => void planRewind()} loading={busy && !preview} disabled={!at} data-testid="history-rewind">Rewind workspace to this point</Button>}
            {!sameProject && run.projectId && <span className="text-xs text-muted">This run belongs to another project: open it in Applications to rewind.</span>}
          </div>
          {preview && (
            <div className="space-y-2 rounded-lg border border-warn/30 bg-warn/5 p-3 text-[13px]" data-testid="rewind-preview">
              {preview.changes.filter((c) => !c.same).length === 0 ? <p>The workspace is already as it was at this point.</p> : <>
                <p className="font-medium">Rewinding changes {preview.changes.filter((c) => !c.same).length} file(s). You can undo it afterwards.</p>
                <ul className="max-h-40 space-y-0.5 overflow-y-auto font-mono text-xs">{preview.changes.filter((c) => !c.same).map((c) => <li key={c.path}>{c.to === null ? "delete " : c.current === undefined ? "recreate " : "restore "}{c.path}</li>)}</ul></>}
              {preview.missing.length > 0 && <p className="text-xs text-warn">{preview.missing.length} file(s) cannot be restored: their versions were pruned.</p>}
              <div className="flex gap-2">{preview.changes.some((c) => !c.same) && <Button size="sm" variant="primary" loading={busy} onClick={() => void doRewind()}>Rewind</Button>}<Button size="sm" variant="ghost" onClick={() => setPreview(null)}>Cancel</Button></div>
            </div>
          )}
          {(text || run.kind === "chat") && <div><p className="mb-1 text-xs font-medium text-muted">Text at this point ({text.length.toLocaleString()} characters)</p>
            <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-line bg-bg p-3 text-[13px] leading-relaxed" data-testid="history-text">{text || <span className="text-faint">(nothing written yet)</span>}</pre></div>}
        </CardBody>
      </Card>

      <Card>
        <CardHeader><CardTitle>Events</CardTitle><span className="text-xs text-muted">{run.tools} tool calls · {fileEvents.length} file changes</span></CardHeader>
        <ol className="max-h-[60vh] divide-y divide-line overflow-y-auto" data-testid="history-events">
          {events.map((e, i) => (
            <li key={e.g} className={cn("px-4 py-2 text-[13px]", i === point - 1 && "bg-accent-soft", i >= point && "opacity-60")}>
              <div className="flex items-start gap-2">
                <button className="min-w-0 flex-1 text-left" onClick={() => setPoint(i + 1)} title="See the run at this point">
                  <span className="mr-2 font-mono text-xs text-faint">+{secs(e.t - t0)}</span>
                  <span className={cn(e.type === "tool_result" && e.ok === false && "text-bad", e.type === "file" && "text-accent")}>{describeEvent(e)}</span>
                </button>
                {e.type === "file" && <div className="flex shrink-0 gap-1">
                  <Button size="sm" variant="ghost" icon={<FileDiff className="size-3.5" />} onClick={() => void showDiff(e)} aria-label={`Diff ${e.path}`}>Diff</Button>
                  {sameProject && e.after !== null && <Button size="sm" variant="ghost" onClick={() => void restore(e, "after")} aria-label={`Restore this version of ${e.path}`}>Restore</Button>}
                  {sameProject && <Button size="sm" variant="ghost" icon={<Undo2 className="size-3.5" />} onClick={() => void restore(e, "before")} aria-label={`Restore ${e.path} to before this change`}>Before</Button>}
                </div>}
              </div>
              {(e.type === "tool" && e.args) || (e.type === "tool_result" && e.output) || (e.type === "agent" && e.detail) || (e.type === "command" && e.detail) ? (
                <details className="mt-1"><summary className="cursor-pointer text-xs text-muted">{e.type === "tool" ? "Arguments" : "Output"}</summary>
                  <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded border border-line bg-bg p-2 font-mono text-xs">{e.type === "tool" ? prettyJson(e.args!) : e.output ?? e.detail}</pre></details>) : null}
              {diff?.g === e.g && <pre className="mt-2 max-h-80 overflow-auto rounded border border-line bg-bg p-2 font-mono text-xs" data-testid="history-diff">{diff.lines.map((l, k) => <div key={k} className={cn(l.kind === "+" && "bg-ok/10 text-ok", l.kind === "-" && "bg-bad/10 text-bad")}>{l.kind} {l.text}</div>)}</pre>}
            </li>
          ))}
        </ol>
      </Card>
      {(run.kind === "rewind" || run.kind === "restore") && sameProject && <p className="text-xs text-muted">Changed your mind? <button className="underline" onClick={() => void undo(id)}>Undo this {run.kind}</button> (puts the files back as they were just before it).</p>}
    </div>
  );
}

function prettyJson(s: string) { try { return JSON.stringify(JSON.parse(s), null, 2); } catch { return s; } }
