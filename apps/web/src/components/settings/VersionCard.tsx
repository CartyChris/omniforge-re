import { useState } from "react";
import { RefreshCw } from "lucide-react";
import { Badge, Button, Card, CardBody, CardHeader, CardTitle } from "@/components/ui/primitives";
import { HOSTED_APP, oneFileVersion } from "@/lib/assets";
import { isTauri } from "@/lib/bridge";
import { APP_VERSION, RELEASES_URL, checkForUpdate, type UpdateStatus } from "@/lib/version";

/** Settings → General: which version this is, where it runs, and a manual update check (all three versions share one number). */
export function VersionCard() {
  const desktop = isTauri(); const single = oneFileVersion(); const [s, setS] = useState<UpdateStatus | null>(null); const [busy, setBusy] = useState(false);
  const check = async () => { setBusy(true); try { setS(await checkForUpdate({ force: true })); } finally { setBusy(false); } };
  const msg = !s ? null : s.error ? `Could not check: ${s.error}` : s.newer ? `Version ${s.latest!.version} is available.` : `You have the latest release (${s.latest?.version ?? APP_VERSION}).`;
  return (
    <Card data-testid="version-card"><CardHeader><CardTitle>About this build</CardTitle><Badge tone={s?.newer ? "warn" : "ok"} dot>v{APP_VERSION}</Badge></CardHeader>
      <CardBody className="space-y-2 text-[13px]">
        <p>OmniForge RE <b data-testid="app-version">{APP_VERSION}</b> — {desktop ? "macOS app" : single ? "one-file edition" : "web app"}. The web app, the macOS app and the Claude artifact are built from the same source and carry the same version number.</p>
        {single && <div className="space-y-1 text-muted" data-testid="one-file-banner">
          <p className="font-medium text-fg">One-file edition, built from version {single}</p>
          <p>This file does not update itself; download a newer one when there is a new version. Python, Linux and other large engines come from {new URL(HOSTED_APP).host} the first time you use them and are checked before they run. Website and repository analysis uses the service there. Your keys go only to the providers you add.</p>
        </div>}
        {!desktop && !single && <p className="text-xs text-muted">The web app is always the latest deploy; this check tells you whether the macOS download matches it.</p>}
        <div className="flex flex-wrap items-center gap-2">
          <Button size="xs" icon={<RefreshCw className="size-3.5" />} loading={busy} onClick={() => void check()}>Check for updates</Button>
          <a className="text-xs text-accent underline" href={s?.latest?.url ?? RELEASES_URL} target="_blank" rel="noopener noreferrer">Releases</a>
        </div>
        {msg && <p role="status" data-testid="update-status" className={s?.error ? "text-xs text-warn" : "text-xs"}>{msg}</p>}
      </CardBody>
    </Card>
  );
}
