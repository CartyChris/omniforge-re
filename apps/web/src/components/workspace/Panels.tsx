import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Archive, CircleAlert, GitBranch, Play, RefreshCw, RotateCcw, Sparkles, SquareTerminal, StopCircle, TestTube2, TriangleAlert, Info, ExternalLink } from "lucide-react";
import { createSnapshot, diffSnapshots, issueLine, projectCheckSummary, restoreSnapshot, task, untrusted, type ProjectCheck } from "@omniforge/core";
import { useNavigate } from "react-router";
import { useKept } from "@/lib/kept";
import { checkFiles } from "@/lib/projectCheck";
import { runTrackedPlan, usePlanRun } from "@/lib/planRun";
import { useApp } from "@/lib/store";
import { readSSE } from "@/lib/bridge";
import { commitReport, type CommitReport, type CommitResult } from "@/lib/gitReport";
import { ago, cn } from "@/lib/utils";
import { Badge, Button, EmptyState, Input, Segmented, Spinner } from "@/components/ui/primitives";
import { ContainerSandbox, HostTerminal } from "@/components/terminal";
import { canUseHostTerminal } from "@/lib/hostterm";
import type { WorkspaceApi } from "@/lib/workspace";

export interface Marker { path: string; line: number; col: number; severity: "error" | "warning" | "info"; message: string }
import { LivePreview } from "@/components/preview/LivePreview";

