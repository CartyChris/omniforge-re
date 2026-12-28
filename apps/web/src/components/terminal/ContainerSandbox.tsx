/**
 * Disposable Linux container ("a real Linux with everything") through the user's own Docker / OrbStack / Colima / Podman / Apple container:
 * choose a preset, network on/off, CPU/memory limits; the approved folder is mounted read-write at /work; then a real PTY shell inside it.
 * When no runtime is usable it says exactly why and how to get one. Desktop app only.
 */
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Box, Play, RefreshCw, Square, SquareTerminal } from "lucide-react";
import { parseContainerLimits } from "@omniforge/core";
import { useApp } from "@/lib/store";
import { readSSE } from "@/lib/bridge";
import { canUseHostTerminal, type ContainerStatus, type StartedContainer } from "@/lib/hostterm";
import { Badge, Button, EmptyState, Input, Spinner } from "@/components/ui/primitives";
import { HostTerminal } from "./HostTerminal";
import { cn } from "@/lib/utils";

export function ContainerSandbox({ root, className }: { root?: string; className?: string }) {
  const bridge = useApp((s) => s.bridge);
  const [st, setSt] = useState<ContainerStatus | null>(null); const [loadErr, setLoadErr] = useState<string | null>(null);
  const [preset, setPreset] = useState("ubuntu-build"); const [network, setNetwork] = useState(true); const [mount, setMount] = useState(!!root);
  const [cpus, setCpus] = useState("2"); const [mem, setMem] = useState("2048");
  const [log, setLog] = useState<string[]>([]); const [busy, setBusy] = useState(false); const [running, setRunning] = useState<StartedContainer | null>(null);

  const load = useCallback(async () => { if (!bridge) return; setLoadErr(null); try { setSt(await bridge.get<ContainerStatus>("/bridge/containers")); } catch (e) { setLoadErr((e as Error).message); } }, [bridge]);
  useEffect(() => { if (canUseHostTerminal(bridge)) void load(); }, [bridge, load]);

  if (!canUseHostTerminal(bridge)) return <EmptyState className={className} icon={<Box className="size-5" />} title="Containers need the desktop app" body="Disposable Linux containers run through Docker, OrbStack, Colima, Podman or Apple's container CLI on your computer, from the OmniForge desktop app." />;
  if (loadErr) return <EmptyState className={className} icon={<Box className="size-5" />} title="Could not check container runtimes" body={loadErr} action={<Button onClick={load}>Retry</Button>} />;
  if (!st) return <div className="grid h-full place-items-center"><Spinner /></div>;

  const limits = parseContainerLimits(cpus, mem);
  const start = async () => {
    if (!bridge || !st.active || busy || limits.problem) return; setBusy(true); setLog([]);
    try {
      const res = await bridge.raw("POST", "/bridge/containers/start", { engine: st.active.id, preset, network, cpus: limits.cpus, memoryMb: limits.memoryMb, root: mount ? root : undefined });
      let started: StartedContainer | null = null; let error: string | null = null;
      await readSSE(res, (ev, d) => { if (ev === "log") setLog((l) => [...l, d.text].slice(-200)); else if (ev === "started") started = d; else if (ev === "error") error = d.message; });
      if (error) throw new Error(error);
      if (!started) throw new Error("The engine did not report a started container.");
      setRunning(started);
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  };
  const stop = async (c: { id: string; engine: string }) => {
    if (!bridge || busy) return; setBusy(true);
    try { await bridge.post(`/bridge/containers/${c.id}/stop`, { engine: c.engine }); }
    catch (e) { toast.error(`The container was not stopped: ${(e as Error).message}`); }
    finally { setBusy(false); setRunning(null); void load(); } // one that is still running stays listed
  };

  if (!st.active) {
    return (
      <div className={cn("h-full space-y-3 overflow-y-auto p-4 text-[13px]", className)} data-testid="container-sandbox">
        <div className="flex items-center gap-2"><Box className="size-4 text-muted" /><span className="font-medium">No container runtime is running</span><Button size="icon-sm" variant="ghost" className="ml-auto" aria-label="Check again" onClick={load}><RefreshCw className="size-3.5" /></Button></div>
        <ul className="space-y-1">{st.runtimes.map((r) => <li key={r.id} className="flex flex-wrap items-center gap-2"><Badge tone={r.installed ? "warn" : "neutral"}>{r.installed ? "installed, not running" : "not installed"}</Badge><span>{r.label}</span>{r.detail && <span className="min-w-0 text-muted [overflow-wrap:anywhere]">— {r.detail}</span>}</li>)}</ul>
        <p className="text-muted">Install one of these, start it, then check again:</p>
        <ul className="space-y-1.5">{st.install.map((i) => <li key={i.label}><a className="underline" href={i.url} target="_blank" rel="noopener noreferrer">{i.label}</a>: <code className="rounded bg-elevated px-1 font-mono text-xs">{i.how}</code></li>)}</ul>
      </div>
    );
  }
  if (running) return (
    <div className={cn("flex h-full min-h-0 flex-col", className)} data-testid="container-sandbox">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-2 py-1.5 text-xs"><Badge tone="ok" dot>{st.active.label}</Badge><span className="min-w-0 truncate font-mono">{running.image}</span><span className="text-faint">{running.network === undefined ? running.name : running.network ? "network on" : "network off"}{running.mount ? " · folder at /work" : ""}</span><Button size="xs" variant="secondary" className="ml-auto" loading={busy} icon={<Square className="size-3.5" />} onClick={() => void stop(running)}>Stop &amp; remove</Button></div>
      <HostTerminal className="min-h-0 flex-1" container={{ id: running.id, engine: running.engine }} autoStart label="Container shell" />
    </div>
  );
  return (
    <div className={cn("h-full space-y-3 overflow-y-auto p-3 text-[13px]", className)} data-testid="container-sandbox">
      <div className="flex items-center gap-2"><Badge tone="ok" dot>{st.active.label}{st.active.version ? ` ${st.active.version}` : ""}</Badge><span className="text-muted">Disposable: removed when stopped.</span></div>
      {st.containers.length > 0 && <section aria-label="Running containers" className="space-y-1.5 rounded-md border border-line p-2">
        <p className="text-xs text-muted">Still running from before:</p>
        <ul className="space-y-1">{st.containers.map((c) => <li key={c.id} className="flex flex-wrap items-center gap-2 text-xs">
          <span className="min-w-0 truncate font-mono">{c.image}</span><span className="text-faint">{c.status}</span>
          <span className="ml-auto flex gap-1">
            <Button size="xs" variant="secondary" disabled={busy} icon={<SquareTerminal className="size-3.5" />} aria-label={`Open a shell in ${c.name}`} onClick={() => setRunning({ id: c.id, name: c.name, image: c.image, engine: st.active!.id })}>Open shell</Button>
            <Button size="xs" variant="ghost" disabled={busy} icon={<Square className="size-3.5" />} aria-label={`Stop and remove ${c.name}`} onClick={() => void stop({ id: c.id, engine: st.active!.id })}>Stop &amp; remove</Button>
          </span></li>)}</ul>
      </section>}
      <label className="block space-y-1"><span className="text-xs text-muted">Image</span>
        <select aria-label="Container image" className="h-8 w-full rounded-md border border-line bg-bg px-2 text-[13px]" value={preset} onChange={(e) => setPreset(e.target.value)}>{st.presets.map((p) => <option key={p.id} value={p.id}>{p.label} — {p.description}</option>)}</select>
      </label>
      <div className="flex flex-wrap gap-3">
        <label className="flex items-center gap-2"><input type="checkbox" checked={network} disabled={!st.active.networkOff} onChange={(e) => setNetwork(e.target.checked)} aria-label="Network access" />Network access</label>
        <label className={cn("flex items-center gap-2", !root && "opacity-50")} title={root ? undefined : "Choose a writable folder in the workspace first"}><input type="checkbox" checked={mount && !!root} disabled={!root} onChange={(e) => setMount(e.target.checked)} aria-label="Mount the workspace folder at /work" />Mount the workspace folder at /work (read-write)</label>
      </div>
      <div className="flex flex-wrap gap-3"><label className="space-y-1"><span className="text-xs text-muted">CPUs</span><Input className="h-8 w-24" inputMode="decimal" aria-label="CPUs" aria-invalid={!!limits.problem} aria-describedby="container-limits" value={cpus} onChange={(e) => setCpus(e.target.value)} /></label><label className="space-y-1"><span className="text-xs text-muted">Memory (MB)</span><Input className="h-8 w-28" inputMode="numeric" aria-label="Memory (MB)" aria-invalid={!!limits.problem} aria-describedby="container-limits" value={mem} onChange={(e) => setMem(e.target.value)} /></label></div>
      <p id="container-limits" role="status" className={cn("text-xs text-bad", !limits.problem && "sr-only")}>{limits.problem ?? ""}</p>
      <Button variant="primary" size="sm" loading={busy} disabled={!!limits.problem} icon={<Play className="size-3.5" />} onClick={start}>Start container</Button>
      {st.presets.find((p) => p.id === preset)?.dockerfile && <p className="text-xs text-muted">Built once on first use (needs the network for that build).</p>}
      {log.length > 0 && <pre className="max-h-48 overflow-auto rounded-md bg-bg p-2 font-mono text-[11px] text-muted">{log.join("\n")}</pre>}
    </div>
  );
}
