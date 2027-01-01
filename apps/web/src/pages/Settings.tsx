import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { toast } from "sonner";
import { Download, Eye, FileClock, HardDrive, History, KeyRound, Lock, LockOpen, RotateCcw, ShieldCheck, Trash2, Upload } from "lucide-react";
import { DEFAULT_SETTINGS, useApp, type Settings as S } from "@/lib/store";
import { ThemePicker } from "@/components/settings/ThemePicker";
import { GlassPicker } from "@/components/settings/GlassPicker";
import { db, ls, unsavedKeys } from "@/lib/storage";
import { exportEverything, restoreBackup } from "@/lib/backup";
import { bytes, checkQuota, requestPersistence, useQuota } from "@/lib/quota";
import { journal } from "@/lib/trace";
import { vault } from "@/lib/vault";
import { appLog } from "@/lib/log";
import { clearAudit, readAudit, subscribeAudit, type AuditEntry } from "@/lib/audit";
import { download } from "@/lib/utils";
import { Badge, Button, Card, CardBody, CardHeader, CardTitle, Field, Input, Progress, SectionTitle, Segmented, CopyButton } from "@/components/ui/primitives";
import { Dialog, DialogContent, Tabs, TabsContent, TabsList, TabsTrigger, ToggleRow } from "@/components/ui/overlay";
import { CrawlSettings } from "@/components/domain/CrawlSettings";
import { VersionCard } from "@/components/settings/VersionCard";
import { HOSTED_APP, oneFileVersion } from "@/lib/assets";
import { isTauri } from "@/lib/bridge";
import { APP_VERSION } from "@/lib/version";
import { DEFAULT_CRAWL } from "@omniforge/core";

/** Next to the page on the web; the Mac app and the one-file edition do not carry the downloads themselves. */
const DOWNLOADS = isTauri() || oneFileVersion() ? `${HOSTED_APP}/` : "";
const TABS = ["general", "privacy", "crawl", "data", "diag"];

export default function Settings() {
  const [params, setParams] = useSearchParams();
  const wanted = params.get("tab") ?? "general"; const tab = TABS.includes(wanted) ? wanted : "general";
  return (
    <div className="mx-auto max-w-4xl space-y-5 p-4 sm:p-6">
      <SectionTitle title="Settings" sub="Appearance, privacy, security, data and diagnostics. Nothing here is sent anywhere." right={<a href="#/connect" className="text-sm text-accent underline" data-testid="settings-connect-link">Connect everything (models & keys) →</a>} />
      {/* the address decides the tab, so "Free space" in the storage warning works while Settings is already open */}
      <Tabs value={tab} onValueChange={(t) => setParams({ tab: t }, { replace: true })}>
        <TabsList><TabsTrigger value="general">General</TabsTrigger><TabsTrigger value="privacy">Privacy & security</TabsTrigger><TabsTrigger value="crawl">Crawling</TabsTrigger><TabsTrigger value="data">Data</TabsTrigger><TabsTrigger value="diag">Diagnostics</TabsTrigger></TabsList>
        <div className="space-y-5 pt-5">
          <TabsContent value="general"><General /></TabsContent>
          <TabsContent value="privacy"><Privacy /></TabsContent>
          <TabsContent value="crawl"><Card><CardHeader><CardTitle>Default crawl settings</CardTitle><Button size="xs" variant="ghost" onClick={() => useApp.getState().patchSettings({ crawl: DEFAULT_SETTINGS.crawl })}>Reset</Button></CardHeader><CardBody><CrawlSettings hostedCaps /></CardBody></Card></TabsContent>
          <TabsContent value="data"><Data /></TabsContent>
          <TabsContent value="diag"><Diagnostics /></TabsContent>
        </div>
      </Tabs>
    </div>
  );
}

