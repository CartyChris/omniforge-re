import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router";
import { ArrowUpRight, GitCompare, Microscope, Plus, Search, Star, Tag, Trash2, X } from "lucide-react";
import { addTag, allTags, filterInvestigations, numberRuns, rebuildReadiness, removeTag, together, type Investigation } from "@omniforge/core";
import { useApp } from "@/lib/store";
import { ago } from "@/lib/utils";
import { Badge, Button, Card, EmptyState, Input, Segmented, SectionTitle } from "@/components/ui/primitives";
import { CoverageRing, StatusBadge, TechChips } from "@/components/domain/bits";
import { ConfirmDialog, type Confirmation } from "@/components/workspace/ConfirmDialog";

export default function Investigations() {
  const { project, removeInvestigation, patchInvestigation } = useApp();
  const nav = useNavigate(); const [confirming, setConfirming] = useState<Confirmation | null>(null);
  const [pick, setPick] = useState<string[]>([]); const [q, setQ] = useState(""); const [f, setF] = useState<"all" | "web" | "source" | "attention">("all"); const [tag, setTag] = useState<string | null>(null);
  const all = useMemo(() => ((project?.investigations ?? []) as unknown as Investigation[]).slice().sort((a, b) => b.startedAt.localeCompare(a.startedAt)), [project]);
  const tags = useMemo(() => allTags(all), [all]);
  const activeTag = tag && tags.some((t) => t.tag === tag) ? tag : null;
  const runs = useMemo(() => numberRuns(all), [all]);
  const rows = together(filterInvestigations(all.filter((i) => f === "all" || (f === "web" ? i.pages.length > 0 : f === "source" ? i.pages.length === 0 : ["error", "interrupted", "cancelled"].includes(i.status))), { tag: activeTag, q }));
  return (
    <div className="mx-auto max-w-5xl space-y-5 p-4 sm:p-6">
      <ConfirmDialog ask={confirming} onClose={() => setConfirming(null)} />
      <SectionTitle title="Investigations" sub="Every analysis you've run in this project. Open one for pages, stack, features, graphs, findings and the evidence behind each." right={<div className="flex gap-2">{all.length > 1 && <Button variant="secondary" icon={<GitCompare className="size-4" />} disabled={pick.length !== 2} title={pick.length === 2 ? undefined : "Tick two investigations to compare"} onClick={() => nav(`/investigations/compare?a=${pick[0]}&b=${pick[1]}`)}>Compare{pick.length ? ` (${pick.length}/2)` : ""}</Button>}<Button variant="primary" icon={<Plus className="size-4" />} onClick={() => nav("/analyze")}>New</Button></div>} />
      {all.length > 0 && <div className="flex flex-wrap items-center justify-between gap-3"><div className="relative w-full max-w-xs"><Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-faint" /><Input className="pl-8" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search investigations…" aria-label="Search investigations" /></div><Segmented size="sm" value={f} onChange={setF} options={[{ value: "all", label: `All ${all.length}` }, { value: "web", label: "Websites" }, { value: "source", label: "Source" }, { value: "attention", label: "Needs attention" }]} /></div>}
      {tags.length > 0 && <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter by tag"><Tag className="size-3.5 text-muted" aria-hidden /><TagFilter on={!activeTag} onClick={() => setTag(null)}>All tags</TagFilter>{tags.map((t) => <TagFilter key={t.tag} on={activeTag === t.tag} onClick={() => setTag(activeTag === t.tag ? null : t.tag)}>#{t.tag} <span className="tabular-nums opacity-80">{t.count}</span></TagFilter>)}</div>}
      {all.length === 0 ? <Card><EmptyState icon={<Microscope className="size-5" />} title="No investigations yet" body="Paste a website or GitHub repo, or drop a folder or ZIP, to start one." action={<Button variant="primary" onClick={() => nav("/analyze")}>Analyze something</Button>} /></Card>
        : rows.length === 0 ? <Card><EmptyState title="Nothing matches" body="Try a different search or filter." /></Card>
        : <div className="stagger grid gap-3 md:grid-cols-2">{rows.map((i) => (
          <Card key={i.id} data-testid="inv-card" className="lift group relative transition hover:border-line-strong hover:bg-elevated">
            <Link to={`/investigations/${i.id}`} className="flex gap-3 p-4">
              <CoverageRing value={i.coverage.score} size={52} />
              <div className="min-w-0 flex-1 space-y-2"><div className="flex items-center gap-2"><span className="truncate text-sm font-semibold">{i.name}</span><StatusBadge s={i.status} /></div><p className="truncate text-xs text-muted">{i.targets.map((t) => t.value).join(" · ")}</p><TechChips inv={i} max={4} />
                <div className="flex flex-wrap gap-1.5 text-xs text-muted"><Badge>{i.pages.length ? `${i.pages.length} pages` : `${i.files.length} files`}</Badge><Badge>{i.features.length} features</Badge><Badge>{i.findings.length} findings</Badge><ReadinessBadge inv={i} /><span className="ml-auto self-center text-faint">{ago(i.startedAt)}</span></div></div>
              <ArrowUpRight className="size-4 shrink-0 text-faint transition group-hover:text-fg" />
            </Link>
            {runs.has(i.id) && <div className="flex flex-wrap items-center gap-2 px-4 pb-2 pr-24 text-xs" data-testid="inv-runs"><Badge title="Analyses of the same target, oldest first">Run {runs.get(i.id)!.run} of {runs.get(i.id)!.of}</Badge>{runs.get(i.id)!.compare && <Link to={`/investigations/${i.id}?tab=changes`} className="inline-flex items-center gap-1 text-accent hover:underline" aria-label={`What changed in ${i.name}, run ${runs.get(i.id)!.run}`}><GitCompare className="size-3.5" />What changed</Link>}</div>}
            <TagEditor inv={i} onChange={(tags) => patchInvestigation(i.id, { tags })} onPick={setTag} />
            <button type="button" onClick={() => patchInvestigation(i.id, { pinned: !i.pinned })} aria-pressed={!!i.pinned} aria-label={i.pinned ? `Unpin ${i.name}` : `Pin ${i.name}`} title={i.pinned ? "Unpin" : "Pin to the top"} className={`absolute right-9 top-2 rounded-md p-1.5 transition hover:bg-overlay ${i.pinned ? "text-warn" : "text-muted hover:text-fg"}`}><Star className={`size-3.5 ${i.pinned ? "fill-current" : ""}`} /></button>
            <label className="absolute bottom-3 right-3 flex items-center gap-1 text-[11px] text-faint"><input type="checkbox" aria-label={`Select ${i.name} to compare`} checked={pick.includes(i.id)} disabled={!pick.includes(i.id) && pick.length >= 2} onChange={(e) => setPick((p) => (e.target.checked ? [...p, i.id] : p.filter((x) => x !== i.id)))} />compare</label>
            <button onClick={() => setConfirming({ title: `Delete “${i.name}”?`, body: "Its pages, findings and evidence are deleted from this project.", action: "Delete", run: () => removeInvestigation(i.id) })} className="absolute right-2 top-2 hidden [@media(hover:none)]:block group-focus-within:block rounded-md p-1.5 text-faint transition hover:bg-bad/10 hover:text-bad group-hover:block" aria-label={`Delete ${i.name}`}><Trash2 className="size-3.5" /></button>
          </Card>))}</div>}
    </div>
  );
}

/** Compact rebuild-readiness badge — the same formula as the Insights tab (rebuildReadiness in @omniforge/core). */
function ReadinessBadge({ inv }: { inv: Investigation }) {
  const { score, reasons } = useMemo(() => rebuildReadiness(inv), [inv]);
  return <span data-testid="readiness-badge"><Badge tone={score >= 75 ? "ok" : score >= 50 ? "warn" : "bad"} title={`Rebuild readiness ${score}/100 — ${reasons.map((r) => `${r.label} ${r.points}/${r.max}`).join("; ")}`}><span className="sr-only">Rebuild </span>Readiness {score}<span className="sr-only"> out of 100</span></Badge></span>;
}

function TagFilter({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return <button type="button" aria-pressed={on} onClick={onClick} className={`rounded-full border px-2.5 py-0.5 text-xs transition ${on ? "border-accent bg-accent/15 text-fg" : "border-line text-muted hover:border-line-strong hover:text-fg"}`}>{children}</button>;
}

/** Tag chips + an inline "add tag" field. Enter or comma adds; × removes; clicking a chip filters by it. */
function TagEditor({ inv, onChange, onPick }: { inv: Investigation; onChange: (tags: string[]) => void; onPick: (t: string) => void }) {
  const [v, setV] = useState("");
  const commit = () => { if (v.trim()) { onChange(addTag(inv.tags, v)); setV(""); } };
  return (
    <div className="flex flex-wrap items-center gap-1.5 px-4 pb-3 pr-24" data-testid="inv-tags">
      {(inv.tags ?? []).map((t) => (
        <span key={t} className="inline-flex items-center rounded-full border border-line bg-bg text-[11px] text-muted">
          <button type="button" className="py-0.5 pl-2 pr-1 hover:text-fg" onClick={() => onPick(t)} title={`Show only #${t}`}>#{t}</button>
          <button type="button" className="rounded-full py-0.5 pl-0.5 pr-1.5 hover:text-bad" onClick={() => onChange(removeTag(inv.tags, t))} aria-label={`Remove tag ${t} from ${inv.name}`}><X className="size-3" /></button>
        </span>
      ))}
      <input value={v} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === ",") { e.preventDefault(); commit(); } }} onBlur={commit} placeholder="+ tag" aria-label={`Add a tag to ${inv.name}`} className="h-6 w-20 rounded-full border border-dashed border-line bg-transparent px-2 text-[11px] text-fg placeholder:text-muted focus:w-28 focus:border-accent focus:outline-none" />
    </div>
  );
}
