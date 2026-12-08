import { useEffect, useMemo, useRef, useState } from "react";
import { Laptop, Sparkles } from "lucide-react";
import { browserBudget, installedModelAdvice, largestNativeClass, nativeBudget, nativeSizeAdvice, parseDesktopHardware, type DesktopHardware, type FitRow, type MemoryBudget } from "@omniforge/core";
import { useApp } from "@/lib/store";
import { BridgeError } from "@/lib/bridge";
import { gpuSupport, type GpuDetails } from "@/lib/webgpu";
import { fmtBytes } from "@/lib/utils";
import { Badge, Button, Card, CardBody, CardHeader, CardTitle, Progress, Skeleton } from "@/components/ui/primitives";
import { Fact } from "./common";

const TONE = { fits: "ok", tight: "warn", "too-large": "bad", unsupported: "bad", unknown: "neutral" } as const;
type HwState = { state: "none" } | { state: "loading" } | { state: "ok"; hw: DesktopHardware } | { state: "error"; message: string };

/** Desktop machine facts from the engine (GET /bridge/system/hardware) plus "what can this machine run?". */
export function MachinePanel() {
  const bridge = useApp((s) => s.bridge); const bridgeState = useApp((s) => s.bridgeState);
  const [hw, setHw] = useState<HwState>({ state: "none" });
  const [gpu, setGpu] = useState<GpuDetails | null>(null);
  useEffect(() => { void gpuSupport().then(setGpu); }, []);
  const seq = useRef(0); const [busy, setBusy] = useState(false);
  // Only the latest request may set the state (an older, slower reply must not overwrite a newer one), and a reload keeps the
  // current report on screen with its Refresh button instead of flashing back to a skeleton.
  const load = async () => {
    const n = ++seq.current;
    if (!bridge) { setBusy(false); return setHw({ state: "none" }); }
    setBusy(true); setHw((h) => (h.state === "ok" ? h : { state: "loading" }));
    let next: HwState;
    try {
      const p = parseDesktopHardware(await bridge.get("/bridge/system/hardware"));
      next = p.ok ? { state: "ok", hw: p.value } : { state: "error", message: `The desktop engine sent an unreadable hardware report (${p.error}).` };
    } catch (e) {
      next = { state: "error", message: e instanceof BridgeError && e.status === 404 ? "This version of the desktop engine does not report hardware yet — update the OmniForge desktop app." : `Could not read hardware from the desktop app: ${(e as Error).message}` };
    }
    if (n !== seq.current) return;
    setHw(next); setBusy(false);
  };
  // load when the engine connects (or changes) — not on every transient "checking" while it reconnects
  const live = bridge && bridgeState !== "checking" ? bridge : null;
  useEffect(() => { void load(); }, [live]); // eslint-disable-line react-hooks/exhaustive-deps
  const desktop = hw.state === "ok" ? hw.hw : null;
  const native = useMemo(() => nativeBudget(desktop), [desktop]);
  const browser = useMemo(() => browserBudget(desktop, { webgpu: !!gpu?.webgpu, deviceMemoryGB: (navigator as any).deviceMemory }), [desktop, gpu]);

  return (
    <div className="space-y-4">
      <Card data-testid="desktop-machine">
        <CardHeader><CardTitle className="flex items-center gap-2"><Laptop className="size-4" />This computer (desktop app)</CardTitle>{(hw.state === "ok" || hw.state === "error") && <Button size="xs" variant="ghost" loading={busy} onClick={() => void load()}>Refresh</Button>}</CardHeader>
        <CardBody>
          {hw.state === "none" && <p className="text-[13px] text-muted" data-testid="desktop-none">Not connected to the OmniForge desktop app, so only what the browser reveals is shown. The desktop app reports the real CPU, RAM, GPUs and VRAM, disks and Ollama models.</p>}
          {hw.state === "loading" && <Skeleton className="h-24" />}
          {hw.state === "error" && <p role="alert" className="text-[13px] text-warn" data-testid="desktop-error">{hw.message}</p>}
          {desktop && <MachineFacts hw={desktop} />}
        </CardBody>
      </Card>
      <FitCard native={native} browser={browser} desktop={desktop} gpu={gpu} />
    </div>
  );
}

