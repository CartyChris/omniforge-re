import { useMemo, useState, type ReactNode } from "react";
import { DoorOpen, FileWarning, KeyRound, Layers, PackageSearch, ShieldAlert } from "lucide-react";
import { packageOf, packageTitle, SDK_CATEGORY, type Investigation, type PackageList } from "@omniforge/core";
import { Badge, Button, Card, CardBody, CardHeader, CardTitle } from "@/components/ui/primitives";
import { fmtNum } from "@/lib/utils";
import { Filter, More } from "./DataTabs";

/** Shown first, in this order; the other facts wait behind a button. */
const HEADLINE = ["id", "bundleId", "version", "versionCode", "build", "minSdk", "minOs", "minBrowser", "minEditor", "requiresPython", "javaVersion", "targetSdk", "targetFramework", "sdk", "electronVersion", "architecture", "abis", "architectures", "vendor", "authors", "description"];
/** From this many rows on, a list has a box to filter it. */
const LONG = 12, PAGE = 20;
const CONFIDENCE = { high: "ok", medium: "info", low: "warn" } as const;
const day = (iso: string) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString(undefined, { dateStyle: "medium" }); };

/** Where a row was read from. */
const From = ({ children, verb = "Read from" }: { children: string; verb?: string }) => (children ? <p className="text-[11px] text-muted [overflow-wrap:anywhere]">{verb} <span className="font-mono">{children}</span></p> : null);

/** One card with a list: a filter when it is long, twenty rows at first, and what the caps left out. */
function ListCard<T>({ title, icon, note, items, left = 0, search, empty, noun, children, footer }: { title: string; icon: ReactNode; note?: string; items: T[]; left?: number; search: (x: T) => string; empty: string; noun: string; children: (rows: T[]) => ReactNode; footer?: ReactNode }) {
  const [q, setQ] = useState(""); const [n, setN] = useState(PAGE);
  const rows = useMemo(() => { const w = q.trim().toLowerCase(); return w ? items.filter((x) => search(x).toLowerCase().includes(w)) : items; }, [items, q]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Card className="overflow-hidden" role="region" aria-label={title}>
      <CardHeader><CardTitle className="flex min-w-0 items-center gap-2">{icon}<span className="min-w-0">{title}</span></CardTitle>{items.length > 0 && <span className="shrink-0 text-xs text-muted">{q.trim() ? `${fmtNum(rows.length)} of ${fmtNum(items.length)}` : fmtNum(items.length)}</span>}</CardHeader>
      {note && items.length > 0 && <p className="px-4 pt-3 text-xs text-muted">{note}</p>}
      {items.length > LONG && <div className="px-4 pt-3"><Filter value={q} onChange={(v) => { setQ(v); setN(PAGE); }} placeholder={`Filter ${noun}…`} /></div>}
      {!items.length ? <CardBody className="text-[13px] text-muted">{empty}</CardBody> : !rows.length ? <CardBody className="text-[13px] text-muted">Nothing matches “{q.trim()}”.</CardBody> : children(rows.slice(0, n))}
      <More n={n} total={rows.length} onMore={() => setN(n + 100)} />
      {left > 0 && <p className="px-4 pb-3 text-xs text-muted">{fmtNum(left)} more in the file are not kept here, so that saved projects stay small.</p>}
      {footer}
    </Card>
  );
}

