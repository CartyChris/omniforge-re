import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { AppWindow, FileCode2, FileText, Network, Smartphone, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { analyzeFiles } from "@/lib/analyze";
import { pickSample, SAMPLES, type Sample } from "@/lib/samples";
import { useApp } from "@/lib/store";
import { Button } from "@/components/ui/primitives";

const ICON: Record<string, LucideIcon> = { apk: Smartphone, har: Network, pdf: FileText, js: FileCode2, zip: AppWindow };

/** One press analyses a small made-up file the usual way and opens the result. They are ours, so nobody has to confirm being allowed to. */
export function Samples() {
  const nav = useNavigate(); const [busy, setBusy] = useState<string>(); const [waiting, setWaiting] = useState<{ job: string; tab: string }>();
  const job = useApp((s) => (waiting ? s.jobs[waiting.job] : undefined));
  // leaving the page, or cancelling, is a no to being taken to the result
  useEffect(() => {
    if (!waiting || job?.status === "running") return;
    setWaiting(undefined); setBusy(undefined); if (job?.status === "done" && job.investigationId) nav(`/investigations/${job.investigationId}?tab=${waiting.tab}`);
  }, [waiting, job, nav]);
  const start = async (s: Sample) => {
    setBusy(s.file);
    try { const id = await analyzeFiles(await pickSample(s)); setWaiting({ job: id, tab: s.tab }); nav(`/analyze?job=${id}`, { replace: true }); } catch (e) { setBusy(undefined); toast.error((e as Error).message); }
  };
  return (
    <div role="group" aria-label="Samples to try" className="flex flex-wrap items-center gap-2 px-1">
      <span className="text-[13px] text-muted">Or try a sample:</span>
      {SAMPLES.map((s) => { const Icon = ICON[s.file.split(".").pop()!] ?? FileText; return <Button key={s.file} size="sm" variant="outline" title={s.about} loading={busy === s.file} disabled={!!busy} icon={<Icon className="size-4" aria-hidden />} onClick={() => void start(s)}>{s.label}</Button>; })}
    </div>
  );
}