function MachineFacts({ hw }: { hw: DesktopHardware }) {
  const bat = hw.battery as { percent?: number; charging?: boolean } | null | undefined;
  return (
    <div className="grid gap-x-8 gap-y-3 md:grid-cols-2" data-testid="desktop-facts">
      <div>
        <Fact k="OS" v={`${hw.os} · ${hw.arch}`} />
        <Fact k="CPU" v={hw.cpu.model || "—"} />
        <Fact k="Cores / threads" v={`${hw.cpu.cores} / ${hw.cpu.threads}`} />
        <Fact k="Memory" v={fmtBytes(hw.memoryBytes)} />
        {hw.appleSilicon && <Fact k="Apple Silicon" v="yes (unified memory)" />}
        {bat && typeof bat.percent === "number" && <Fact k="Battery" v={`${Math.round(bat.percent)}%${bat.charging ? " · charging" : ""}`} />}
      </div>
      <div>
        <div className="text-xs text-muted">GPUs</div>
        {hw.gpus.length ? hw.gpus.map((g, i) => <Fact key={i} k={`${g.vendor || "GPU"}`} v={`${g.name}${g.vramBytes ? ` · ${fmtBytes(g.vramBytes)} VRAM` : ""}${g.metal ? ` · ${typeof g.metal === "string" ? g.metal : "Metal"}` : ""}`} />) : <p className="text-[13px] text-muted">none reported</p>}
        <div className="mt-2 text-xs text-muted">Disks</div>
        {hw.disks.map((d) => <div key={d.mount} className="py-0.5 text-[13px]"><div className="flex justify-between"><span className="text-muted">{d.mount}</span><span className="tabular-nums">{fmtBytes(d.freeBytes)} free of {fmtBytes(d.totalBytes)}</span></div><Progress value={d.totalBytes ? 1 - d.freeBytes / d.totalBytes : 0} tone={d.totalBytes && d.freeBytes / d.totalBytes < 0.1 ? "bad" : "accent"} /></div>)}
        {hw.ollama && <Fact className="mt-2" k="Ollama" v={hw.ollama.running ? `running · ${hw.ollama.models.length} model(s)` : "not running"} />}
      </div>
    </div>
  );
}

function Rows({ rows, testId }: { rows: FitRow[]; testId: string }) {
  return <ul className="divide-y divide-line rounded-lg border border-line" data-testid={testId}>{rows.map((r) => <li key={r.label} className="flex flex-wrap items-center gap-2 px-3 py-1.5 text-[13px]"><span className="min-w-0 flex-1 truncate font-medium">{r.label}</span><span className="text-xs text-muted">{r.reason}</span><Badge tone={TONE[r.verdict]}>{r.verdict === "too-large" ? "too large" : r.verdict}</Badge></li>)}</ul>;
}

function FitCard({ native, browser, desktop, gpu }: { native: MemoryBudget; browser: MemoryBudget; desktop: DesktopHardware | null; gpu: GpuDetails | null }) {
  const best = largestNativeClass(native);
  return (
    <Card data-testid="fit-card">
      <CardHeader><CardTitle className="flex items-center gap-2"><Sparkles className="size-4" />What can this machine run?</CardTitle></CardHeader>
      <CardBody className="space-y-4">
        <section className="space-y-2">
          <h4 className="text-[13px] font-semibold">Native runtimes (Ollama, llama.cpp, MLX)</h4>
          <p className="text-xs text-muted">{native.note}{native.bytes ? ` Budget ≈ ${fmtBytes(native.bytes)}.` : ""}</p>
          {native.bytes ? <><p className="text-[13px]" data-testid="fit-best">{best ? <>Largest comfortable size: <span className="font-semibold">{best}B parameters</span> at 4-bit.</> : "Even 1B-parameter models are tight here."}</p><Rows rows={nativeSizeAdvice(native)} testId="fit-native" /></> : null}
          {desktop?.ollama?.models.length ? <><h5 className="pt-1 text-xs font-medium text-muted">Your Ollama models</h5><Rows rows={installedModelAdvice(desktop.ollama.models, native)} testId="fit-ollama" /></> : null}
        </section>
        <section className="space-y-1">
          <h4 className="text-[13px] font-semibold">In-browser (WebGPU) models</h4>
          <p className="text-xs text-muted" data-testid="fit-browser">{gpu && !gpu.webgpu ? `Not possible in this browser: ${gpu.reason}.` : `${browser.note}${browser.bytes ? ` Budget ≈ ${fmtBytes(browser.bytes)}${browser.lowerBound ? " (at least)" : ""}.` : ""}`}</p>
          <p className="text-xs text-faint">Each in-browser model's fit against this budget is listed with its download on the Local Models page.</p>
        </section>
      </CardBody>
    </Card>
  );
}