function General() {
  const { settings, patchSettings } = useApp();
  return (
    <div className="space-y-5">
      <Card><CardHeader><CardTitle>Appearance</CardTitle></CardHeader><CardBody className="divide-y divide-line">
        <div className="pb-4"><ThemePicker /></div>
        <div className="py-4"><GlassPicker /></div>
        <ToggleRow title="Expanded sidebar" desc="Show section names next to the icons (desktop)." checked={settings.sidebarExpanded ?? matchMedia("(min-width: 1500px)").matches} onChange={(v) => patchSettings({ sidebarExpanded: v })} />
        <ToggleRow title="Open results automatically" desc="Jump to the investigation when an analysis finishes." checked={settings.autoOpenResults} onChange={(v) => patchSettings({ autoOpenResults: v })} />
        <ToggleRow title="Celebrations" desc="A short confetti burst when an analysis finishes. Always off when your system asks for reduced motion." checked={settings.celebrations} onChange={(v) => patchSettings({ celebrations: v })} />
      </CardBody></Card>
      <Card><CardHeader><CardTitle>AI routing</CardTitle></CardHeader><CardBody className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4"><div><p className="text-sm font-medium">Optimise for</p><p className="text-xs text-muted">How OmniForge picks a model when you haven't assigned one to a task.</p></div><Segmented value={settings.optimise} onChange={(optimise) => patchSettings({ optimise })} options={[{ value: "quality", label: "Quality" }, { value: "cost", label: "Cost" }, { value: "latency", label: "Speed" }]} /></div>
        <div className="flex flex-wrap items-center justify-between gap-4"><div className="min-w-0 flex-1 basis-72"><p className="text-sm font-medium">Backup models</p><p className="text-xs text-muted">When a model is overloaded, out of quota or stops half way, a local or free one finishes the answer and you are told which. Work on a local model never moves to a cloud one, unless you set that provider as its fallback.</p></div><Segmented value={settings.backups ?? "any"} onChange={(backups) => patchSettings({ backups })} options={[{ value: "any", label: "Any connected" }, { value: "provider", label: "Same provider" }, { value: "off", label: "Off" }]} /></div>
        {settings.backups !== "off" && <ToggleRow title="Paid backups" desc="Also let a cloud model that costs money, or whose price is not known, take over from a paid one. Off: you are asked when one could help. The spending cap still counts." checked={settings.paidBackups === true} onChange={(v) => patchSettings({ paidBackups: v })} />}
        <Field label="Spending cap per session (USD)" hint="Calls to paid models stop once this much was spent since the page was opened; local and free models go on. Counts models whose price is known. Blank = no cap."><Input type="number" min={0} step={0.5} className="max-w-40" value={settings.maxCostUsd ?? ""} onChange={(e) => patchSettings({ maxCostUsd: e.target.value === "" ? undefined : Math.max(0, Number(e.target.value)) })} placeholder="No cap" /></Field>
        <p className="text-xs text-faint">Per-task model assignments live in AI Studio → Routing.</p>
      </CardBody></Card>
      <VersionCard />
      <Card><CardHeader><CardTitle>About · versions in one file</CardTitle></CardHeader><CardBody className="space-y-2">
        <p className="text-[13px] text-muted">OmniForge RE as one HTML file, with every section. Open it from disk or put it on any web server, including on a phone, and add your own Anthropic, OpenAI, OpenRouter, Gemini or local (Ollama, LM Studio) key inside it. Keys stay in that browser on that device; the file never contains one.</p>
        <a href={`${DOWNLOADS}omniforge-full.html`} download="omniforge-full.html" className="flex w-fit items-center gap-1.5 text-sm text-accent underline" data-testid="onefile-download"><Download className="size-4 shrink-0" />Download the whole app in one file</a>
        <p className="text-[13px] text-muted">The portable version below is the smaller workbench: it opens faster and has fewer sections.</p>
        <a href={`${DOWNLOADS}portable.html`} download="omniforge-portable.html" className="inline-flex items-center gap-1.5 text-sm text-accent underline" data-testid="portable-download"><Download className="size-4" />Download portable single-file version</a>
      </CardBody></Card>
    </div>
  );
}

