/**
 * Connect everything: one matrix of every way to reach a model — saved API keys, local model servers, subscription CLIs (desktop),
 * OpenRouter sign-in and API keys already in the user's shell environment (desktop) — with one Sync that runs every probe,
 * enables what works and shows the exact error for what doesn't. Nothing is assumed: a row is "working" only after a real call.
 */
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import { CheckCircle2, CircleAlert, CircleDashed, KeyRound, Loader2, MinusCircle, RefreshCw, Settings2 } from "lucide-react";
import { PRESETS, configFromPreset, discoverLocalServices, presetForEnvKey, summarizeSync, type ProviderConfig, type SyncRow, type SyncState } from "@omniforge/core";
import { useApp } from "@/lib/store";
import { keyName, refreshModels, testProvider } from "@/lib/ai";
import { vault } from "@/lib/vault";
import { smartFetch } from "@/lib/net";
import { signInWithOpenRouter } from "@/lib/openrouter";
import { audit } from "@/lib/audit";
import { cn } from "@/lib/utils";
import { Badge, Button, Card, CardBody, CardHeader, CardTitle, SectionTitle } from "@/components/ui/primitives";
import { Checkbox, Dialog, DialogContent } from "@/components/ui/overlay";

type Row = SyncRow & { action?: React.ReactNode };
type EnvKey = { name: string; provider?: string; present: boolean; masked?: string };
type CliRow = { id: string; name: string; status: string; version?: string; detail?: string; install?: string; canLogin?: boolean; agentOnly?: boolean };

const presetLabel = (id?: string) => PRESETS.find((p) => p.id === id)?.label ?? id ?? "unknown provider";
const STATE: Record<SyncState, { label: string; tone: "ok" | "bad" | "warn" | "neutral" | "info"; icon: React.ReactNode }> = {
  ok: { label: "Working", tone: "ok", icon: <CheckCircle2 className="size-3.5" /> },
  failed: { label: "Failed", tone: "bad", icon: <CircleAlert className="size-3.5" /> },
  "needs-action": { label: "Needs you", tone: "warn", icon: <KeyRound className="size-3.5" /> },
  unavailable: { label: "Not available", tone: "neutral", icon: <MinusCircle className="size-3.5" /> },
  checking: { label: "Checking…", tone: "info", icon: <Loader2 className="size-3.5 animate-spin" /> },
  idle: { label: "Not checked", tone: "neutral", icon: <CircleDashed className="size-3.5" /> },
};

