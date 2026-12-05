import { useEffect, useState } from "react";
import { Link } from "react-router";
import { Check, ChevronRight, PartyPopper, X } from "lucide-react";
import { quickStartProgress } from "@omniforge/core";
import { setQuickStartHidden, useQuickStart, useQuickStartHidden } from "@/lib/workflow";
import { Card, CardHeader, CardTitle } from "@/components/ui/primitives";
import { cn } from "@/lib/utils";

/** Animated progress ring: the arc grows from 0 on mount and on every change (instant under prefers-reduced-motion, via the global rule). */
function Ring({ ratio, size = 56 }: { ratio: number; size?: number }) {
  const [shown, setShown] = useState(0);
  useEffect(() => { const id = requestAnimationFrame(() => setShown(ratio)); return () => cancelAnimationFrame(id); }, [ratio]);
  const r = (size - 8) / 2; const c = 2 * Math.PI * r;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden className="-rotate-90 shrink-0">
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={6} className="stroke-overlay" />
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={6} strokeLinecap="round" className={cn("transition-[stroke-dashoffset] duration-700 ease-out", ratio >= 1 ? "stroke-ok" : "stroke-accent")} strokeDasharray={c} strokeDashoffset={c * (1 - shown)} />
    </svg>
  );
}

/** Dashboard quick-start checklist. Every step is derived from real project state; dismissing it is remembered (bring it back from the command palette). */
export function QuickStart() {
  const hidden = useQuickStartHidden();
  const steps = useQuickStart();
  if (hidden) return null;
  const p = quickStartProgress(steps);
  return (
    <Card data-testid="quick-start" aria-labelledby="qs-title">
      <CardHeader>
        <CardTitle id="qs-title">Quick start</CardTitle>
        <button type="button" onClick={() => setQuickStartHidden(true)} className="rounded-md p-1 text-muted transition hover:bg-overlay hover:text-fg" aria-label="Dismiss quick start" title="Hide (bring it back from the command palette: “Show quick start”)"><X className="size-4" /></button>
      </CardHeader>
      <div className="flex flex-col gap-4 p-4 sm:flex-row sm:items-start">
        <div className="flex items-center gap-3 sm:w-48 sm:flex-col sm:items-start">
          <div className="relative grid place-items-center">
            <Ring ratio={p.ratio} />
            <span className="absolute text-xs font-semibold tabular-nums">{Math.round(p.ratio * 100)}%</span>
          </div>
          <div className="text-[13px]">
            <div className="font-medium" data-testid="quick-start-progress">{p.done} of {p.total} done</div>
            <div className="text-muted">{p.complete ? <span className="inline-flex items-center gap-1"><PartyPopper className="size-3.5" />All set — nice work.</span> : <>Next: {p.next?.title}</>}</div>
          </div>
        </div>
        <ol className="grid flex-1 gap-1.5 sm:grid-cols-2">
          {steps.map((s, i) => (
            <li key={s.id}>
              <Link to={s.to} data-testid={`qs-${s.id}`} data-done={s.done ? "true" : "false"} className={cn("group flex items-center gap-2.5 rounded-lg border px-2.5 py-2 text-[13px] transition hover:border-line-strong hover:bg-elevated", s.done ? "border-line" : p.next?.id === s.id ? "border-accent/50" : "border-line")}>
                <span className={cn("grid size-5 shrink-0 place-items-center rounded-full border text-[11px] font-semibold transition-colors", s.done ? "border-ok bg-ok text-bg" : "border-line-strong text-muted")} aria-hidden>{s.done ? <Check className="size-3" strokeWidth={3} /> : i + 1}</span>
                <span className="min-w-0 flex-1"><span className={cn("block truncate font-medium", s.done && "text-muted line-through")}>{s.title}</span><span className="block truncate text-xs text-muted">{s.hint}</span></span>
                <span className="sr-only">{s.done ? "(done)" : "(to do)"}</span>
                <ChevronRight className="size-4 shrink-0 text-muted transition group-hover:translate-x-0.5 group-hover:text-fg" aria-hidden />
              </Link>
            </li>
          ))}
        </ol>
      </div>
    </Card>
  );
}
