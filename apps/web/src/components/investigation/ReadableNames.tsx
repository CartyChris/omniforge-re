import { useEffect, useMemo, useRef, useState } from "react";
import { CaseSensitive, Save, Sparkles, StopCircle } from "lucide-react";
import { toast } from "sonner";
import { askModelNames, looksMinified, modelKey, readableFile, runNamesJob, type Investigation, type NamesJob, type NamesJobResult, type SourceFile } from "@omniforge/core";
import { useApp } from "@/lib/store";
import { ask, pickModel } from "@/lib/ai";
import { fmtNum } from "@/lib/utils";
import { Badge, Button, CopyButton, Progress, Segmented, Spinner } from "@/components/ui/primitives";
import { Dialog, DialogContent, Select } from "@/components/ui/overlay";
import { KindBadge } from "@/components/domain/bits";

const IN_PAGE = 100_000; // characters; longer files are analysed in a worker so the page stays responsive
const SHOWN = 100_000;
const replies = new Map<string, string>(); // a model's answers, by model and question, until the page is closed

/** Short files right here, long ones in a worker that stops with `signal`. */
function runJob(job: NamesJob, signal: AbortSignal): Promise<NamesJobResult> {
  if (job.code.length <= IN_PAGE) return new Promise((r) => setTimeout(r, 0)).then(() => runNamesJob(job)); // after the first paint
  const w = new Worker(new URL("../../lib/names.worker.ts", import.meta.url), { type: "module", name: "names" });
  return new Promise<NamesJobResult>((resolve, reject) => {
    const stop = () => reject(new DOMException("Aborted", "AbortError"));
    signal.addEventListener("abort", stop, { once: true }); if (signal.aborted) stop();
    w.onmessage = (e: MessageEvent) => (e.data.type === "done" ? resolve(e.data.result) : reject(new Error(e.data.message)));
    w.onerror = (e) => reject(new Error(`The analysis stopped unexpectedly${e.message ? `: ${e.message}` : ""}.`));
    w.postMessage(job);
  }).finally(() => w.terminate());
}

/** Offered under the header of a JavaScript file that looks minified; renders nothing for any other file. */
export default function ReadableNames({ inv, file, onSaved }: { inv: Investigation; file: SourceFile; onSaved: (f: SourceFile) => void }) {
  const offer = useMemo(() => file.content !== undefined && (/\.[cm]?js$/i.test(file.path) || file.language === "JavaScript") && looksMinified(file.content), [file]);
  const [open, setOpen] = useState(false);
  if (!offer) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line px-4 py-2">
      <Button size="xs" variant="secondary" icon={<CaseSensitive className="size-3.5" />} onClick={() => setOpen(true)}>Make names readable</Button>
      <span className="min-w-0 text-xs text-muted">This file looks minified.</span>
      <Dialog open={open} onOpenChange={setOpen}>{open && <DialogContent title="Readable names" description="Replaces short variable names. Nothing else in the code changes." className="max-w-4xl"><Panel inv={inv} file={file} code={file.content!} onSaved={(f) => { setOpen(false); onSaved(f); }} /></DialogContent>}</Dialog>
    </div>
  );
}