/** The app at a glance: only what its package states about itself, each row with the file it was read from. */
export function AppTab({ inv }: { inv: Investigation }) {
  const p = useMemo(() => packageOf(inv), [inv]); const [all, setAll] = useState(false);
  const sorted = useMemo(() => { const at = (k: string) => { const i = HEADLINE.indexOf(k); return i < 0 ? HEADLINE.length : i; }; return p ? [...p.facts].sort((a, b) => at(a.key) - at(b.key)) : []; }, [p]);
  if (!p) return null;
  const head = Math.min(8, sorted.filter((f) => HEADLINE.includes(f.key)).length || 8); const facts = all ? sorted : sorted.slice(0, head);
  const open = p.entryPoints.filter((x) => x.exposed), inner = p.entryPoints.length - open.length; const most = Math.max(1, ...p.codeTree.map((c) => c.classes));
  const left = (k: PackageList) => p.left?.[k] ?? 0; const checked = (id: string) => inv.coverage.checks.find((c) => c.id === id)?.detail;
  return (
    <div className="space-y-5" data-testid="app-tab">
      <Card role="region" aria-label="Identity">
        <CardBody className="space-y-4">
          <div className="flex items-start gap-3"><div className="grid size-11 shrink-0 place-items-center rounded-xl bg-accent-soft text-accent"><PackageSearch className="size-5" aria-hidden /></div><div className="min-w-0"><h2 className="text-lg font-semibold tracking-tight [overflow-wrap:anywhere]">{packageTitle(p)}</h2><p className="text-[13px] text-muted">{p.label}. Read from its own files; the app was not run.</p></div></div>
          {facts.length ? <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">{facts.map((f, i) => <div key={`${f.key}:${i}`} className="min-w-0"><dt className="text-xs text-muted">{f.label}</dt><dd className="space-y-0.5"><p className="text-[13px] font-medium [overflow-wrap:anywhere]">{f.value}</p><From>{f.source}</From></dd></div>)}</dl> : <p className="text-[13px] text-muted">Its name and version could not be read.</p>}
          {sorted.length > head && <Button size="sm" variant="ghost" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Show less" : `Show ${sorted.length - head} more`}</Button>}
        </CardBody>
      </Card>

      <div className="grid items-start gap-5 lg:grid-cols-2">
        <ListCard title="What it can access" icon={<ShieldAlert className="size-4 shrink-0 text-warn" aria-hidden />} noun="permissions" items={p.permissions} left={left("permissions")} search={(x) => `${x.name} ${x.meaning} ${x.reason ?? ""}`}
          note="Sensitive ones first. Listed here means that the app may ask for it, not that it uses it." empty={`${checked("package-permissions") ?? "No permission was found"}.`}>
          {(rows) => <ul className="divide-y divide-line">{rows.map((x, i) => <li key={`${x.name}:${i}`} className="space-y-1 px-4 py-2.5"><div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1"><p className="min-w-0 flex-1 text-[13px] font-medium [overflow-wrap:anywhere]">{x.meaning || x.name}</p>{x.risk === "sensitive" && <Badge tone="warn">sensitive</Badge>}</div>{x.reason && <p className="text-[13px] text-muted [overflow-wrap:anywhere]">The app’s own reason: “{x.reason}”</p>}<p className="font-mono text-xs text-muted [overflow-wrap:anywhere]">{x.name}</p><From>{x.source}</From></li>)}</ul>}
        </ListCard>

        <ListCard title="Who can open it from outside" icon={<DoorOpen className="size-4 shrink-0 text-info" aria-hidden />} noun="entry points" items={open} left={inner ? 0 : left("entryPoints")} search={(x) => `${x.name} ${x.kind} ${x.detail ?? ""}`}
          note="Other apps, links or web pages can reach these without you starting the app." empty="Nothing in the files that were read lets others open it."
          footer={inner > 0 && <p className="border-t border-line px-4 py-2.5 text-xs text-muted">{fmtNum(inner + left("entryPoints"))} more {inner + left("entryPoints") === 1 ? "part is" : "parts are"} only for the app itself.</p>}>
          {(rows) => <ul className="divide-y divide-line">{rows.map((x, i) => <li key={`${x.kind}:${x.name}:${i}`} className="space-y-1 px-4 py-2.5"><div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1"><p className="min-w-0 flex-1 basis-40 font-mono text-xs font-medium [overflow-wrap:anywhere]">{x.name}</p><Badge>{x.kind.replace("-", " ")}</Badge></div>{x.detail && <p className="text-[13px] text-muted [overflow-wrap:anywhere]">{x.detail}</p>}<From>{x.source}</From></li>)}</ul>}
        </ListCard>

        <ListCard title="What it is built with" icon={<Layers className="size-4 shrink-0 text-accent" aria-hidden />} noun="libraries" items={p.sdks} left={left("sdks")} search={(s) => `${s.name} ${SDK_CATEGORY[s.category]}`} empty="No known framework or library was recognised. That does not prove that there is none.">
          {(rows) => <div className="divide-y divide-line">{[...new Set(rows.map((s) => s.category))].map((cat) => <section key={cat} aria-label={SDK_CATEGORY[cat]} className="px-4 py-3"><h4 className="text-xs font-medium text-muted">{SDK_CATEGORY[cat]}</h4><ul className="mt-1.5 space-y-2">{rows.filter((s) => s.category === cat).map((s, i) => <li key={`${s.name}:${i}`} className="space-y-0.5"><div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1"><span className="min-w-0 text-[13px] font-medium [overflow-wrap:anywhere]">{s.name}{s.version && <span className="ml-1.5 font-normal text-muted">{s.version}</span>}</span><Badge tone={CONFIDENCE[s.confidence]} title="How surely the trace that was found means this library">{s.confidence} confidence</Badge></div><From verb="Found by">{s.source}</From></li>)}</ul></section>)}</div>}
        </ListCard>

        <ListCard title="Signed by" icon={<KeyRound className="size-4 shrink-0 text-ok" aria-hidden />} noun="signatures" items={p.signing} left={left("signing")} search={(s) => `${s.scheme} ${s.subject ?? ""} ${s.issuer ?? ""}`} note="Read, not verified: this is what the certificate says, not proof of who made the app." empty="No signature was found in this file.">
          {(rows) => <ul className="divide-y divide-line">{rows.map((s, i) => { const over = !!s.validTo && new Date(s.validTo).getTime() < Date.now(); return <li key={i} className="space-y-1 px-4 py-2.5"><div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1"><p className="min-w-0 flex-1 basis-40 text-[13px] font-medium [overflow-wrap:anywhere]">{s.subject ?? "Names no signer"}</p>{s.validTo && <Badge tone={over ? "warn" : "neutral"}>{over ? "expired" : "valid until"} {day(s.validTo)}</Badge>}</div><p className="text-[13px] text-muted [overflow-wrap:anywhere]">{[s.scheme, s.teamId && `team ${s.teamId}`, s.issuer && (s.issuer === s.subject ? "names itself as the issuer" : `issued by ${s.issuer}`)].filter(Boolean).join(" · ")}</p><From>{s.source}</From></li>; })}</ul>}
        </ListCard>

        {p.codeTree.length > 0 && <ListCard title="Code by package" icon={<PackageSearch className="size-4 shrink-0 text-teal" aria-hidden />} noun="code packages" items={p.codeTree} left={left("codeTree")} search={(c) => c.name} note="Classes in each package, counted by name. The code itself is not decompiled." empty="">
          {(rows) => <ul className="space-y-2.5 px-4 py-3">{rows.map((c, i) => <li key={`${c.name}:${i}`}><div className="flex items-baseline justify-between gap-3 text-[13px]"><span className="min-w-0 font-mono text-xs [overflow-wrap:anywhere]">{c.name || "(no package)"}</span><span className="shrink-0 tabular-nums text-muted">{fmtNum(c.classes)}</span></div><div aria-hidden className="mt-1 h-1.5 overflow-hidden rounded-full bg-overlay"><div className="h-full rounded-full bg-accent" style={{ width: `${Math.max(1, (c.classes / most) * 100)}%` }} /></div></li>)}</ul>}
        </ListCard>}

        {p.limitations.length > 0 && <ListCard title="What could not be read" icon={<FileWarning className="size-4 shrink-0 text-warn" aria-hidden />} noun="limits" items={p.limitations} left={left("limitations")} search={(l) => l} empty="">
          {(rows) => <ul className="list-disc space-y-1.5 px-8 py-3 text-[13px] text-muted">{rows.map((l, i) => <li key={i} className="[overflow-wrap:anywhere]">{l}</li>)}</ul>}
        </ListCard>}
      </div>
    </div>
  );
}
