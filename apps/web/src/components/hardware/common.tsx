import type { ReactNode } from "react";
import { CircleSlash } from "lucide-react";
import { Card, CardBody } from "@/components/ui/primitives";
import { cn } from "@/lib/utils";

/** The honest "this browser can't" card every device panel shows when its API is missing. */
export function Unsupported({ api, detail, testId }: { api: string; detail?: ReactNode; testId?: string }) {
  return (
    <Card data-testid={testId} className="border-dashed">
      <CardBody className="flex gap-3">
        <CircleSlash className="mt-0.5 size-4 shrink-0 text-faint" />
        <div className="space-y-1 text-[13px]"><p className="font-medium">{api}: not supported in this browser</p>{detail && <p className="text-muted">{detail}</p>}</div>
      </CardBody>
    </Card>
  );
}

/** A label/value row for fact cards. */
export function Fact({ k, v, className }: { k: ReactNode; v: ReactNode; className?: string }) {
  return <div className={cn("flex items-baseline justify-between gap-3 py-0.5 text-[13px]", className)}><span className="shrink-0 text-muted">{k}</span><span className="min-w-0 truncate text-right font-medium tabular-nums">{v}</span></div>;
}

/** A live 0‥1 level bar (microphone, gamepad axes). */
export function Meter({ value, label, signed }: { value: number; label: string; signed?: boolean }) {
  const pct = signed ? ((value + 1) / 2) * 100 : value * 100;
  return (
    <div role="meter" aria-label={label} aria-valuemin={signed ? -1 : 0} aria-valuemax={1} aria-valuenow={Math.round(value * 100) / 100} className="relative h-2 w-full overflow-hidden rounded-full bg-overlay">
      {signed ? <div className="absolute top-0 h-full w-1 rounded-full bg-accent" style={{ left: `calc(${Math.max(0, Math.min(100, pct))}% - 2px)` }} /> : <div className="h-full rounded-full bg-accent transition-[width] duration-75" style={{ width: `${Math.max(0, Math.min(100, pct))}%` }} />}
    </div>
  );
}
