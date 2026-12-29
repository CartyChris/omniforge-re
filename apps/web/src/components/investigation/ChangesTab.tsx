import { useId, useMemo, useState } from "react";
import { Download, FileSearch, GitCompare } from "lucide-react";
import { CHANGE_AREAS, CHANGES_SCOPE_NOTE, changeAreaLabel, changesMarkdown, numberSpans, whatChanged, type ChangeItem, type ChangeLevel, type ChangeReport, type Investigation } from "@omniforge/core";
import { audit } from "@/lib/audit";
import { ago, download } from "@/lib/utils";
import { Badge, Button, Card, EmptyState, Segmented } from "@/components/ui/primitives";
import { Select } from "@/components/ui/overlay";
import { EvidenceChips, EvidenceProvider } from "@/components/investigation/EvidenceLink";

const TONE = { high: "bad", medium: "warn", low: "info", info: "neutral" } as const;
const LEVELS: ChangeLevel[] = ["high", "medium", "low", "info"];
const PAGE = 50;
const when = (iso: string) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? "unknown date" : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }); };

/** A line with its prices and other numbers marked. */
const Line = ({ text }: { text: string }) => <>{numberSpans(text).map((s, i) => (s.kind ? <mark key={i} className={s.kind === "price" ? "rounded bg-warn/20 px-0.5 font-medium text-fg" : "bg-transparent font-medium text-fg"}>{s.text}</mark> : <span key={i}>{s.text}</span>))}</>;

function Item({ item, earlier, later, words }: { item: ChangeItem; earlier: Investigation; later: Investigation; words: [string, string] }) {
  const [open, setOpen] = useState(false); const id = useId();
  const pair = item.before !== undefined || item.after !== undefined; const lines = pair ? [] : (item.lines ?? []);
  const more = lines.length > 0 || (item.pages?.length ?? 0) > 1 || item.evidence.before.length > 0 || item.evidence.after.length > 0;
  return (
    <li><Card className="space-y-2 p-4" data-testid="change-item">
      <div className="flex flex-wrap items-start gap-2"><Badge tone={TONE[item.level]}>{item.level}</Badge><Badge>{changeAreaLabel(item.area, 1)}</Badge><p className="min-w-0 basis-full text-sm font-medium [overflow-wrap:anywhere] sm:flex-1 sm:basis-0">{item.text}</p></div>
      {pair && <dl className="grid gap-2 text-[13px] sm:grid-cols-2">{([[words[0], item.before], [words[1], item.after]] as const).map(([label, v]) => <div key={label} className="min-w-0 rounded-lg border border-line bg-bg p-2"><dt className="text-[11px] font-medium text-muted">{label}</dt><dd className="[overflow-wrap:anywhere]">{v === undefined ? <span className="text-muted">Nothing</span> : <Line text={v} />}</dd></div>)}</dl>}
      {more && <Button size="xs" variant="ghost" aria-expanded={open} aria-controls={id} icon={<FileSearch className="size-3.5" />} onClick={() => setOpen(!open)}>{open ? "Hide details" : lines.length ? "Show lines and evidence" : "Show evidence"}</Button>}
      {more && <div id={id} hidden={!open} className="space-y-2">{open && <>
        {lines.length > 0 && <ul className="space-y-0.5 rounded-lg border border-line bg-bg p-2 font-mono text-xs">{lines.map((l, i) => <li key={i} className={`flex gap-2 ${l.kind === "+" ? "text-ok" : l.kind === "-" ? "text-bad" : "text-muted"}`}><span aria-hidden>{l.kind === " " ? "\u00a0" : l.kind}</span><span className="min-w-0 [overflow-wrap:anywhere]"><span className="sr-only">{l.kind === "+" ? `${words[1]}: ` : l.kind === "-" ? `${words[0]}: ` : ""}</span><Line text={l.text} /></span></li>)}{item.moreLines ? <li className="text-muted">and {item.moreLines} more</li> : null}</ul>}
        {(item.pages?.length ?? 0) > 1 && <p className="text-xs text-muted [overflow-wrap:anywhere]">Pages: {item.pages!.slice(0, 30).join(", ")}{item.pages!.length > 30 ? ` and ${item.pages!.length - 30} more` : ""}</p>}
        <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-muted">{([[words[0], earlier, item.evidence.before], [words[1], later, item.evidence.after]] as const).map(([label, inv, ids]) => ids.length > 0 && <span key={label} className="inline-flex flex-wrap items-center gap-1.5">{label}<EvidenceProvider inv={inv}><EvidenceChips ids={ids} /></EvidenceProvider></span>)}</div>
      </>}</div>}
    </Card></li>
  );
}

function exportChanges(r: ChangeReport, format: "md" | "json") {
  const name = `${r.later.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "target"}-changes`;
  void audit("comparison exported", `${r.earlier.name} → ${r.later.name} (${format})`);
  if (format === "md") download(`${name}.md`, changesMarkdown(r), "text/markdown"); else download(`${name}.json`, JSON.stringify(r, null, 2), "application/json");
}

