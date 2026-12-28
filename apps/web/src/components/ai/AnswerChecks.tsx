import { useState } from "react";
import { CheckCircle2, CircleAlert, Quote, ShieldCheck, Trophy, XCircle } from "lucide-react";
import { normalizeForMatch, type CitationCheck, type CitationReport, type CitedChunk, type Compaction, type Draft, type VerifyReport } from "@omniforge/core";
import { cn } from "@/lib/utils";
import { Badge, Button } from "@/components/ui/primitives";
import { Markdown } from "@/components/ui/Markdown";

const OK = new Set(["verified", "supported"]);
const tone = (s: CitationCheck["status"]) => (s === "verified" ? "ok" : s === "supported" ? "info" : "bad") as "ok" | "info" | "bad";

/** The passage text with the quote highlighted (matched ignoring case/whitespace). */
function Highlighted({ text, quote }: { text: string; quote?: string }) {
  if (!quote) return <>{text}</>;
  const q = normalizeForMatch(quote).replace(/^["']|["'.,;:]$/g, "");
  // map normalised positions back: search case-insensitively on a whitespace-collapsed copy
  const flat = text.replace(/\s+/g, " ");
  const i = flat.toLowerCase().indexOf(q);
  if (i < 0) return <>{flat}</>;
  return <>{flat.slice(0, i)}<mark className="rounded bg-accent-soft px-0.5 text-fg">{flat.slice(i, i + q.length)}</mark>{flat.slice(i + q.length)}</>;
}

/** Citation checks for one answer: each [Rn] with its status; flagged ones say why; the cited passage opens with the quote marked. */
export function CitationReportView({ report, cited }: { report: CitationReport; cited: CitedChunk[] }) {
  const [open, setOpen] = useState<number | null>(null);
  if (!report.checks.length) return <p className="text-xs text-warn" data-testid="citation-report">Cite mode was on, but the answer cites no passages.</p>;
  return (
    <div className="space-y-1 rounded-lg border border-line bg-bg/60 p-2 text-xs" data-testid="citation-report" data-flagged={report.flagged}>
      <div className="flex flex-wrap items-center gap-1.5"><Quote className="size-3.5 text-muted" /><span className="font-medium">{report.cited} citation{report.cited === 1 ? "" : "s"} checked</span>{report.counts.verified > 0 && <Badge tone="ok">{report.counts.verified} verified</Badge>}{report.counts.supported > 0 && <Badge tone="info">{report.counts.supported} supported</Badge>}{report.flagged > 0 && <Badge tone="bad">{report.flagged} flagged</Badge>}</div>
      <ul className="space-y-1">
        {report.checks.map((c, i) => { const chunk = cited.find((x) => x.cite === (c.status === "misattributed" ? c.foundIn : c.cite)) ?? cited.find((x) => x.cite === c.cite); return (
          <li key={i} className={cn("rounded-md px-1.5 py-1", !OK.has(c.status) && "bg-bad/10")} data-testid="citation-check" data-status={c.status}>
            <button type="button" className="flex w-full items-start gap-1.5 text-left" onClick={() => setOpen(open === i ? null : i)} aria-expanded={open === i}>
              {OK.has(c.status) ? <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-ok" /> : <XCircle className="mt-0.5 size-3.5 shrink-0 text-bad" />}
              <span className="min-w-0"><Badge tone={tone(c.status)}>[{c.cite}] {c.status}</Badge> {c.quote ? <q className="text-fg">{c.quote}</q> : <span className="text-muted">{c.claim}</span>}<span className="block text-muted">{c.reason}</span></span>
            </button>
            {open === i && chunk && <blockquote className="mt-1 max-h-48 overflow-y-auto whitespace-pre-wrap rounded border-l-2 border-accent bg-elevated p-2 text-[11px] text-muted"><div className="mb-1 font-medium text-fg">[{chunk.cite}] {chunk.refTitle} — {chunk.label}</div><Highlighted text={chunk.text} quote={OK.has(c.status) || c.status === "misattributed" ? c.quote : undefined} /></blockquote>}
          </li>
        ); })}
      </ul>
    </div>
  );
}

export function VerifyReportView({ report }: { report: VerifyReport }) {
  return (
    <div className={cn("space-y-1 rounded-lg border p-2 text-xs", report.pass ? "border-ok/40 bg-ok/5" : "border-bad/40 bg-bad/5")} data-testid="verify-report" data-pass={report.pass}>
      <div className="flex flex-wrap items-center gap-1.5"><ShieldCheck className="size-3.5" /><span className="font-medium">Verify: {report.pass ? "pass" : "fail"}</span><span className="text-muted">· {report.judge} · {(report.ms / 1000).toFixed(1)} s</span></div>
      {report.error && <p className="text-bad">{report.summary}</p>}
      <ul className="space-y-0.5">{report.items.map((it) => <li key={it.id} className="flex items-start gap-1.5" data-testid="verify-item" data-pass={it.pass}>{it.pass ? <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-ok" /> : <CircleAlert className="mt-0.5 size-3.5 shrink-0 text-bad" />}<span className="min-w-0 [overflow-wrap:anywhere]"><span className="font-medium">{it.id}</span> {it.text} — <span className="text-muted">{it.reason}</span></span></li>)}</ul>
      {!report.error && report.summary && <p className="text-muted">{report.summary}</p>}
    </div>
  );
}

export interface BestOfInfo { drafts: Draft[]; winner: string; why?: string; scores?: Record<string, number>; reasons?: Record<string, string>; note?: string; judge?: string }

/** Best of N: the winning draft and why; the other drafts can be opened. */
export function BestOfView({ info }: { info: BestOfInfo }) {
  const [show, setShow] = useState<string | null>(null);
  return (
    <div className="space-y-1 rounded-lg border border-line bg-bg/60 p-2 text-xs" data-testid="bestof-report">
      <div className="flex flex-wrap items-center gap-1.5"><Trophy className="size-3.5 text-accent" /><span className="font-medium">Best of {info.drafts.length}: {info.winner} chosen</span>{info.judge && <span className="text-muted">by {info.judge}</span>}</div>
      {info.why && <p data-testid="bestof-why">Why: {info.why}</p>}
      {info.note && <p className="text-warn">{info.note}</p>}
      <div className="flex flex-wrap gap-1">{info.drafts.map((d) => <Button key={d.id} size="xs" variant={d.id === info.winner ? "soft" : "ghost"} aria-pressed={show === d.id} onClick={() => setShow(show === d.id ? null : d.id)}>{d.id}{info.scores?.[d.id] !== undefined ? ` · ${info.scores[d.id]}/10` : ""}{d.error ? " · failed" : ""}</Button>)}</div>
      {show && (() => { const d = info.drafts.find((x) => x.id === show)!; return <div className="rounded border border-line p-2">{info.reasons?.[d.id] && <p className="mb-1 text-muted">{info.reasons[d.id]}</p>}{d.error ? <p className="text-bad">{d.error}</p> : <Markdown text={d.text} />}</div>; })()}
    </div>
  );
}

/** Shown in the chat log where older messages were compacted; the summary can be read and the compaction undone. */
export function CompactionNotice({ c, count, onUndo }: { c: Compaction; count: number; onUndo: () => void }) {
  return (
    <div className="rounded-lg border border-dashed border-line bg-elevated/60 px-3 py-2 text-xs text-muted" role="note" data-testid="compaction-notice" data-compaction-id={c.id}>
      <div className="flex flex-wrap items-center gap-2"><span>Context compacted: {count} earlier message{count === 1 ? "" : "s"} summarised into a mission-state note (~{c.tokensBefore.toLocaleString()} → ~{c.tokensAfter.toLocaleString()} tokens, {c.method === "model" ? "model summary" : "extractive summary"}). Pins and the plan were kept.</span><Button size="xs" variant="ghost" onClick={onUndo}>Undo compaction</Button></div>
      <details className="mt-1"><summary className="cursor-pointer">View summary</summary><div className="mt-1 whitespace-pre-wrap text-fg" data-testid="compaction-summary">{c.summary}</div></details>
    </div>
  );
}
