import { useEffect, useState } from "react";
import { Link } from "react-router";
import { Bot, CheckCircle2, CircleAlert, Download, History, Microscope, Rocket, ShieldCheck, Sparkles } from "lucide-react";
import { relTime, type ActivityItem, type ActivityKind } from "@omniforge/core";
import { useActivity } from "@/lib/workflow";
import { Card, CardHeader, CardTitle } from "@/components/ui/primitives";
import { cn } from "@/lib/utils";

const ICON: Record<ActivityKind, typeof Bot> = { analysis: Microscope, job: CheckCircle2, export: Download, deploy: Rocket, security: ShieldCheck, ai: Sparkles, other: History };

function Row({ e, i, now }: { e: ActivityItem; i: number; now: number }) {
  const Icon = e.ok === false ? CircleAlert : ICON[e.kind];
  const body = (
    <>
      <span className={cn("mt-0.5 grid size-6 shrink-0 place-items-center rounded-full border border-line bg-bg", e.ok === false ? "text-bad" : e.ok ? "text-ok" : "text-accent")} aria-hidden><Icon className="size-3.5" /></span>
      <span className="min-w-0 flex-1"><span className="block truncate font-medium">{e.title}</span>{e.detail && <span className="block truncate text-xs text-muted">{e.detail}</span>}</span>
      <time className="shrink-0 text-xs text-muted" dateTime={new Date(e.t).toISOString()} title={new Date(e.t).toLocaleString()}>{relTime(e.t, now)}</time>
    </>
  );
  // entrance: fade + rise, staggered; the global prefers-reduced-motion rule makes it instant
  return (
    <li className="relative" style={{ animation: "fade-in .35s ease-out both", animationDelay: `${Math.min(i, 10) * 40}ms` }}>
      {e.to ? <Link to={e.to} className="flex items-start gap-2.5 rounded-lg px-2 py-1.5 text-[13px] transition hover:bg-elevated">{body}</Link> : <div className="flex items-start gap-2.5 px-2 py-1.5 text-[13px]">{body}</div>}
    </li>
  );
}

/** "Recent activity": the last 15 audit-trail events plus finished analyses, newest first. */
export function ActivityTimeline() {
  const items = useActivity(15);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(id); }, []);
  return (
    <Card data-testid="activity-timeline">
      <CardHeader><CardTitle>Recent activity</CardTitle></CardHeader>
      {items.length === 0 ? <p className="p-4 text-[13px] text-muted">Nothing yet. Analyses, exports, deploys and approvals show up here.</p>
        : <ol className="space-y-0.5 p-2">{items.map((e, i) => <Row key={e.id} e={e} i={i} now={now} />)}</ol>}
    </Card>
  );
}