function Privacy() {
  const { settings, patchSettings } = useApp();
  const [mode, setMode] = useState<"device" | "passphrase" | "keychain">("device"); const [locked, setLocked] = useState(false); const [names, setNames] = useState<string[]>([]);
  const [pass, setPass] = useState(""); const [open, setOpen] = useState<"set" | "unlock" | "wipe" | null>(null);
  const refresh = async () => { setMode(await vault.mode()); setLocked(await vault.locked()); setNames(await vault.names()); };
  useEffect(() => { void refresh(); }, []);
  const act = async (fn: () => Promise<void>, ok: string) => { try { await fn(); toast.success(ok); setOpen(null); setPass(""); await refresh(); } catch (e) { toast.error((e as Error).message); } };
  return (
    <div className="space-y-5">
      <Card><CardHeader><CardTitle className="flex items-center gap-2"><ShieldCheck className="size-4" />Privacy mode</CardTitle></CardHeader><CardBody className="divide-y divide-line">
        <ToggleRow title="Local-only mode" desc="Never send analysed content to a cloud AI provider. Only local models (Ollama, LM Studio, llama.cpp, MLX, Unsloth) are used; cloud providers are disabled everywhere, including agents and Q&A." checked={settings.localOnly} onChange={(v) => patchSettings({ localOnly: v })} />
        <div className="space-y-2 pt-3 text-[13px] text-muted"><p className="font-medium text-fg">What leaves your browser</p><ul className="list-disc space-y-1 pl-5"><li>Website analysis: the target URL goes to the OmniForge analysis service (or your desktop app) so pages can be fetched from a server, not your browser.</li><li>Files, ZIPs and folders you add are analysed in your browser and never uploaded.</li><li>AI calls go only to the providers you configured, with fenced, secret-redacted excerpts.</li><li>Your credentials are encrypted on this device and sent only to their own service.</li></ul></div>
      </CardBody></Card>
      <Card><CardHeader><CardTitle className="flex items-center gap-2"><KeyRound className="size-4" />Credential vault</CardTitle><Badge tone={locked ? "warn" : "ok"} dot>{locked ? "Locked" : mode === "keychain" ? "macOS Keychain" : mode === "passphrase" ? "Passphrase-protected" : "Device-encrypted"}</Badge></CardHeader><CardBody className="space-y-4">
        <p className="text-[13px] text-muted">{mode === "keychain" ? "API keys and tokens are stored in the macOS Keychain, never in project exports, settings or the app's own files. macOS protects them with your login." : <>API keys and tokens are AES-GCM encrypted in this browser's storage, never in project exports or settings. {mode === "device" ? "Add a passphrase so they can't be used by anyone with access to this browser profile." : "The passphrase is never stored; you unlock the vault once per session."}</>}</p>
        <div className="flex flex-wrap gap-2">
          {mode === "device" && <Button variant="secondary" icon={<Lock className="size-4" />} onClick={() => setOpen("set")}>Set passphrase</Button>}
          {mode === "passphrase" && locked && <Button variant="primary" icon={<LockOpen className="size-4" />} onClick={() => setOpen("unlock")}>Unlock</Button>}
          {mode === "passphrase" && !locked && <><Button variant="secondary" icon={<Lock className="size-4" />} onClick={() => { vault.lock(); void refresh(); }}>Lock now</Button><Button variant="ghost" onClick={() => act(() => vault.disablePassphrase(), "Passphrase removed (device encryption)")}>Remove passphrase</Button></>}
          <Button variant="danger" icon={<Trash2 className="size-4" />} onClick={() => setOpen("wipe")}>Erase all credentials</Button>
        </div>
        <div><p className="mb-1.5 text-xs font-medium uppercase tracking-wider text-faint">Stored credentials (names only)</p>{names.length ? <div className="flex flex-wrap gap-1.5">{names.map((n) => <Badge key={n}>{n}</Badge>)}</div> : <p className="text-[13px] text-muted">{locked ? "Unlock to see names." : "None stored."}</p>}</div>
      </CardBody></Card>
      <Dialog open={open === "set" || open === "unlock"} onOpenChange={(o) => !o && setOpen(null)}><DialogContent title={open === "set" ? "Set a passphrase" : "Unlock the vault"} description={open === "set" ? "Min. 8 characters. There is no recovery if you forget it — you would re-enter your keys." : undefined}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void (open === "set" ? act(() => vault.enablePassphrase(pass), "Passphrase set") : act(() => vault.unlock(pass), "Unlocked")); }}><Input type="password" autoFocus value={pass} onChange={(e) => setPass(e.target.value)} autoComplete={open === "set" ? "new-password" : "current-password"} aria-label="Passphrase" /><div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => setOpen(null)}>Cancel</Button><Button type="submit" variant="primary" disabled={pass.length < (open === "set" ? 8 : 1)}>{open === "set" ? "Set passphrase" : "Unlock"}</Button></div></form></DialogContent></Dialog>
      <Dialog open={open === "wipe"} onOpenChange={(o) => !o && setOpen(null)}><DialogContent title="Erase all credentials?" description="Provider keys and GitHub/Vercel tokens are deleted from this browser. Your projects are untouched."><div className="flex justify-end gap-2"><Button variant="ghost" onClick={() => setOpen(null)}>Keep</Button><Button variant="danger" onClick={() => act(() => vault.wipe(), "Credentials erased")}>Erase</Button></div></DialogContent></Dialog>
    </div>
  );
}

