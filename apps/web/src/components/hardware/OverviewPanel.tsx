import { useEffect, useState, type ReactNode } from "react";
import { BatteryMedium, Brain, Cpu, Film, HardDrive, MemoryStick, Monitor, Wifi } from "lucide-react";
import { collectOverview, type DeviceOverview, type Probe } from "@/lib/hardware";
import { fmtBytes } from "@/lib/utils";
import { Badge, Card, CardBody, Skeleton } from "@/components/ui/primitives";
import { Fact } from "./common";

function ProbeCard<T>({ title, icon, p, children, testId }: { title: string; icon: ReactNode; p: Probe<T> | undefined; children: (v: T) => ReactNode; testId: string }) {
  return (
    <Card data-testid={testId} data-supported={p ? String(p.supported) : undefined}>
      <CardBody className="space-y-2">
        <div className="flex items-center gap-2 text-[11px] font-medium uppercase tracking-wider text-faint">{icon}{title}</div>
        {!p ? <Skeleton className="h-10" /> : p.supported ? children(p.value) : <p className="text-[13px] text-muted"><span className="font-medium text-fg">Not supported in this browser.</span> {p.reason !== "not supported in this browser" && <span className="block text-xs">{p.reason}</span>}</p>}
      </CardBody>
    </Card>
  );
}

const dur = (s: number) => (!Number.isFinite(s) ? "—" : s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min` : `${Math.round(s / 60)} min`);

export function OverviewPanel() {
  const [o, setO] = useState<DeviceOverview | null>(null);
  useEffect(() => { void collectOverview().then(setO); }, []);
  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" data-testid="hw-overview">
      <ProbeCard testId="hw-cpu" title="Processor" icon={<Cpu className="size-3" />} p={o?.cores}>{(v) => <><div className="text-2xl font-semibold tabular-nums">{v} <span className="text-sm font-normal text-muted">logical cores</span></div><p className="text-xs text-muted">navigator.hardwareConcurrency (browsers may round or cap it)</p></>}</ProbeCard>
      <ProbeCard testId="hw-memory" title="Memory" icon={<MemoryStick className="size-3" />} p={o?.memory}>{(v) => <><div className="text-2xl font-semibold tabular-nums">{v >= 8 ? "≥ " : ""}{v} GB</div><p className="text-xs text-muted">navigator.deviceMemory is rounded and capped at 8 GB for privacy</p></>}</ProbeCard>
      <ProbeCard testId="hw-platform" title="Platform" icon={<Monitor className="size-3" />} p={o?.platform}>{(v) => <><Fact k="OS" v={`${v.platform}${v.platformVersion ? ` ${v.platformVersion}` : ""}`} />{v.architecture && <Fact k="Architecture" v={`${v.architecture}${v.bitness ? ` · ${v.bitness}-bit` : ""}`} />}{v.model && <Fact k="Model" v={v.model} />}{v.brands && <Fact k="Browser" v={v.brands} />}{v.mobile !== undefined && <Fact k="Mobile" v={v.mobile ? "yes" : "no"} />}</>}</ProbeCard>
      <ProbeCard testId="hw-storage" title="Storage for this site" icon={<HardDrive className="size-3" />} p={o?.storage}>{(v) => <><Fact k="Used" v={fmtBytes(v.usage)} /><Fact k="Quota" v={fmtBytes(v.quota)} />{v.persisted !== undefined && <Fact k="Persistent" v={v.persisted ? "yes" : "no (may be evicted)"} />}</>}</ProbeCard>
      <ProbeCard testId="hw-network" title="Network" icon={<Wifi className="size-3" />} p={o?.network}>{(v) => <><Fact k="Online" v={v.online ? "yes" : "no"} />{v.effectiveType ? <><Fact k="Effective type" v={v.effectiveType} />{v.downlinkMbps !== undefined && <Fact k="Downlink (estimate)" v={`${v.downlinkMbps} Mb/s`} />}{v.rttMs !== undefined && <Fact k="Round trip (estimate)" v={`${v.rttMs} ms`} />}{v.saveData && <Fact k="Data saver" v="on" />}</> : <p className="text-xs text-muted">Network Information API: not supported in this browser.</p>}</>}</ProbeCard>
      <ProbeCard testId="hw-battery" title="Battery" icon={<BatteryMedium className="size-3" />} p={o?.battery}>{(v) => <><div className="text-2xl font-semibold tabular-nums">{Math.round(v.level * 100)}%</div><Fact k="Charging" v={v.charging ? `yes${Number.isFinite(v.chargingTime) && v.chargingTime > 0 ? ` · full in ${dur(v.chargingTime)}` : ""}` : `no${Number.isFinite(v.dischargingTime) ? ` · ${dur(v.dischargingTime)} left` : ""}`} /></>}</ProbeCard>
      <ProbeCard testId="hw-screen" title="Screen" icon={<Monitor className="size-3" />} p={o?.screen}>{(v) => <><Fact k="Resolution" v={`${v.width}×${v.height} (${Math.round(v.width * v.dpr)}×${Math.round(v.height * v.dpr)} px)`} /><Fact k="Pixel ratio" v={v.dpr} /><Fact k="Colour" v={`${v.colorDepth}-bit${v.p3 ? " · P3" : ""}${v.hdr ? " · HDR" : ""}`} />{v.orientation && <Fact k="Orientation" v={v.orientation} />}<Fact k="Touch points" v={v.touchPoints} /></>}</ProbeCard>
      <ProbeCard testId="hw-codecs" title="Media codecs (WebCodecs)" icon={<Film className="size-3" />} p={o?.codecs}>{(v) => <div className="space-y-0.5">{v.map((c) => <div key={c.name} className="flex items-center justify-between gap-2 text-[13px]"><span className="text-muted">{c.name}</span><span className="flex gap-1"><Badge tone={c.decode ? "ok" : "neutral"}>{c.decode === null ? "decode ?" : c.decode ? "decode" : "no decode"}</Badge><Badge tone={c.encode ? "ok" : "neutral"}>{c.encode === null ? "encode ?" : c.encode ? "encode" : "no encode"}</Badge></span></div>)}</div>}</ProbeCard>
      <ProbeCard testId="hw-webnn" title="WebNN (neural network API)" icon={<Brain className="size-3" />} p={o?.webnn}>{(v) => <><div className="text-lg font-semibold">Available</div><p className="text-xs text-muted">navigator.ml — {v.context}</p></>}</ProbeCard>
    </div>
  );
}
