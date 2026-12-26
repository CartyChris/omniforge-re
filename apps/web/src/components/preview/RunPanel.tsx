/**
 * "Run anything": run generated code that is not a web page (Python, Node/TS, Go, Rust, …) on the Mac,
 * in a private scratch folder, after the user approves the exact argv steps. Self-contained: give it the
 * files; it talks to the desktop engine directly. In the browser only, it explains what needs the Mac app.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { ExternalLink, Play, Send, Square, TerminalSquare } from "lucide-react";
import { RUNTIMES, chooseRuntime, planSteps, runtimeById, stripAnsi, type RunPlan } from "@omniforge/core";
import { useApp } from "@/lib/store";
import { readSSE } from "@/lib/bridge";
import { requestApproval } from "@/lib/approvals";
import { Badge, Button, EmptyState, Input } from "@/components/ui/primitives";
import { cn } from "@/lib/utils";

export const MAC_APP_URL = "https://github.com/CartyChris/omniforge-re/releases/latest";
type Line = { kind: "step" | "stdout" | "stderr" | "info" | "error"; text: string };
type State = "idle" | "running" | "done" | "failed";

export function RunPanel({ files, className }: { files: Record<string, string>; className?: string }) {
  const bridge = useApp((s) => s.bridge); const bridgeState = useApp((s) => s.bridgeState);
  const desktop = bridgeState === "connected" && !!bridge && bridge.conn.kind === "ui";
  const detected = useMemo(() => chooseRuntime(files), [files]);
  const [override, setOverride] = useState<string>("");
  const runtime = (override ? runtimeById(override) : detected) ?? null;
  const plan = useMemo((): { plan?: RunPlan; error?: string } => { if (!runtime) return {}; try { return { plan: runtime.plan(files) }; } catch (e) { return { error: (e as Error).message }; } }, [runtime, files]);
  const [lines, setLines] = useState<Line[]>([]); const [state, setState] = useState<State>("idle");
  const [url, setUrl] = useState<string>(); const [stdin, setStdin] = useState("");
  const runId = useRef<string | undefined>(undefined); const ctrl = useRef<AbortController | undefined>(undefined); const logEnd = useRef<HTMLDivElement>(null);
  useEffect(() => { logEnd.current?.scrollIntoView({ block: "end" }); }, [lines]);
  useEffect(() => () => ctrl.current?.abort(), []);
  const push = (l: Line) => setLines((ls) => { const last = ls[ls.length - 1]; if (last && last.kind === l.kind && (l.kind === "stdout" || l.kind === "stderr")) return [...ls.slice(0, -1), { ...last, text: (last.text + l.text).slice(-200_000) }]; return [...ls, l].slice(-2000); });
  const steps = plan.plan ? planSteps(plan.plan) : [];
  const fileCount = Object.keys(files).length;

  const run = async () => {
    if (!bridge || !runtime || !plan.plan) return;
    const ok = await requestApproval({ kind: "command", title: `Run ${runtime.label} code on this Mac`, danger: !!plan.plan.shell, detail: `${fileCount} file(s) are copied into a new private scratch folder and run there with these steps (no shell${plan.plan.shell ? " — but this is a shell script, which can do anything you can" : ""}). Your keys and tokens are not passed in. The folder is deleted when the program ends.`, command: steps.map((s) => s.argv.join(" ")).join("\n") });
    if (!ok) return;
    ctrl.current?.abort(); const c = new AbortController(); ctrl.current = c;
    setLines([]); setUrl(undefined); setState("running"); runId.current = undefined;
    try {
      const res = await bridge.raw("POST", "/bridge/sandbox/run", { files, runtime: runtime.id, interactive: true, timeoutMs: plan.plan.web ? 600_000 : 120_000 }, c.signal);
      let ended = false;
      await readSSE(res, (ev, d) => {
        if (ev === "start") runId.current = d.runId;
        else if (ev === "step") push({ kind: "step", text: `$ ${(d.argv as string[]).join(" ")}` });
        else if (ev === "stdout" || ev === "stderr") push({ kind: ev, text: stripAnsi(String(d.text)) });
        else if (ev === "url") setUrl(String(d.url));
        else if (ev === "error") { push({ kind: "error", text: String(d.message) }); setState("failed"); ended = true; }
        else if (ev === "exit") {
          ended = true; setState(d.ok ? "done" : "failed");
          push({ kind: d.ok ? "info" : "error", text: d.timedOut ? `Stopped: it ran longer than the time limit.` : d.stopped ? "Stopped." : d.error ? `Could not run: ${d.error}` : `Exited with code ${d.code ?? d.signal}${d.phase && d.phase !== "run" ? ` during ${d.phase}` : ""} · ${(d.ms / 1000).toFixed(1)} s` });
        }
      }, c.signal);
      if (!ended) setState("failed");
    } catch (e) {
      if ((e as Error).name !== "AbortError") { push({ kind: "error", text: (e as Error).message }); setState("failed"); } else setState("done");
    } finally { runId.current = undefined; }
  };
  const stop = async () => { const id = runId.current; if (id && bridge) await bridge.post("/bridge/sandbox/stop", { runId: id }).catch(() => ctrl.current?.abort()); else ctrl.current?.abort(); };
  const send = async () => { const id = runId.current; if (!id || !bridge) return; const t = stdin; setStdin(""); push({ kind: "stdout", text: `${t}\n` }); await bridge.post("/bridge/sandbox/stdin", { runId: id, data: `${t}\n` }).catch(() => {}); };

  if (!desktop) {
    return (
      <EmptyState className={className} icon={<TerminalSquare className="size-5" />} title={`Running ${runtime ? runtime.label : "Python/Go/…"} needs the OmniForge Mac app`}
        body={<span>Running Python/Go/… needs the OmniForge Mac app: it runs the code in a private scratch folder on your Mac and streams the output here. The browser can still preview web code (HTML, CSS, JavaScript and React) in the Preview panel.</span>}
        action={<a className="inline-flex items-center gap-1.5 text-sm font-medium text-accent hover:underline" href={MAC_APP_URL} target="_blank" rel="noopener noreferrer">Download the Mac app <ExternalLink className="size-3.5" /></a>} />
    );
  }
  return (
    <div className={cn("flex h-full min-h-0 flex-col", className)}>
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2 text-xs">
        <label className="flex items-center gap-1.5 text-muted">Runtime
          <select aria-label="Runtime" className="h-7 rounded-md border border-line bg-surface px-1.5 text-xs text-fg" value={override} onChange={(e) => setOverride(e.target.value)} disabled={state === "running"}>
            <option value="">{detected ? `Auto: ${detected.label}` : "Auto: not detected"}</option>
            {RUNTIMES.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
          </select>
        </label>
        {runtime?.shell && <Badge tone="warn">shell script</Badge>}
        {state === "running" ? <Button size="sm" variant="secondary" icon={<Square className="size-3.5" />} onClick={() => void stop()}>Stop</Button>
          : <Button size="sm" variant="primary" icon={<Play className="size-3.5" />} disabled={!plan.plan} onClick={() => void run()}>Run</Button>}
        {state !== "idle" && <Badge tone={state === "running" ? "info" : state === "done" ? "ok" : "bad"} dot>{state}</Badge>}
        {steps.length > 0 && <code className="ml-auto truncate font-mono text-[11px] text-faint" title={steps.map((s) => s.argv.join(" ")).join("\n")}>{steps[steps.length - 1]!.argv.join(" ")}</code>}
      </div>
      {!runtime ? <EmptyState icon={<Play className="size-5" />} title="Nothing to run" body={fileCount ? "These files don't look like a program OmniForge knows how to run. Pick a runtime above, or use Preview for web pages." : "Add some code (for example main.py) and it can be run here."} />
        : plan.error ? <p className="p-3 text-sm text-bad">{plan.error}</p>
        : (
          <div className={cn("grid min-h-0 flex-1", url ? "grid-rows-[1fr_1fr]" : "grid-rows-[1fr]")}>
            <div className="min-h-0 overflow-y-auto bg-black/90 p-3 font-mono text-xs leading-relaxed text-zinc-100" role="log" aria-label="Program output" aria-live="polite">
              {lines.length === 0 && <p className="text-zinc-400">Press Run to run {runtime.label} code in a private scratch folder on this Mac. You'll see the exact steps first.</p>}
              {lines.map((l, i) => <pre key={i} className={cn("whitespace-pre-wrap break-words", l.kind === "step" && "text-sky-300", l.kind === "stderr" && "text-amber-300", l.kind === "error" && "text-red-400", l.kind === "info" && "text-emerald-300")}>{l.text}</pre>)}
              <div ref={logEnd} />
            </div>
            {url && <div className="flex min-h-0 flex-col border-t border-line"><div className="flex items-center gap-2 border-b border-line px-3 py-1.5 text-xs text-muted"><Badge tone="ok" dot>running app</Badge><span className="truncate font-mono">{url}</span><a className="ml-auto" href={url} target="_blank" rel="noopener noreferrer" aria-label="Open in a tab"><ExternalLink className="size-3.5" /></a></div><iframe title="Running app preview" src={url} className="min-h-0 flex-1 bg-white" sandbox="allow-scripts allow-same-origin allow-forms allow-modals" /></div>}
          </div>
        )}
      {state === "running" && (
        <form className="flex gap-2 border-t border-line p-2" onSubmit={(e) => { e.preventDefault(); void send(); }}>
          <Input className="h-8 font-mono text-xs" value={stdin} onChange={(e) => setStdin(e.target.value)} placeholder="Type input for the program and press Enter" aria-label="Program input" spellCheck={false} />
          <Button type="submit" size="sm" icon={<Send className="size-3.5" />}>Send</Button>
        </form>
      )}
    </div>
  );
}

export default RunPanel;