function Data() {
  const { projects, importProjectFile } = useApp(); const fileRef = useRef<HTMLInputElement>(null); const restoreRef = useRef<HTMLInputElement>(null);
  const [wipe, setWipe] = useState(false); const [busy, setBusy] = useState(false);
  const q = useQuota(); const nav = useNavigate();
  const [hist, setHist] = useState<{ runs: number; events: number; bytes: number; blobs: number } | null>(null);
  const refresh = () => { void checkQuota(); void journal.stats().then(setHist).catch(() => setHist(null)); };
  useEffect(refresh, []);
  const backupAll = async () => { setBusy(true); try { const b = await exportEverything(); toast.success(`Exported ${b.projects} project(s) and ${b.runs} recorded run(s)`); } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); } };
  const restore = async (f?: File) => {
    if (!f) return;
    try { const r = await restoreBackup(new Uint8Array(await f.arrayBuffer())); toast.success(`Restored ${r.projects} project(s)${r.skipped ? ` (${r.skipped} already up to date)` : ""} and ${r.runs} recorded run(s)`); refresh(); }
    catch (e) { toast.error((e as Error).message); }
  };
  const prune = async (days: number) => { const r = await journal.prune({ olderThanDays: days }); toast.success(`Deleted ${r.runs} recorded run(s) and ${r.blobs} unused file version(s)`); refresh(); };
  const unsaved = unsavedKeys();
  return (
    <div className="space-y-5">
      <Card><CardHeader><CardTitle className="flex items-center gap-2"><HardDrive className="size-4" />Storage</CardTitle><Badge tone={q.level.level === "ok" ? "ok" : q.level.level === "high" ? "warn" : "bad"} dot>{q.level.level === "ok" ? "Plenty of room" : q.level.level === "high" ? "Getting full" : q.level.level === "critical" ? "Nearly full" : "Full"}</Badge></CardHeader><CardBody className="space-y-3" data-testid="storage-card">
        <div className="space-y-1.5"><Progress value={q.level.ratio} /><p className="text-[13px] text-muted">{q.quota ? `${bytes(q.usage)} of ${bytes(q.quota)} used (${Math.round(q.level.ratio * 100)}%).` : "This browser doesn't report how much room is left."} You are warned at 80%, 90% and 95%.</p></div>
        <p className="text-[13px] text-muted">{q.persisted ? "The browser has agreed to keep this data (it won't be cleared to make room for other sites)." : "The browser may clear this data when the device runs low on space."}{!q.persisted && <> <button type="button" className="text-accent underline" onClick={() => void requestPersistence().then((ok) => (ok ? toast.success("The browser will keep OmniForge's data") : toast.info("The browser didn't agree right now; it usually does once you use the app more, or install it")))}>Ask it to keep the data</button></>}</p>
        {hist && <p className="text-[13px] text-muted" data-testid="history-stats">History: {hist.runs.toLocaleString()} recorded run(s), {hist.events.toLocaleString()} step(s), {hist.blobs.toLocaleString()} stored file version(s).</p>}
        <div className="flex flex-wrap gap-2"><Button variant="ghost" size="sm" icon={<History className="size-4" />} onClick={() => nav("/history")}>Open History</Button><Button variant="ghost" size="sm" onClick={() => void prune(30)}>Delete history older than 30 days</Button><Button variant="ghost" size="sm" onClick={() => void prune(7)}>…older than 7 days</Button></div>
        {unsaved.length > 0 && <p className="text-xs text-bad">{unsaved.length} change(s) could not be saved to this browser and live only in this tab. Export everything now.</p>}
      </CardBody></Card>
      <Card><CardHeader><CardTitle>Backup & restore</CardTitle></CardHeader><CardBody className="space-y-3">
        <p className="text-[13px] text-muted">Everything is stored in this browser. Export all {projects.length} project{projects.length === 1 ? "" : "s"} and the run history (every AI run, tool call and file version) to one ZIP (credentials excluded), and restore it here or in the macOS app.</p>
        <div className="flex flex-wrap gap-2"><Button variant="primary" icon={<Download className="size-4" />} disabled={busy} onClick={() => void backupAll()}>Export everything</Button><input ref={restoreRef} type="file" accept=".zip" hidden onChange={(e) => { void restore(e.target.files?.[0]); e.target.value = ""; }} /><Button variant="secondary" icon={<Upload className="size-4" />} onClick={() => restoreRef.current?.click()}>Restore backup</Button><input ref={fileRef} type="file" accept=".zip,.json" hidden onChange={async (e) => { const f = e.target.files?.[0]; if (f) { try { await importProjectFile(new Uint8Array(await f.arrayBuffer())); toast.success("Project imported"); } catch (er) { toast.error((er as Error).message); } } e.target.value = ""; }} /><Button variant="ghost" onClick={() => fileRef.current?.click()}>Import one project…</Button></div>
        {!db.persistent() && <p className="text-xs text-warn">Browser storage is unavailable (private window?). Your work lives in memory only — back up before closing the tab.</p>}
      </CardBody></Card>
      <Card className="border-bad/30"><CardHeader><CardTitle className="text-bad">Danger zone</CardTitle></CardHeader><CardBody className="flex flex-wrap items-center justify-between gap-3"><p className="text-[13px] text-muted">Delete every project, setting, credential and recorded run stored by OmniForge in this browser.</p><Button variant="danger" icon={<Trash2 className="size-4" />} onClick={() => setWipe(true)}>Erase all local data</Button></CardBody></Card>
      <Dialog open={wipe} onOpenChange={setWipe}><DialogContent title="Erase all local data?" description="This cannot be undone. Make a backup first if you need anything."><div className="flex justify-end gap-2"><Button variant="ghost" onClick={() => setWipe(false)}>Cancel</Button><Button variant="danger" onClick={async () => { for (const k of await db.keys()) await db.del(k); for (const n of ["omniforge-trace-runs", "omniforge-trace-events", "omniforge-blobs"]) { try { indexedDB.deleteDatabase(n); } catch { /* blocked */ } } try { Object.keys(localStorage).filter((k) => k.startsWith("omniforge")).forEach((k) => localStorage.removeItem(k)); } catch { /* blocked */ } location.reload(); }}>Erase everything</Button></div></DialogContent></Dialog>
    </div>
  );
}