/** The ranked differences between two analyses: limits first, then summary, filters, list and export. */
export function ChangesView({ a, b }: { a: Investigation; b: Investigation }) {
  const r = useMemo(() => whatChanged(a, b), [a, b]);
  const [level, setLevel] = useState<"all" | ChangeLevel>("all"); const [area, setArea] = useState("all"); const [n, setN] = useState(PAGE);
  const [earlier, later] = r.earlier.id === a.id ? [a, b] : [b, a]; const words: [string, string] = r.sameTarget ? ["Before", "After"] : ["First", "Second"];
  const areas = CHANGE_AREAS.filter((x) => r.items.some((i) => i.area === x)); const at = areas.find((x) => x === area) ?? "all";
  const inArea = r.items.filter((i) => at === "all" || i.area === at); const rows = inArea.filter((i) => level === "all" || i.level === level);
  return (
    <section aria-label={r.sameTarget ? "What changed" : "Differences"} className="space-y-3">
      {r.limits.length > 0 && <div role="note" className="rounded-xl border border-warn/30 bg-warn/10 p-3 text-[13px] text-fg"><p className="font-medium">What this comparison cannot tell</p><ul className="mt-1 list-disc space-y-0.5 pl-4 [overflow-wrap:anywhere]">{r.limits.map((l) => <li key={l}>{l}</li>)}</ul></div>}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0"><p className="text-sm font-medium" data-testid="changes-summary">{r.summary}</p><p className="text-xs text-muted">{r.sameTarget ? `${when(r.earlier.startedAt)} → ${when(r.later.startedAt)}` : `First: ${r.earlier.name}. Second: ${r.later.name}.`}</p></div>
        <div className="flex flex-wrap gap-2"><Button size="sm" icon={<Download className="size-4" />} aria-label="Export the changes as Markdown" onClick={() => exportChanges(r, "md")}>Markdown</Button><Button size="sm" icon={<Download className="size-4" />} aria-label="Export the changes as JSON" onClick={() => exportChanges(r, "json")}>JSON</Button></div>
      </div>
      {r.items.length > 0 ? <>
        <div className="flex flex-wrap items-center gap-2"><Segmented size="sm" value={level} onChange={(v) => { setLevel(v); setN(PAGE); }} options={[{ value: "all", label: `All ${inArea.length}` }, ...LEVELS.map((l) => ({ value: l, label: `${l} ${inArea.filter((i) => i.level === l).length}` }))]} />
          <Select className="w-52 max-w-full" label="Kind of change" value={at} onValueChange={(v) => { setArea(v); setN(PAGE); }} options={[{ value: "all", label: "Every kind of change" }, ...areas.map((x) => { const c = r.items.filter((i) => i.area === x).length; return { value: x, label: `${changeAreaLabel(x, c)} (${c})` }; })]} /></div>
        {rows.length ? <ol className="space-y-2">{rows.slice(0, n).map((i, k) => <Item key={`${level}:${at}:${k}:${i.text}`} item={i} earlier={earlier} later={later} words={words} />)}</ol> : <p role="status" className="px-1 py-4 text-sm text-muted">Nothing at this level.</p>}
        {rows.length > n && <Button size="sm" variant="ghost" onClick={() => setN(n + PAGE)}>Show {Math.min(PAGE, rows.length - n)} more</Button>}
        {r.dropped > 0 && <p className="text-xs text-muted">{r.dropped} lighter changes are not listed.</p>}
      </> : <Card><EmptyState icon={<GitCompare className="size-5" />} title={r.sameTarget ? "Nothing changed" : "No differences"} body={r.limits.length ? "Within what both analyses read. See the limits above." : "Both analyses read the same things and found them equal."} /></Card>}
      {r.findings.still.length > 0 && <details className="rounded-xl border border-line p-3 text-[13px]"><summary className="cursor-pointer font-medium">{r.findings.still.length} {changeAreaLabel("finding", r.findings.still.length)} in both</summary><ul className="mt-2 space-y-1">{r.findings.still.map((f, i) => <li key={i} className="flex flex-wrap items-center gap-2 [overflow-wrap:anywhere]"><Badge>{f.severity}</Badge><span className="min-w-0">{f.title}</span></li>)}</ul></details>}
      {([[r.notCompared.earlierOnly, r.sameTarget ? "only the earlier run read" : "only the first analysis read"], [r.notCompared.laterOnly, r.sameTarget ? "only the later run read" : "only the second analysis read"]] as const).map(([xs, label]) => xs.length > 0 && <details key={label} className="rounded-xl border border-line p-3 text-[13px]"><summary className="cursor-pointer font-medium">{xs.length} {changeAreaLabel("page", xs.length)} {label}</summary><ul className="mt-2 space-y-0.5 font-mono text-xs text-muted [overflow-wrap:anywhere]">{xs.map((p) => <li key={p}>{p}</li>)}</ul></details>)}
      <p className="text-xs text-muted">{CHANGES_SCOPE_NOTE}</p>
    </section>
  );
}

/** What changed on this target since an earlier analysis of it (`earlier`: newest first, never empty). */
export function ChangesTab({ inv, earlier }: { inv: Investigation; earlier: Investigation[] }) {
  const [id, setId] = useState(""); const from = earlier.find((i) => i.id === id) ?? earlier[0]!;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 text-[13px] text-muted"><span>Compared with the analysis from</span>
        {earlier.length > 1 ? <Select className="w-64 max-w-full" label="Earlier analysis" value={from.id} onValueChange={setId} options={earlier.map((i) => ({ value: i.id, label: when(i.startedAt), hint: `${ago(i.startedAt)}${i.status === "done" ? "" : ", not finished"}` }))} /> : <span className="font-medium text-fg">{when(from.startedAt)}</span>}
      </div>
      <ChangesView key={from.id} a={from} b={inv} />
    </div>
  );
}