export default function ConnectPage() {
  const { providers, bridge, bridgeState } = useApp();
  const desktop = bridgeState === "connected" && !!bridge;
  const [rows, setRows] = useState<Record<string, Row>>({});
  const [envKeys, setEnvKeys] = useState<EnvKey[] | null>(null); const [envError, setEnvError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set()); const [confirm, setConfirm] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const put = useCallback((r: Row) => setRows((cur) => ({ ...cur, [r.id]: { ...cur[r.id], ...r } })), []);

  /* ---- probes ---- */
  const testSaved = async (c: ProviderConfig): Promise<Row> => {
    const id = `key:${c.id}`; const group = c.local ? "local" as const : "keys" as const;
    put({ id, group, label: c.label, state: "checking" });
    const preset = PRESETS.find((p) => p.id === c.preset);
    let key: string | undefined;
    try { key = await vault.get(keyName(c.id)); } catch (e) { return { id, group, label: c.label, state: "needs-action", detail: (e as Error).message }; }
    if (!key && preset?.needsKey) return { id, group, label: c.label, state: "needs-action", detail: "No API key saved — edit the provider in AI Studio → Providers" };
    const h = await testProvider(c, key).catch((e) => ({ ok: false, error: (e as Error).message, models: undefined, latencyMs: 0 }));
    if (h.ok) {
      if (c.enabled === false) { const all = useApp.getState().providers; useApp.getState().setProviders(all.map((x) => (x.id === c.id ? { ...x, enabled: true } : x))); }
      return { id, group, label: c.label, state: "ok", models: h.models, detail: `${h.models ?? 0} model${h.models === 1 ? "" : "s"} · GET ${c.kind === "ollama" ? "/api/tags" : "/models"} answered${c.enabled === false ? " · enabled" : ""}` };
    }
    return { id, group, label: c.label, state: "failed", detail: h.error ?? "No response" };
  };

  const probeLocal = async (): Promise<Row[]> => {
    put({ id: "local:scan", group: "local", label: "Local model servers", state: "checking" });
    const found = await discoverLocalServices(smartFetch(() => useApp.getState().bridge)).catch((e) => { put({ id: "local:scan", group: "local", label: "Local model servers", state: "failed", detail: (e as Error).message }); return []; });
    setRows((cur) => { const n = { ...cur }; delete n["local:scan"]; return n; });
    const out: Row[] = [];
    for (const s of found) {
      const id = `local:${s.presetId}:${s.baseUrl}`; const label = `${presetLabel(s.presetId)} · ${s.baseUrl.replace(/^https?:\/\//, "")}`;
      const all = useApp.getState().providers;
      const existing = all.find((p) => p.baseUrl.replace(/\/$/, "") === s.baseUrl.replace(/\/$/, ""));
      if (s.status === "reachable") {
        if (!existing) useApp.getState().setProviders([...all, configFromPreset(s.presetId, { baseUrl: s.baseUrl })]);
        else if (existing.enabled === false) useApp.getState().setProviders(all.map((p) => (p === existing ? { ...p, enabled: true } : p)));
        out.push({ id, group: "local", label, state: "ok", models: s.models, detail: `${s.detail}${s.version ? ` · v${s.version}` : ""} · ${existing ? "already connected" : "added as a provider"}` });
      } else if (s.status === "needs-auth") out.push({ id, group: "local", label, state: "needs-action", detail: `${s.detail} — add it in AI Studio → Providers with its key` });
      else out.push({ id, group: "local", label, state: "unavailable", detail: s.detail });
    }
    return out;
  };

  const probeClis = async (): Promise<Row[]> => {
    const b = useApp.getState().bridge;
    if (!b || useApp.getState().bridgeState !== "connected") return [{ id: "cli:none", group: "cli", label: "Subscription CLIs (Claude Code, Codex, Gemini CLI, OpenCode)", state: "unavailable", detail: "Needs the OmniForge desktop app: CLIs run on your computer with their own logins." }];
    put({ id: "cli:scan", group: "cli", label: "Subscription CLIs", state: "checking" });
    try {
      const list = await b.get<CliRow[]>("/bridge/cli");
      void useApp.getState().refreshBridge(true); // the model picker lists ready CLIs as chat models
      return list.map((c): Row => {
        const id = `cli:${c.id}`; const label = `${c.name}${c.version ? ` ${c.version}` : ""}`;
        if (c.status === "ready") return { id, group: "cli", label, state: "ok", detail: c.agentOnly ? "Ready for Agent CLI runs (no chat mode)" : "Chat model in AI Chat and AI Studio — runs read-only with the CLI's own login" };
        if (c.status === "installed-unauthenticated") return { id, group: "cli", label, state: "needs-action", detail: "Installed but not signed in", action: c.canLogin ? <Button size="xs" variant="secondary" onClick={() => void b.post<{ opened: boolean; command: string }>("/bridge/cli/login", { id: c.id }).then((r) => toast(r.opened ? "Finish signing in in the Terminal window, then Sync again." : `Run this in a terminal: ${r.command}`), (e) => toast.error((e as Error).message))}>Sign in</Button> : undefined };
        if (c.status === "not-installed") return { id, group: "cli", label, state: "unavailable", detail: `Not installed — ${c.install ?? "see the vendor's docs"}` };
        return { id, group: "cli", label, state: "failed", detail: `${c.status}${c.detail ? `: ${c.detail}` : ""}` };
      });
    } catch (e) { return [{ id: "cli:scan", group: "cli", label: "Subscription CLIs", state: "failed", detail: (e as Error).message }]; }
    finally { setRows((cur) => { const n = { ...cur }; delete n["cli:scan"]; return n; }); }
  };

  const openRouterRow = async (): Promise<Row> => {
    const or = useApp.getState().providers.find((p) => p.preset === "openrouter");
    const signIn = <Button size="xs" variant="secondary" onClick={() => void signInWithOpenRouter().then((r) => { if (r === "done") { toast.success("Signed in with OpenRouter"); void sync(); } }, (e) => toast.error((e as Error).message))}>Sign in with OpenRouter</Button>;
    if (!or) return { id: "oauth:openrouter", group: "oauth", label: "OpenRouter sign-in (OAuth)", state: "needs-action", detail: "Not signed in — creates a key you own, no copying", action: signIn };
    const r = await testSaved(or);
    return { ...r, id: "oauth:openrouter", group: "oauth", label: "OpenRouter sign-in (OAuth)", action: r.state === "ok" ? undefined : signIn };
  };

  const loadEnvKeys = async () => {
    const b = useApp.getState().bridge;
    if (!b || useApp.getState().bridgeState !== "connected") { setEnvKeys(null); setEnvError("Needs the OmniForge desktop app: it reads key names from your login shell (values only after you confirm an import)."); return; }
    try {
      const r = await b.get<{ keys: EnvKey[] }>("/bridge/sync/env-keys");
      const keys = (r.keys ?? []).filter((k) => typeof k?.name === "string");
      setEnvKeys(keys); setEnvError(null);
      setChosen(new Set(keys.filter((k) => k.present && presetForEnvKey(k.name, k.provider)).map((k) => k.name)));
    } catch (e) {
      setEnvKeys(null);
      const status = (e as { status?: number }).status;
      setEnvError(status === 404 ? "This desktop app version cannot read environment keys yet (update OmniForge)." : `Couldn't read environment keys: ${(e as Error).message}`);
    }
  };

  /** Import the chosen keys into the vault (after the confirmation dialog), create/reuse the provider, and test each one. */
  const importKeys = async () => {
    setConfirm(false);
    const b = useApp.getState().bridge; if (!b) return;
    const names = [...chosen];
    let values: { name: string; value: string }[] = [];
    try { values = (await b.post<{ keys: { name: string; value: string }[] }>("/bridge/sync/env-keys", { names })).keys ?? []; }
    catch (e) { toast.error(`Import failed: ${(e as Error).message}`); return; }
    for (const name of names) {
      const id = `env:${name}`; const k = envKeys?.find((x) => x.name === name); const preset = presetForEnvKey(name, k?.provider);
      const v = values.find((x) => x.name === name)?.value;
      if (!preset) { put({ id, group: "env", label: name, state: "failed", detail: "No matching provider preset" }); continue; }
      if (!v) { put({ id, group: "env", label: name, state: "failed", detail: "The desktop app returned no value for this key (unset in your shell?)" }); continue; }
      const all = useApp.getState().providers;
      const cfg = all.find((p) => p.preset === preset) ?? configFromPreset(preset);
      try { await vault.set(keyName(cfg.id), v); } catch (e) { put({ id, group: "env", label: name, state: "failed", detail: (e as Error).message }); continue; }
      if (!all.some((p) => p.id === cfg.id)) useApp.getState().setProviders([...all, cfg]);
      void audit("credential imported from environment", `${name} → ${cfg.label}`);
      const r = await testSaved(cfg);
      put({ ...r, id, group: "env", label: `${name} → ${cfg.label}`, detail: `Imported. ${r.detail ?? ""}` });
    }
    values = []; // drop the values from memory as soon as they are in the vault
    await refreshModels();
  };

  const sync = async () => {
    setSyncing(true);
    try {
      const saved = useApp.getState().providers;
      const results = await Promise.all([
        Promise.all(saved.filter((p) => p.preset !== "openrouter").map(testSaved)),
        probeLocal(), probeClis(), openRouterRow(), loadEnvKeys().then(() => [] as Row[]),
      ]);
      const all = results.flat() as Row[];
      for (const r of all) put(r);
      await refreshModels();
      const s = summarizeSync(all);
      if (s.failed) toast.warning(`Sync: ${s.text}`); else toast.success(`Sync: ${s.text}`);
    } finally { setSyncing(false); }
  };
  useEffect(() => { void loadEnvKeys(); }, [desktop]); // eslint-disable-line react-hooks/exhaustive-deps

  const list = Object.values(rows);
  const group = (g: SyncRow["group"]) => list.filter((r) => r.group === g);
  const savedNotTested = providers.filter((p) => !rows[`key:${p.id}`] && !(p.preset === "openrouter" && rows["oauth:openrouter"]));
  const Section = ({ title, sub, items, extra, testId }: { title: string; sub: string; items: Row[]; extra?: React.ReactNode; testId: string }) => (
    <Card data-testid={testId}><CardHeader><div><CardTitle>{title}</CardTitle><p className="mt-0.5 text-xs text-muted">{sub}</p></div></CardHeader>
      <CardBody className="space-y-0 p-0">
        <ul className="divide-y divide-line">
          {items.map((r) => { const st = STATE[r.state]; return <li key={r.id} data-testid="connect-row" data-state={r.state} data-id={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5">
            <span className="min-w-0 flex-1 text-[13px] font-medium">{r.label}</span>
            <Badge tone={st.tone}>{st.icon}{st.label}</Badge>
            {r.action}
            {r.detail && <span className={cn("basis-full break-words text-xs", r.state === "failed" ? "text-bad" : "text-muted")}>{r.detail}</span>}
          </li>; })}
          {extra}
          {!items.length && !extra && <li className="px-4 py-3 text-xs text-faint">Press Sync to check.</li>}
        </ul>
      </CardBody></Card>
  );

  return (
    <div className="mx-auto max-w-5xl space-y-5 p-4 sm:p-6">
      <SectionTitle title="Connect everything" sub="Every way to reach your models in one place: API keys, local servers, subscription CLIs, OpenRouter sign-in and keys already in your shell. Sync runs every check for real, enables what works and shows the exact error for what doesn't."
        right={<div className="flex gap-2"><Link to="/studio?tab=providers" className="inline-flex items-center gap-1.5 rounded-lg px-2.5 text-sm text-muted hover:text-fg"><Settings2 className="size-4" />Providers</Link><Button variant="primary" icon={<RefreshCw className={cn("size-4", syncing && "animate-spin")} />} disabled={syncing} onClick={() => void sync()}>{syncing ? "Syncing…" : "Sync"}</Button></div>} />
      <Section testId="connect-keys" title="Saved API keys" sub="Each saved provider is tested with a real model-list call; working ones are enabled." items={[...group("keys"), ...savedNotTested.filter((p) => !p.local && p.preset !== "openrouter").map((p): Row => ({ id: `key:${p.id}`, group: "keys", label: p.label, state: "idle", detail: p.enabled === false ? "Disabled" : undefined }))]} />
      <Section testId="connect-local" title="Local model servers" sub="Ollama, LM Studio, llama.cpp, MLX, vLLM and Unsloth on their usual ports. Reachable servers are added as providers." items={[...group("local"), ...savedNotTested.filter((p) => p.local).map((p): Row => ({ id: `key:${p.id}`, group: "local", label: `${p.label} · ${p.baseUrl.replace(/^https?:\/\//, "")}`, state: "idle" }))]} />
      <Section testId="connect-cli" title="Subscription CLIs" sub="Use your Claude, ChatGPT or Gemini subscription through the vendor's own CLI. The CLI keeps its login; OmniForge runs it read-only for chat." items={group("cli")} />
      <Section testId="connect-oauth" title="OpenRouter sign-in" sub="OAuth with PKCE creates a key you own, saved in your vault." items={group("oauth")} />
      <Section testId="connect-env" title="Keys in your shell environment" sub="Import API keys you already export in your shell (e.g. OPENAI_API_KEY). Only names and masked values are shown; values are read after you confirm and go straight into the vault." items={group("env")} extra={<li className="space-y-2 px-4 py-3">
        {envError && <p className="text-xs text-muted" data-testid="connect-env-status">{envError}</p>}
        {envKeys && !envKeys.length && <p className="text-xs text-muted" data-testid="connect-env-status">No known API key variables were found in your shell environment.</p>}
        {envKeys && envKeys.length > 0 && <>
          <ul className="space-y-1.5" aria-label="Environment keys">{envKeys.map((k) => { const preset = presetForEnvKey(k.name, k.provider); const can = k.present && !!preset; return <li key={k.name} className="flex flex-wrap items-center gap-2 text-[13px]" data-testid="env-key">
            <label className="flex min-w-0 items-center gap-2"><Checkbox aria-label={`Import ${k.name}`} disabled={!can} checked={chosen.has(k.name)} onCheckedChange={(v) => setChosen((cur) => { const n = new Set(cur); if (v) n.add(k.name); else n.delete(k.name); return n; })} /><code className="min-w-0 font-mono text-[12px] [overflow-wrap:anywhere]">{k.name}</code></label>
            {k.masked && <code className="font-mono text-xs text-faint">{k.masked}</code>}
            <span className="text-xs text-muted">{!k.present ? "not set" : preset ? `→ ${presetLabel(preset)}` : "no matching provider"}</span>
          </li>; })}</ul>
          <Button size="sm" variant="secondary" disabled={!chosen.size} onClick={() => setConfirm(true)}>Import selected ({chosen.size})</Button>
        </>}
      </li>} />
      <p className="text-xs text-faint">Also see <Link className="underline" to="/settings">Settings</Link> (vault passphrase, local-only mode) and <Link className="underline" to="/models">Local Models</Link>.</p>
      <Dialog open={confirm} onOpenChange={setConfirm}>
        <DialogContent title="Import these keys into the vault?" description="The desktop app reads the values from your login shell and they are saved encrypted in OmniForge's credential vault (Keychain on macOS). Existing keys for the same provider are replaced.">
          <ul className="space-y-1 text-[13px]">{[...chosen].map((n) => { const k = envKeys?.find((x) => x.name === n); const preset = presetForEnvKey(n, k?.provider); const existing = providers.find((p) => p.preset === preset); return <li key={n}><code className="font-mono">{n}</code> → {presetLabel(preset)}{existing ? " (replaces the saved key)" : " (new provider)"}</li>; })}</ul>
          <div className="mt-4 flex justify-end gap-2"><Button variant="ghost" onClick={() => setConfirm(false)}>Cancel</Button><Button variant="primary" onClick={() => void importKeys()}>Import {chosen.size} key{chosen.size === 1 ? "" : "s"}</Button></div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