function AuditCard() {
  const [rows, setRows] = useState<AuditEntry[]>([]);
  useEffect(() => { let on = true; const load = () => void readAudit().then((r) => on && setRows([...r])); load(); const off = subscribeAudit(load); return () => { on = false; off(); }; }, []);
  return (
    <Card><CardHeader><CardTitle className="flex items-center gap-2"><History className="size-4" />Audit trail</CardTitle><div className="flex gap-1.5"><Button size="xs" variant="ghost" icon={<Download className="size-3.5" />} disabled={!rows.length} onClick={() => download("omniforge-audit.json", JSON.stringify(rows, null, 2), "application/json")}>Export</Button><Button size="xs" variant="ghost" disabled={!rows.length} onClick={() => void clearAudit().then(() => toast.success("Audit trail cleared"))}>Clear</Button></div></CardHeader>
      <div className="max-h-60 overflow-auto p-3 font-mono text-xs leading-relaxed" role="log" aria-label="Audit trail" data-testid="audit-trail">
        {rows.length === 0 ? <span className="text-faint">Nothing recorded yet. Approvals, credential changes, privacy-mode changes, imports, exports, deletions and analyses are listed here (names only — never secret values).</span> : rows.slice().reverse().map((r, i) => <div key={i} className={r.action === "denied" ? "text-warn" : "text-muted"}><span className="text-faint">{new Date(r.t).toLocaleString([], { hour12: false })}</span> <span className="text-fg">{r.action}</span>{r.detail ? ` — ${r.detail}` : ""}</div>)}
      </div>
    </Card>
  );
}