function Panel({ inv, file, code, onSaved }: { inv: Investigation; file: SourceFile; code: string; onSaved: (f: SourceFile) => void }) {
  const { models, settings, saveInvestigation } = useApp();
  const [cur, setCur] = useState<NamesJobResult | null>(null); const [failed, setFailed] = useState("");
  const [view, setView] = useState<"after" | "before">("after"); const [n, setN] = useState(40);
  const [asking, setAsking] = useState<{ done: number; total: number } | null>(null); const [said, setSaid] = useState("");
  const usable = useMemo(() => models.filter((m) => m.capabilities.includes("chat") && (!settings.localOnly || m.local)), [models, settings.localOnly]);
  const [picked, setPicked] = useState<string>(); const routed = pickModel("extract")?.model;
  const model = usable.find((m) => modelKey(m) === picked) ?? usable.find((m) => routed && modelKey(m) === modelKey(routed)) ?? usable[0];
  const life = useRef(new AbortController()); const request = useRef<AbortController | null>(null);

  useEffect(() => {
    const c = new AbortController(); life.current = c;
    runJob({ code }, c.signal).then((r) => { if (!c.signal.aborted) setCur(r); }, (e) => { if (!c.signal.aborted) setFailed((e as Error).message); });
    return () => { c.abort(); request.current?.abort(); };
  }, [code]);

  const askModel = async () => {
    if (!model || !cur?.plan) return;
    const c = new AbortController(); request.current = c; const key = modelKey(model); setSaid(""); setAsking({ done: 0, total: cur.plan.batches.length });
    try {
      const r = await askModelNames(cur.plan, {
        model: model.name ?? model.id, signal: c.signal, onProgress: setAsking,
        cache: { get: (k) => replies.get(`${key} ${k}`), set: (k, v) => { replies.set(`${key} ${k}`, v); } },
        ask: async (q) => (await ask("extract", q.prompt, { system: q.system, json: true, signal: q.signal, model })).text,
      });
      if (life.current.signal.aborted) return;
      const next = r.names.length ? await runJob({ code, chosen: [...cur.chosen, ...r.names] }, life.current.signal) : cur;
      const got = next.result.ok ? next.result.renames.length - cur.result.renames.length : 0;
      if (next.result.ok) setCur(next); // a result that failed its check is not shown: the names from before stay
      setSaid([
        r.cancelled ? `Stopped. ${got} name${got === 1 ? "" : "s"} that had already arrived ${got === 1 ? "was" : "were"} kept.` : `${got} more name${got === 1 ? "" : "s"} from ${model.name ?? model.id}.`,
        r.dropped ? `${r.dropped} suggestion${r.dropped === 1 ? " was" : "s were"} not usable as a name.` : "",
        r.failed.length ? `${r.failed.length} request${r.failed.length === 1 ? "" : "s"} failed: ${r.failed[0]}` : "", next.result.ok ? "" : next.result.error ?? "",
      ].filter(Boolean).join(" "));
    } catch (e) { if (!life.current.signal.aborted) setSaid((e as Error).message); } finally { if (!life.current.signal.aborted) setAsking(null); }
  };
  const save = async () => {
    const f = await readableFile(file, cur!.result);
    saveInvestigation({ ...inv, files: [...inv.files.filter((x) => x.path !== f.path), f] });
    toast.success(`Saved as ${f.path}`); onSaved(f);
  };

  if (failed || (cur && !cur.result.ok)) return <p role="alert" className="text-sm text-bad [overflow-wrap:anywhere]">{failed || cur!.result.error}{file.truncated ? " Only the first part of this file was stored, which may be why." : ""}</p>;
  if (!cur) return <div role="status" className="flex items-center gap-2 text-sm text-muted"><Spinner />Reading the code…</div>;
  const { result, plan } = cur; const text = view === "after" ? result.code : code;
  return (
    <div className="space-y-4 text-sm">
      <div className="flex flex-wrap items-center gap-2"><KindBadge kind="inferred" /><p role="status" className="min-w-0"><strong className="font-medium">{fmtNum(result.renames.length)}</strong> of {fmtNum(result.total)} variables renamed. Checked: only names changed.</p></div>
      <div className="flex flex-wrap items-center gap-2">
        <Segmented size="sm" value={view} onChange={setView} options={[{ value: "before", label: "Before" }, { value: "after", label: "After" }]} />
        <CopyButton text={text} />
        <Button size="sm" variant="primary" className="sm:ml-auto" icon={<Save className="size-4" />} disabled={!result.renames.length || !!asking} onClick={() => void save()}>Save as a new file</Button>
      </div>
      <pre tabIndex={0} aria-label={view === "after" ? "Code with readable names" : "Original code"} data-testid="names-code" className="max-h-72 overflow-auto whitespace-pre-wrap rounded-lg border border-line bg-bg p-3 font-mono text-xs leading-relaxed [overflow-wrap:anywhere]">{text.length > SHOWN ? `${text.slice(0, SHOWN)}\n… (preview cut; saving keeps the whole file)` : text}</pre>

      {plan && plan.asked > 0 && <section aria-label="Names from a model" className="space-y-3 rounded-lg border border-line p-3">
        <div className="space-y-1"><h3 className="font-medium">Use a model for better names</h3>
          <p className="text-xs text-muted">{fmtNum(result.unnamed)} short names are left. The model only suggests names and never writes code, so it cannot change what the file does.</p></div>
        {model ? <>
          <div className="flex flex-wrap items-center gap-2">
            <div className="w-full min-w-0 sm:w-64"><Select label="Model for names" value={modelKey(model)} onValueChange={setPicked} disabled={!!asking} options={usable.map((m) => ({ value: modelKey(m), label: m.name ?? m.id }))} /></div>
            {asking ? <Button size="md" variant="danger" icon={<StopCircle className="size-4" />} onClick={() => request.current?.abort()}>Stop</Button>
              : <Button size="md" variant="secondary" icon={<Sparkles className="size-4" />} onClick={() => void askModel()}>Ask for names</Button>}
          </div>
          {asking ? <div className="space-y-1.5"><Progress value={asking.done / asking.total} /><p role="status" className="text-xs text-muted">{asking.done} of {asking.total} requests answered</p></div>
            : <p className="text-xs text-muted" data-testid="names-estimate">Up to {plan.batches.length} request{plan.batches.length === 1 ? "" : "s"} for {fmtNum(plan.asked)} names, about {fmtNum(plan.tokens.input + plan.tokens.output)} tokens (estimate).{plan.left ? ` ${fmtNum(plan.left)} more need another round.` : ""} {model.local ? "The code stays on this device." : `Parts of the code are sent to ${model.provider.replace(/^cli:/, "")}.`}</p>}
        </> : <p className="text-xs text-muted">{settings.localOnly ? "Local-only mode is on and no local model is connected." : "Connect a model in AI Studio to use this."}</p>}
      </section>}
      {said && <p role="status" className="text-xs text-muted [overflow-wrap:anywhere]">{said}</p>}

      {result.renames.length > 0 && <section aria-label="Changed names"><h3 className="mb-1.5 text-xs font-medium uppercase tracking-wider text-faint">Changed names</h3>
        <ul className="divide-y divide-line rounded-lg border border-line">{result.renames.slice(0, n).map((r) => <li key={r.id} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 px-3 py-1.5"><span className="font-mono text-xs [overflow-wrap:anywhere]">{r.from} → {r.to}</span>{r.source === "model" && <Badge tone="accent">model</Badge>}<span className="min-w-0 text-xs text-muted [overflow-wrap:anywhere]">{r.reason}, line {fmtNum(r.line)}</span></li>)}</ul>
        {n < result.renames.length && <div className="flex justify-center p-2"><Button size="sm" variant="ghost" onClick={() => setN(n + 100)}>Show {Math.min(100, result.renames.length - n)} more ({fmtNum(result.renames.length - n)} left)</Button></div>}
      </section>}
      <ul className="list-disc space-y-1 pl-5 text-xs text-muted">{result.notes.map((x) => <li key={x}>{x}</li>)}</ul>
    </div>
  );
}
