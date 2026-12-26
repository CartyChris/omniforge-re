import { useEffect, useState } from "react";
import { CheckCircle2, Gauge, Gpu, XCircle } from "lucide-react";
import { gpuSupport, type GpuDetails } from "@/lib/webgpu";
import { runCpuMatmul, runGpuMatmul, type GpuBenchResult } from "@/lib/gpubench";
import { fmtBytes } from "@/lib/utils";
import { Badge, Button, Card, CardBody, CardHeader, CardTitle, Segmented, Skeleton } from "@/components/ui/primitives";
import { Fact } from "./common";

const SIZES = ["256", "512", "1024"] as const;
const BYTE_LIMITS = new Set(["maxBufferSize", "maxStorageBufferBindingSize", "maxComputeWorkgroupStorageSize"]);

export function GpuPanel() {
  const [gpu, setGpu] = useState<GpuDetails | null>(null);
  const [n, setN] = useState<(typeof SIZES)[number]>("512");
  const [phase, setPhase] = useState<"idle" | "cpu" | "gpu" | "done" | "error">("idle");
  const [cpu, setCpu] = useState<{ ms: number; gflops: number } | null>(null);
  const [res, setRes] = useState<GpuBenchResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { void gpuSupport().then(setGpu); }, []);

  const run = async () => {
    const size = Number(n);
    setErr(null); setRes(null); setCpu(null);
    try {
      setPhase("cpu");
      const c = await runCpuMatmul(size); setCpu({ ms: c.ms, gflops: c.gflops });
      if (gpu?.webgpu) { setPhase("gpu"); setRes(await runGpuMatmul(size, size >= 1024 ? 5 : 20, c.result)); }
      setPhase("done");
    } catch (e) { setErr((e as Error).message); setPhase("error"); }
  };
  const busy = phase === "cpu" || phase === "gpu";
  const speedup = res?.check.ok && cpu ? res.gflops / cpu.gflops : null; // a wrong result has no speed worth quoting

  return (
    <div className="space-y-4">
      <Card data-testid="gpu-card">
        <CardHeader><CardTitle className="flex items-center gap-2"><Gpu className="size-4" />WebGPU adapter</CardTitle>{gpu && (gpu.webgpu ? <Badge tone="ok">available</Badge> : <Badge tone="bad">unavailable</Badge>)}</CardHeader>
        <CardBody>
          {!gpu ? <Skeleton className="h-16" /> : !gpu.webgpu ? <p className="text-[13px]" data-testid="gpu-unsupported"><span className="font-medium">WebGPU: not available in this browser.</span> <span className="text-muted">Reason: {gpu.reason}.</span></p> : (
            <div className="grid gap-x-8 gap-y-3 md:grid-cols-2">
              <div><Fact k="Vendor" v={gpu.info?.vendor || "—"} /><Fact k="Architecture" v={gpu.info?.architecture || "—"} /><Fact k="Device" v={gpu.info?.device || gpu.info?.description || "— (hidden by the browser)"} /><Fact k="Software fallback" v={gpu.fallback ? "yes (slow)" : "no"} /><Fact k="shader-f16" v={gpu.f16 ? "yes" : "no"} /></div>
              <div>{Object.entries(gpu.limits ?? {}).map(([k, v]) => <Fact key={k} k={k} v={BYTE_LIMITS.has(k) ? fmtBytes(v) : v.toLocaleString()} />)}</div>
              <div className="md:col-span-2"><div className="mb-1 text-xs text-muted">Features ({gpu.features?.length ?? 0})</div><div className="flex flex-wrap gap-1">{gpu.features?.map((f) => <Badge key={f}>{f}</Badge>)}</div></div>
            </div>
          )}
        </CardBody>
      </Card>
      <Card data-testid="bench-card">
        <CardHeader className="flex-wrap"><CardTitle className="flex items-center gap-2"><Gauge className="size-4" />Compute benchmark — matrix multiply</CardTitle>
          <div className="flex items-center gap-2"><Segmented size="sm" value={n} onChange={setN} options={SIZES.map((s) => ({ value: s, label: `${s}²` }))} /><Button variant="primary" size="sm" loading={busy} onClick={run}>Run benchmark</Button></div></CardHeader>
        <CardBody className="space-y-3">
          <p className="text-[13px] text-muted">Multiplies two {n}×{n} float32 matrices: once on the CPU (JavaScript, one core, in a worker) and {gpu?.webgpu ? "repeatedly on the GPU with a tiled WGSL compute shader" : "— because WebGPU is unavailable — not on the GPU"}. The GPU output is read back and checked element by element against the CPU result. Times are wall-clock, including submission.</p>
          {phase === "cpu" && <p className="text-xs text-muted">Running on the CPU…</p>}{phase === "gpu" && <p className="text-xs text-muted">Running on the GPU…</p>}
          {err && <p role="alert" className="text-[13px] text-bad">Benchmark failed: {err}</p>}
          {(cpu || res) && <div className="grid gap-3 sm:grid-cols-3" data-testid="bench-results">
            <div className="rounded-lg border border-line p-3"><div className="text-xs text-muted">CPU (JS, 1 thread)</div><div className="text-xl font-semibold tabular-nums" data-testid="bench-cpu">{cpu ? `${cpu.gflops.toFixed(2)} GFLOP/s` : "—"}</div><div className="text-xs text-faint">{cpu ? `${cpu.ms.toFixed(0)} ms` : ""}</div></div>
            <div className="rounded-lg border border-line p-3"><div className="text-xs text-muted">GPU (WebGPU)</div><div className="text-xl font-semibold tabular-nums" data-testid="bench-gpu">{res ? (res.check.ok ? `${res.gflops.toFixed(2)} GFLOP/s` : "wrong result") : phase === "error" && gpu?.webgpu ? "failed" : gpu?.webgpu ? "—" : "not available"}</div><div className="text-xs text-faint">{res ? `${res.reps} runs in ${res.ms.toFixed(0)} ms · ${res.adapter}${gpu?.fallback ? " · software fallback, runs on the CPU" : ""}` : ""}</div></div>
            <div className="rounded-lg border border-line p-3"><div className="text-xs text-muted">Correctness</div>{res ? <div data-testid="bench-check" className={`flex items-center gap-1.5 text-[13px] font-medium ${res.check.ok ? "text-ok" : "text-bad"}`}>{res.check.ok ? <CheckCircle2 className="size-4" /> : <XCircle className="size-4" />}{res.check.ok ? "GPU result matches CPU" : `${res.check.mismatches} wrong elements`}</div> : <div className="text-[13px] text-muted">{gpu?.webgpu ? "—" : "nothing to verify"}</div>}
              <div className="text-xs text-faint">{res ? `max error ${res.check.maxAbsErr.toExponential(2)}${speedup ? ` · ${speedup.toFixed(1)}× CPU` : ""}` : ""}</div></div>
          </div>}
        </CardBody>
      </Card>
    </div>
  );
}