function Diagnostics() {
  const lines = useSyncExternalStore(appLog.subscribe, appLog.all);
  const { settings, patchSettings, bridgeState, bridgeInfo, project, models, modelErrors } = useApp();
  const [prev, setPrev] = useState<S[]>(() => ls.get<S[]>("omniforge.settings.history", []));
  const diag = JSON.stringify({ app: "OmniForge RE web", version: APP_VERSION, time: new Date().toISOString(), ua: navigator.userAgent, storagePersistent: db.persistent(), bridge: bridgeState, bridgeVersion: bridgeInfo?.version, platform: bridgeInfo?.system, project: project ? { files: Object.keys(project.workspace.files).length, investigations: project.investigations.length } : null, models: models.length, modelErrors: modelErrors.map((e) => `${e.provider}: ${e.error}`), settings: { ...settings } }, null, 2);
  const restore = (s: S) => { patchSettings(s); setPrev(ls.get<S[]>("omniforge.settings.history", [])); toast.success("Previous settings restored"); };
  return (
    <div className="space-y-5">
      <Card><CardHeader><CardTitle>Restore previous configuration</CardTitle><Button size="xs" variant="ghost" icon={<RotateCcw className="size-3.5" />} onClick={() => { patchSettings(DEFAULT_SETTINGS); toast.success("Settings reset to defaults"); }}>Reset to defaults</Button></CardHeader><CardBody>
        {prev.length === 0 ? <p className="text-[13px] text-muted">No earlier configurations yet. Each change to your settings is remembered here (without any credentials).</p> : <ul className="divide-y divide-line rounded-lg border border-line">{prev.slice(0, 5).map((s, i) => <li key={i} className="flex flex-wrap items-center gap-3 px-3 py-2 text-[13px]"><div className="min-w-0 flex-1"><span className="font-medium">{s.theme}</span> theme · {s.localOnly ? "local-only" : "cloud allowed"} · optimise {s.optimise} · crawl {s.crawl.maxPages ?? "?"} pages</div><Button size="xs" variant="secondary" onClick={() => restore(s)}>Restore</Button></li>)}</ul>}
      </CardBody></Card>
      <AuditCard />
      <Card><CardHeader><CardTitle className="flex items-center gap-2"><FileClock className="size-4" />Logs</CardTitle><div className="flex gap-1.5"><CopyButton text={lines.map((l) => `${new Date(l.t).toISOString()} ${l.level.toUpperCase()} [${l.src}] ${l.msg}`).join("\n")} label="Copy" /><Button size="xs" variant="ghost" onClick={() => appLog.clear()}>Clear</Button></div></CardHeader>
        <div className="max-h-72 overflow-auto p-3 font-mono text-xs leading-relaxed" role="log">{lines.length === 0 ? <span className="text-faint">No events recorded this session.</span> : lines.slice().reverse().map((l, i) => <div key={i} className={l.level === "error" ? "text-bad" : l.level === "warn" ? "text-warn" : "text-muted"}><span className="text-faint">{new Date(l.t).toLocaleTimeString([], { hour12: false })}</span> [{l.src}] {l.msg}</div>)}</div></Card>
      <Card><CardHeader><CardTitle className="flex items-center gap-2"><Eye className="size-4" />System report</CardTitle><CopyButton text={diag} label="Copy" /></CardHeader><CardBody><pre className="max-h-64 overflow-auto rounded-lg border border-line bg-bg p-3 font-mono text-xs">{diag}</pre><p className="mt-2 text-xs text-faint">Contains no keys, tokens or analysed content. Safe to paste into a bug report.</p></CardBody></Card>
      <p className="text-center text-xs text-faint">OmniForge RE v{APP_VERSION} · <a className="underline" href="https://github.com/CartyChris/omniforge-re" target="_blank" rel="noopener noreferrer">source & releases</a></p>
    </div>
  );
}
