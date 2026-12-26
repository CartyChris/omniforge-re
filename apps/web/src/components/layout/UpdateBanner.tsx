import { useEffect, useState } from "react";
import { Download, X } from "lucide-react";
import { Button } from "@/components/ui/primitives";
import { isTauri } from "@/lib/bridge";
import { checkForUpdate, type UpdateStatus } from "@/lib/version";

const DISMISS_KEY = "omniforge.updateDismissed";

/**
 * macOS app only: the app does not update itself, so it checks GitHub's latest release (cached for 12 hours) and offers the
 * download when a newer version exists. Dismissing hides it until the next release. The web app is always the latest deploy.
 */
export function UpdateBanner({ desktop = isTauri() }: { desktop?: boolean }) {
  const [s, setS] = useState<UpdateStatus | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(() => { try { return localStorage.getItem(DISMISS_KEY); } catch { return null; } });
  // asked again every hour for an app that stays open for days; the answer is cached, so GitHub is contacted at most twice a day
  useEffect(() => { if (!desktop) return; let live = true; const ask = () => void checkForUpdate().then((r) => { if (live) setS(r); }); const t = setTimeout(ask, 4000); const every = setInterval(ask, 3_600_000); return () => { live = false; clearTimeout(t); clearInterval(every); }; }, [desktop]);
  if (!desktop || !s?.newer || !s.latest || dismissed === s.latest.version) return null;
  const v = s.latest.version;
  return (
    <div role="status" data-testid="update-banner" className="flex flex-wrap items-center gap-2 border-b border-accent/30 bg-accent/10 px-3 py-2 text-[13px] sm:px-4">
      <Download className="size-4 shrink-0 text-accent" aria-hidden="true" />
      <span className="min-w-0 flex-1">OmniForge RE {v} is available — you have {s.current}. The new version has the same pages and fixes as the web app.</span>
      <Button size="xs" variant="primary" icon={<Download className="size-3.5" />} onClick={() => window.open(s.latest!.url, "_blank", "noopener,noreferrer")}>Download {v}</Button>
      <Button size="icon-sm" variant="ghost" aria-label="Dismiss update notice" onClick={() => { try { localStorage.setItem(DISMISS_KEY, v); } catch { /* ignore */ } setDismissed(v); }}><X className="size-3.5" /></Button>
    </div>
  );
}