/* ------------------------------ Preview ------------------------------ */
/** Inline local CSS/JS into index.html so the page runs in a sandboxed iframe with no network access to our app. */
export function buildStaticDoc(get: (p: string) => string | undefined): string | null {
  const html = get("index.html"); if (html === undefined) return null;
  const rel = (u: string) => u.replace(/^\.?\//, "").split(/[?#]/)[0]!;
  return html
    .replace(/<link[^>]+rel=["']stylesheet["'][^>]*href=["']([^"']+)["'][^>]*>/gi, (m, h) => { const css = !/^https?:|^\/\//.test(h) ? get(rel(h)) : undefined; return css !== undefined ? `<style>${css.replace(/<\/style/gi, "<\\/style")}</style>` : m; })
    .replace(/<script([^>]*)\ssrc=["']([^"']+)["']([^>]*)><\/script>/gi, (m, a, s, b) => { const js = !/^https?:|^\/\//.test(s) ? get(rel(s)) : undefined; return js !== undefined ? `<script${a}${b}>${js.replace(/<\/script/gi, "<\\/script")}</script>` : m; });
}

/** The workspace preview: the shared LivePreview pane (static page in a device frame, React via Sandpack, …) or your own dev server. */
export function PreviewPanel({ ws, devUrl, active }: { ws: WorkspaceApi; devUrl?: string; active?: string }) {
  // preview the folder of the open file when it has its own index.html (e.g. chat/<slug>/), else the workspace root
  const root = useMemo(() => { const dir = active?.includes("/") ? active.slice(0, active.lastIndexOf("/") + 1) : ""; return dir && ws.get(`${dir}index.html`) !== undefined ? dir : ""; }, [active, ws.paths, ws.get]); // eslint-disable-line react-hooks/exhaustive-deps
  const files = useMemo(() => Object.fromEntries(ws.paths.filter((p) => p.startsWith(root) && !p.startsWith("node_modules/")).slice(0, 600).flatMap((p) => { const c = ws.get(p); return c === undefined ? [] : [[p.slice(root.length), c] as const]; })), [ws.paths, ws.get, root]);
  if (!Object.keys(files).length && !devUrl) return <EmptyState icon={<Play className="size-5" />} title="Nothing to preview yet" body="Add an index.html for an instant sandboxed preview, or a React project (package.json) for a live Sandpack preview. On the desktop app you can also run your own dev server." />;
  return <div className="flex h-full flex-col">{devUrl ? <div className="flex items-center gap-2 border-b border-line px-3 py-1.5 text-xs text-muted"><Badge tone="ok" dot>dev server</Badge><span className="truncate font-mono">{devUrl}</span><a className="ml-auto" href={devUrl} target="_blank" rel="noopener noreferrer" aria-label="Open in a tab"><ExternalLink className="size-3.5" /></a></div> : <p className="border-b border-line px-3 py-1 text-[11px] text-muted">{root ? <>Previewing <span className="font-mono">{root}</span> — </> : null}runs in a sandbox with no access to this app</p>}<LivePreview className="min-h-0 flex-1" files={files} devUrl={devUrl} name={root.replace(/\/$/, "").split("/").pop() || "workspace"} /></div>;
}

/* ------------------------------ Terminal ------------------------------ */
interface Run { id: string; cmd: string; out: string; state: "running" | "done" | "failed" | "cancelled" | "timeout" | "interrupted"; code?: number | null }

export function useRunner(rootId?: string, onDevUrl?: (u: string) => void) {
  const bridge = useApp((s) => s.bridge); const [runs, setRuns] = useState<Run[]>([]);
  const run = useCallback(async (cmd: string) => {
    if (!bridge || !rootId) return; const ctrl = new AbortController();
    const meta = await bridge.post<{ id: string }>("/bridge/jobs", { root: rootId, shell: true, command: cmd, timeoutMs: 1_800_000 });
    setRuns((r) => [{ id: meta.id, cmd, out: "", state: "running" } as Run, ...r].slice(0, 12));
    void (async () => { try { const res = await bridge.raw("GET", `/bridge/jobs/${meta.id}/stream`, undefined, ctrl.signal); await readSSE(res, (ev, d) => { if (ev === "line") { setRuns((r) => r.map((x) => (x.id === meta.id ? { ...x, out: (x.out + d.text + "\n").slice(-60_000) } : x))); const m = String(d.text).match(/https?:\/\/(?:localhost|127\.0\.0\.1):(\d{2,5})/); if (m) onDevUrl?.(m[0]!); } else if (ev === "end") setRuns((r) => r.map((x) => (x.id === meta.id ? { ...x, state: d.state as Run["state"], code: d.code } : x))); }); } catch { /* stream closed */ } })();
    return meta.id;
  }, [bridge, rootId, onDevUrl]);
  const cancel = useCallback(async (id: string) => { await bridge?.post(`/bridge/jobs/${id}/cancel`).catch(() => {}); }, [bridge]);
  return { runs, run, cancel };
}

/** Workspace terminal: an interactive shell (PTY), a disposable container, or the one-shot command runner (the original mode). */
export function TerminalPanel({ runner, disabled, rootId }: { runner: ReturnType<typeof useRunner>; disabled?: string; rootId?: string }) {
  const bridge = useApp((s) => s.bridge);
  const [mode, setMode] = useState<"shell" | "container" | "run">(() => { try { return (localStorage.getItem("omniforge.terminal.mode") as "shell" | "container" | "run") || "shell"; } catch { return "shell"; } });
  const pick = (m: "shell" | "container" | "run") => { setMode(m); try { localStorage.setItem("omniforge.terminal.mode", m); } catch { /* storage blocked */ } };
  if (!canUseHostTerminal(bridge)) return <CommandRunner runner={runner} disabled={disabled} />;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-2 border-b border-line px-2 py-1"><Segmented size="sm" value={mode} onChange={pick} options={[{ value: "shell", label: "Shell", title: "Interactive terminal on this Mac" }, { value: "container", label: "Container", title: "Disposable Linux container" }, { value: "run", label: "Run command", title: "One-shot commands in the approved folder" }]} /></div>
      <div className="min-h-0 flex-1">
        {mode === "shell" && <HostTerminal key={rootId ?? "home"} root={rootId} autoStart />}
        {mode === "container" && <ContainerSandbox root={rootId} />}
        {mode === "run" && <CommandRunner runner={runner} disabled={disabled} />}
      </div>
    </div>
  );
}

function CommandRunner({ runner, disabled }: { runner: ReturnType<typeof useRunner>; disabled?: string }) {
  const [cmd, setCmd] = useState(""); const end = useRef<HTMLDivElement>(null);
  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [runner.runs[0]?.out]);
  if (disabled) return <EmptyState icon={<SquareTerminal className="size-5" />} title="Terminal needs the desktop app" body={disabled} />;
  return (
    <div className="flex h-full flex-col">
      <form className="flex gap-2 border-b border-line p-2" onSubmit={async (e) => { e.preventDefault(); const c = cmd.trim(); if (!c) return; setCmd(""); try { await runner.run(c); } catch (er) { toast.error((er as Error).message); } }}>
        <span className="grid h-8 place-items-center font-mono text-xs text-faint">$</span><Input className="h-8 font-mono text-xs" value={cmd} onChange={(e) => setCmd(e.target.value)} placeholder="npm install   ·   npm run dev   ·   npm test" aria-label="Command" spellCheck={false} /><Button type="submit" size="sm" variant="primary" disabled={!cmd.trim()}>Run</Button>
      </form>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3 font-mono text-xs">
        {runner.runs.length === 0 && <p className="text-faint">Commands run in your approved folder, with a sanitised environment (your secrets aren't passed in).</p>}
        {runner.runs.map((r) => <div key={r.id} className="space-y-1"><div className="flex items-center gap-2"><span className="min-w-0 text-accent [overflow-wrap:anywhere]">$ {r.cmd}</span><Badge tone={r.state === "running" ? "info" : r.state === "done" ? "ok" : "bad"}>{r.state === "done" ? "exit 0" : r.state === "failed" ? `exit ${r.code ?? "?"}` : r.state}</Badge>{r.state === "running" && <Button size="icon-sm" variant="ghost" aria-label="Stop command" onClick={() => runner.cancel(r.id)}><StopCircle className="size-3.5" /></Button>}</div><pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words text-muted">{r.out || (r.state === "running" ? "…" : "")}</pre></div>)}
        <div ref={end} />
      </div>
    </div>
  );
}

export function TestsBar({ ws, runner }: { ws: WorkspaceApi; runner: ReturnType<typeof useRunner> }) {
  const scripts = useMemo(() => { try { return JSON.parse(ws.get("package.json") ?? "{}").scripts ?? {}; } catch { return {}; } }, [ws.paths, ws.get]) as Record<string, string>; // eslint-disable-line react-hooks/exhaustive-deps
  const cmds: [string, string][] = [["Install", "npm install"], ...(["build", "test", "lint", "dev"] as const).filter((s) => scripts[s]).map((s) => [s[0]!.toUpperCase() + s.slice(1), s === "test" ? "npm test" : `npm run ${s}`] as [string, string])];
  return <div className="flex flex-wrap gap-1.5 border-b border-line p-2">{cmds.map(([l, c]) => <Button key={c} size="xs" variant="secondary" icon={l === "Test" ? <TestTube2 className="size-3.5" /> : <Play className="size-3.5" />} onClick={() => runner.run(c).catch((e) => toast.error((e as Error).message))}>{l}</Button>)}</div>;
}

/* ------------------------------ Git ------------------------------ */
export function GitPanel({ rootId }: { rootId?: string }) {
  const bridge = useApp((s) => s.bridge);
  const [st, setSt] = useState<{ isRepo: boolean; branch?: string; changes?: { status: string; path: string }[] } | null>(null); const [log, setLog] = useState<{ sha: string; subject: string; author: string; date: string }[]>([]);
  const [diff, setDiff] = useState<{ path: string; text: string } | null>(null); const [msg, setMsg] = useState(""); const [busy, setBusy] = useState(false); const [report, setReport] = useState<CommitReport | null>(null);
  const load = useCallback(async () => { if (!bridge || !rootId) return; try { const s = await bridge.post<any>("/bridge/git/status", { root: rootId }); setSt(s); if (s.isRepo) setLog(await bridge.post("/bridge/git/log", { root: rootId }).catch(() => [])); } catch (e) { toast.error((e as Error).message); } }, [bridge, rootId]);
  useEffect(() => { setReport(null); void load(); }, [load]);
  if (!rootId) return <EmptyState icon={<GitBranch className="size-5" />} title="Git needs a local folder" body="Switch the workspace to a folder on your Mac (desktop app) to see changes, diffs and commit." />;
  if (!st) return <div className="grid h-full place-items-center"><Spinner /></div>;
  if (!st.isRepo) return <EmptyState icon={<GitBranch className="size-5" />} title="Not a git repository" body="Initialise one to track changes and commit." action={<Button variant="primary" onClick={async () => { await bridge!.post("/bridge/git/init", { root: rootId }).catch((e) => toast.error(e.message)); await load(); }}>git init</Button>} />;
  const act = async (fn: () => Promise<void>) => { setBusy(true); try { await fn(); await load(); } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); } };
  return (
    <div className="flex h-full min-h-0 flex-col text-[13px]">
      <div className="flex items-center gap-2 border-b border-line px-3 py-2"><GitBranch className="size-4 text-muted" /><span className="font-medium">{st.branch}</span><Badge>{st.changes?.length ?? 0} changed</Badge><Button size="icon-sm" variant="ghost" className="ml-auto" aria-label="Refresh git status" onClick={load}><RefreshCw className="size-3.5" /></Button></div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {st.changes?.length ? <ul className="divide-y divide-line">{st.changes.map((c) => <li key={c.path}><button className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-elevated" onClick={async () => setDiff({ path: c.path, text: (await bridge!.post<{ diff: string }>("/bridge/git/diff", { root: rootId, file: c.path })).diff || "(untracked or binary file — no diff)" })}><Badge tone={c.status === "M" ? "warn" : c.status === "D" ? "bad" : "ok"}>{c.status}</Badge><span className="truncate font-mono text-xs">{c.path}</span></button></li>)}</ul> : <p className="p-3 text-muted">Working tree clean.</p>}
        {diff && <div className="border-t border-line"><div className="flex items-center justify-between gap-2 px-3 py-1.5 text-xs text-muted"><span className="min-w-0 font-mono [overflow-wrap:anywhere]">{diff.path}</span><button onClick={() => setDiff(null)}>close</button></div><pre className="max-h-56 overflow-auto bg-bg p-3 font-mono text-[11px] leading-relaxed">{diff.text.split("\n").map((l, i) => <div key={i} className={l.startsWith("+") && !l.startsWith("+++") ? "bg-ok/10 text-ok" : l.startsWith("-") && !l.startsWith("---") ? "bg-bad/10 text-bad" : l.startsWith("@@") ? "text-info" : "text-muted"}>{l || " "}</div>)}</pre></div>}
        {log.length > 0 && <div className="border-t border-line"><p className="px-3 py-1.5 text-[11px] font-medium uppercase tracking-wider text-faint">History</p><ul className="divide-y divide-line">{log.slice(0, 8).map((l) => <li key={l.sha} className="flex items-center gap-2 px-3 py-1.5"><code className="text-xs text-accent">{l.sha.slice(0, 7)}</code><span className="min-w-0 flex-1 truncate">{l.subject}</span><span className="text-xs text-faint">{ago(l.date)}</span></li>)}</ul></div>}
      </div>
      {/* always there: a screen reader only announces what changes inside a status region it already knows */}
      <div role="status" className="max-h-48 overflow-y-auto text-xs [overflow-wrap:anywhere]" tabIndex={report ? 0 : undefined} aria-label="Result of the last commit">
        {report && <div className="space-y-1.5 border-t border-line p-3">
          <p className="font-medium">{report.title}</p>
          {report.left.length > 0 && <><p>Not committed:</p><ul className="list-disc space-y-1 pl-4">{report.left.map((f) => <li key={f.path}><span className="font-mono">{f.path}</span><span className="text-muted">: {f.reason}</span></li>)}</ul></>}
          {report.note && <p className="text-muted">{report.note}</p>}
        </div>}
      </div>
      <form className="flex gap-2 border-t border-line p-2" onSubmit={(e) => { e.preventDefault(); void act(async () => { setReport(null); const r = await bridge!.post<CommitResult>("/bridge/git/commit", { root: rootId, message: msg || "Update" }); const said = commitReport(r); setReport(said); r.ok ? toast.success(said.title) : toast.error("Nothing was committed"); if (r.ok) setMsg(""); }); }}><Input className="h-8 text-xs" value={msg} onChange={(e) => setMsg(e.target.value)} placeholder="Commit message" aria-label="Commit message" /><Button type="submit" size="sm" variant="primary" loading={busy} disabled={!st.changes?.length}>Commit all</Button></form>
    </div>
  );
}

/* ------------------------------ Problems ------------------------------ */
const ISSUE_ICON = { error: <CircleAlert className="mt-0.5 size-4 shrink-0 text-bad" />, warning: <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warn" />, info: <Info className="mt-0.5 size-4 shrink-0 text-info" /> };
function IssueRow({ severity, message, where, onClick }: { severity: keyof typeof ISSUE_ICON; message: string; where: string; onClick: () => void }) {
  return <li><button className="flex w-full items-start gap-2 px-3 py-2 text-left hover:bg-elevated" onClick={onClick}>{ISSUE_ICON[severity]}<span className="min-w-0"><span className="block [overflow-wrap:anywhere]">{message}</span><span className="font-mono text-xs text-muted [overflow-wrap:anywhere]">{where}</span></span></button></li>;
}

/**
 * Two lists: what the editor says about the open files, and the whole-project check (core: verify/project.ts), which finds imports, files
 * and packages that are missing. In the browser project an agent can be asked to repair what the check found; the run is in History.
 */
export function ProblemsPanel({ markers, onJump, ws }: { markers: Marker[]; onJump: (m: Pick<Marker, "path" | "line">) => void; ws: WorkspaceApi }) {
  const [check, setCheck] = useKept<{ key: string; result: ProjectCheck } | null>("workspace:check", null); const [busy, setBusy] = useState(false);
  const hasModel = useApp((s) => s.models.some((m) => m.capabilities.includes("tools"))); const fixing = usePlanRun("fix-project"); const nav = useNavigate();
  const files = () => Object.fromEntries(ws.paths.flatMap((p) => { const c = ws.get(p); return c === undefined ? [] : [[p, c] as const]; }));
  const key = ws.rootId ?? "browser"; const shown = check?.key === key ? check.result : null;
  const run = async () => { setBusy(true); try { await ws.flush(); const result = await checkFiles(files()); setCheck({ key, result }); return result; } catch (e) { toast.error((e as Error).message); return null; } finally { setBusy(false); } };
  const fix = async () => {
    if (!shown) return; const bad = shown.issues.slice(0, 60);
    try {
      await ws.flush();
      const t = task({ role: "development", objective: "Repair the problems the project check found. Change only what is needed, and keep everything that works.", inputs: [untrusted("project-check", bad.map(issueLine).join("\n"), 12_000)], acceptance: ["project_ok"] });
      const [done] = await runTrackedPlan({ scope: "fix-project", title: "Repair project problems", route: "/workspace", tasksKey: "workspace:fix", tasks: [t], options: { brief: "An existing project in the Code Workspace." } });
      const after = await checkFiles(useApp.getState().project?.workspace.files ?? {}); setCheck({ key, result: after });
      if (done?.status === "done") toast.success(`Repaired: ${projectCheckSummary(after)}`, { action: { label: "See changes", onClick: () => nav("/history") } }); else toast.warning(`Not everything could be repaired: ${projectCheckSummary(after)}`);
    } catch (e) { if ((e as Error).name !== "AbortError") toast.error((e as Error).message); }
  };
  return (
    <div className="text-[13px]">
      <section aria-label="Whole project">
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2.5">
          <p className="min-w-0 flex-1 basis-40 text-muted" role="status">{busy ? "Checking every file…" : fixing.running ? "An agent is repairing the project…" : shown ? projectCheckSummary(shown) : "Checks that every import, file and package is there and every file can be read. Nothing is run."}</p>
          {fixing.running ? <Button size="sm" variant="danger" icon={<StopCircle className="size-3.5" />} onClick={fixing.stop}>Stop</Button> : <>
            {!!shown?.issues.length && ws.kind === "browser" && <Button size="sm" variant="primary" icon={<Sparkles className="size-3.5" />} disabled={!hasModel || busy} title={hasModel ? undefined : "Connect a model that can use tools first"} onClick={() => void fix()}>Fix with AI</Button>}
            <Button size="sm" variant={shown?.issues.length ? "secondary" : "primary"} loading={busy} disabled={!ws.paths.length} onClick={() => void run()}>{shown ? "Check again" : "Check project"}</Button></>}
        </div>
        {!!shown?.issues.length && <ul className="divide-y divide-line border-b border-line">{shown.issues.slice(0, 200).map((i, n) => <IssueRow key={n} severity={i.severity} message={i.message} where={`${i.path}${i.line ? `:${i.line}` : ""}`} onClick={() => onJump({ path: i.path, line: i.line ?? 1 })} />)}</ul>}
      </section>
      <section aria-label="Open files">
        <h3 className="px-3 pb-1 pt-3 text-xs font-medium text-faint">In the open files</h3>
        {markers.length ? <ul className="divide-y divide-line">{markers.map((m, i) => <IssueRow key={i} severity={m.severity} message={m.message} where={`${m.path}:${m.line}:${m.col}`} onClick={() => onJump(m)} />)}</ul> : <p className="px-3 pb-3 text-muted">No problems. The editor reports syntax and types here for the files you open.</p>}
      </section>
    </div>
  );
}

/* ------------------------------ History (checkpoints) ------------------------------ */
export function HistoryPanel({ ws, onCompare, compare }: { ws: WorkspaceApi; onCompare: (id: string | null) => void; compare: string | null }) {
  const { project, mutate } = useApp(); const [label, setLabel] = useState("");
  if (ws.kind !== "browser") return <EmptyState icon={<Archive className="size-5" />} title="Use git for local folders" body="Checkpoints snapshot the in-browser project. For a folder on your Mac, commit with the Git tab." />;
  const snaps = project?.snapshots ?? [];
  return (
    <div className="flex h-full min-h-0 flex-col text-[13px]">
      <form className="flex gap-2 border-b border-line p-2" onSubmit={(e) => { e.preventDefault(); void ws.flush(); mutate((p) => createSnapshot(p, label.trim() || `Checkpoint ${new Date().toLocaleTimeString()}`).project); setLabel(""); toast.success("Checkpoint saved"); }}><Input className="h-8 text-xs" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Checkpoint label" aria-label="Checkpoint label" /><Button type="submit" size="sm" variant="secondary" disabled={!ws.paths.length}>Save</Button></form>
      <div className="min-h-0 flex-1 overflow-y-auto">{snaps.length === 0 ? <p className="p-3 text-muted">No checkpoints yet.</p> : <ul className="divide-y divide-line">{snaps.map((s) => { const d = diffSnapshots(s.files, project!.workspace.files); return <li key={s.id} className="space-y-1 px-3 py-2"><div className="flex items-center gap-2"><span className="min-w-0 flex-1 truncate font-medium">{s.label}</span><span className="text-xs text-faint">{ago(s.at)}</span></div><div className="flex items-center gap-1.5 text-xs text-muted"><Badge tone="ok">+{d.added.length}</Badge><Badge tone="warn">~{d.changed.length}</Badge><Badge tone="bad">−{d.removed.length}</Badge><Button size="xs" variant={compare === s.id ? "soft" : "ghost"} className="ml-auto" onClick={() => onCompare(compare === s.id ? null : s.id)}>{compare === s.id ? "Hide diff" : "Diff"}</Button><Button size="xs" variant="ghost" icon={<RotateCcw className="size-3.5" />} onClick={() => { void ws.flush(); mutate((p) => restoreSnapshot(p, s.id)); toast.success("Restored (previous state was checkpointed automatically)"); }}>Restore</Button></div></li>; })}</ul>}</div>
    </div>
  );
}
