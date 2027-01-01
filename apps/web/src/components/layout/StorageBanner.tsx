import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import { Download, HardDrive, X } from "lucide-react";
import { Button } from "@/components/ui/primitives";
import { bytes, startQuotaMonitor, useQuota, worse } from "@/lib/quota";
import { cn } from "@/lib/utils";

const exportEverything = async () => (await import("@/lib/backup")).exportEverything();

/**
 * Warns before storage runs out: a toast when this site's storage passes 80%, and a banner (with Export everything) at
 * 90% and 95%, or as soon as the browser refuses to save something.
 */
export function StorageBanner() {
  const q = useQuota(); const nav = useNavigate();
  const [busy, setBusy] = useState(false);
  const told = useRef<string | null>(null);
  useEffect(() => { startQuotaMonitor(); }, []);
  // one toast per level reached in this session
  useEffect(() => {
    const l = q.level.level; if (l === "ok" || told.current === l || !worse(l, told.current as never)) return;
    told.current = l;
    const pct = Math.round(q.level.ratio * 100);
    (l === "high" ? toast.warning : toast.error)(`Browser storage is ${pct}% full (${bytes(q.usage)} of ${bytes(q.quota)}). Export everything soon, then free space in Settings → Data.`, { id: "storage-level", duration: 12_000, action: { label: "Export", onClick: () => void exportEverything() } });
  }, [q.level.level]); // eslint-disable-line react-hooks/exhaustive-deps
  const problem = q.problem && (!q.problemDismissedAt || q.problem.at > q.problemDismissedAt) ? q.problem : null;
  const levelBanner = (q.level.level === "critical" || q.level.level === "full") && worse(q.level.level, q.dismissed);
  if (!problem && !levelBanner) return null;
  const red = !!problem || q.level.level === "full";
  const text = problem ? problem.message : `Browser storage is ${Math.round(q.level.ratio * 100)}% full (${bytes(q.usage)} of ${bytes(q.quota)}). New work may stop saving soon: export everything, then delete old history or projects.`;
  const doExport = async () => { setBusy(true); try { const b = await exportEverything(); toast.success(`Exported ${b.projects} project(s) and ${b.runs} recorded run(s)`); } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); } };
  return (
    <div role="alert" data-testid="storage-banner" className={cn("flex flex-wrap items-center gap-2 border-b px-3 py-2 text-[13px] sm:px-4", red ? "border-bad/30 bg-bad/10 text-bad" : "border-warn/30 bg-warn/10 text-warn")}>
      <HardDrive className="size-4 shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-1">{text}</span>
      <Button size="xs" variant="primary" icon={<Download className="size-3.5" />} disabled={busy} onClick={() => void doExport()}>Export everything</Button>
      <Button size="xs" variant="ghost" onClick={() => nav("/settings?tab=data")}>Free space</Button>
      <Button size="icon-sm" variant="ghost" aria-label="Dismiss storage warning" onClick={() => useQuota.setState(problem ? { problemDismissedAt: Date.now() } : { dismissed: q.level.level })}><X className="size-3.5" /></Button>
    </div>
  );
}
