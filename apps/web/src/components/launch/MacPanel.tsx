/** Everything that needs the desktop engine: virtual machines of any processor type shown in the app, and programs that open in their own windows. */
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router";
import { ExternalLink, HardDrive, Monitor, Play, Trash2 } from "lucide-react";
import { extOf, QEMU_ARCHES, qemuArch } from "@omniforge/core";
import { Badge, Button, Input, Progress } from "@/components/ui/primitives";
import { Select, Switch } from "@/components/ui/overlay";
import { requestApproval } from "@/lib/approvals";
import { useApp } from "@/lib/store";
import { host, type HostFile, type HostInfo, type Machine, type ScreenTicket } from "@/lib/launch/host";
const Screen = lazy(() => import("./Screen"));

const card = "rounded-xl border border-line bg-surface p-4";
const size = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`);
type Slot = "cdromId" | "disk" | "floppyId" | "kernelId" | "initrdId" | "biosId";
const SLOTS: { value: Slot; label: string }[] = [{ value: "cdromId", label: "CD or DVD" }, { value: "disk", label: "Hard disk" }, { value: "floppyId", label: "Floppy" }, { value: "kernelId", label: "Kernel" }, { value: "initrdId", label: "Initial RAM disk" }, { value: "biosId", label: "Firmware (BIOS or ROM)" }];
/** Where a file most likely belongs. */
const slotFor = (name: string): Slot => (/\.(iso|cdr|toast)$/i.test(name) ? "cdromId" : /\.(rom|bin|fd)$/i.test(name) ? "biosId" : /(vmlinu|bzimage|kernel)/i.test(name) ? "kernelId" : /initr/i.test(name) ? "initrdId" : /\.(ima|flp|vfd)$/i.test(name) ? "floppyId" : "disk");

export interface MacRequest { file: File | Blob; name: string; engine: "qemu" | "mac-wine" | "mac-emulator"; arch?: string; media?: string }

export function MacPanel({ request, onHandled }: { request: MacRequest | null; onHandled: () => void }) {
  const bridge = useApp((s) => s.bridge); const ready = bridge?.conn.kind === "ui" ? bridge : null;
  const [info, setInfo] = useState<HostInfo | null>(null); const [error, setError] = useState(""); const [machines, setMachines] = useState<Machine[]>([]); const [files, setFiles] = useState<HostFile[]>([]); const [apps, setApps] = useState<{ name: string; path: string }[] | null>(null);
  const [arch, setArch] = useState("x86_64"); const [memory, setMemory] = useState(0); const [cpus, setCpus] = useState(2); const [network, setNetwork] = useState(false); const [sound, setSound] = useState(true); const [parts, setParts] = useState<{ file: HostFile; slot: Slot }[]>([]);
  const [copy, setCopy] = useState<{ name: string; part: number } | null>(null); const [busy, setBusy] = useState(false); const [note, setNote] = useState(""); const [diskGb, setDiskGb] = useState("20"); const [open, setOpen] = useState<{ m: Machine; t?: ScreenTicket } | null>(null); const [q, setQ] = useState("");
  const [pending, setPending] = useState<{ file: HostFile; engine: "mac-wine" | "mac-emulator" } | null>(null);
  const a = qemuArch(arch)!; const mem = memory || a.memoryMb; const canSound = a.sound && !!info?.sound;

  const refresh = useCallback(async () => { if (!ready) return; try { const [m, f] = await Promise.all([host.machines(ready), host.files(ready)]); setMachines(m); setFiles(f); } catch (e) { setError((e as Error).message); } }, [ready]);
  useEffect(() => { if (!ready) return; let on = true; void host.info(ready).then((i) => { if (!on) return; setInfo(i); const first = i.qemu.installed.find((x) => x.arch === "x86_64") ?? i.qemu.installed[0]; if (first) setArch((cur) => (i.qemu.installed.some((x) => x.arch === cur) ? cur : first.arch)); }, (e: Error) => on && setError(e.message)); void refresh(); const t = setInterval(() => void refresh(), 5000); return () => { on = false; clearInterval(t); }; }, [ready, refresh]);

  const upload = useCallback(async (f: Blob, name: string) => { if (!ready) return null; setCopy({ name, part: 0 }); setNote(""); try { const h = await host.upload(ready, f, name, (part) => setCopy({ name, part })); void refresh(); return h; } catch (e) { setNote((e as Error).message); return null; } finally { setCopy(null); } }, [ready, refresh]);
  const attach = (h: HostFile, slot = slotFor(h.name)) => setParts((p) => [...p.filter((x) => x.file.id !== h.id && (slot === "disk" || x.slot !== slot)), { file: h, slot }]);
  useEffect(() => {
    if (!request || !ready) return; const r = request; onHandled();
    void upload(r.file, r.name).then((h) => { if (!h) return; if (r.engine === "qemu") { if (r.arch) setArch(r.arch); attach(h, r.media === "cdrom" ? "cdromId" : r.media === "floppy" ? "floppyId" : r.media === "disk" ? "disk" : undefined); } else setPending({ file: h, engine: r.engine }); });
  }, [request, ready]); // eslint-disable-line react-hooks/exhaustive-deps

  const start = async () => {
    if (!ready) return; const one = (s: Slot) => parts.find((p) => p.slot === s)?.file.id;
    const name = parts[0]?.file.name.replace(/\.[^.]+$/, "") || a.label;
    const ok = await requestApproval({ kind: "launch", title: `Start a ${a.label} virtual machine?`, detail: `${mem} MB of memory, ${parts.length ? parts.map((p) => p.file.name).join(", ") : "no disks"}.${network ? " It can use the internet, and reach servers that run on this Mac (such as Ollama)." : " It has no network."}` }); if (!ok) return;
    setBusy(true); setNote("");
    try { const r = await host.start(ready, { arch, name, memoryMb: mem, cpus: Math.min(cpus, a.maxCpus), network, sound: sound && canSound, cdromId: one("cdromId"), floppyId: one("floppyId"), kernelId: one("kernelId"), initrdId: one("initrdId"), biosId: one("biosId"), diskIds: parts.filter((p) => p.slot === "disk").map((p) => p.file.id), boot: one("cdromId") ? "cdrom" : one("floppyId") ? "floppy" : "disk" }); setOpen({ m: r.machine, t: r }); void refresh(); }
    catch (e) { setNote((e as Error).message); } finally { setBusy(false); }
  };
  const native = async (title: string, detail: string, body: unknown) => { if (!ready || !(await requestApproval({ kind: "launch", title, detail }))) return; setBusy(true); setNote(""); try { setNote((await host.native(ready, body)).note); setPending(null); } catch (e) { setNote((e as Error).message); } finally { setBusy(false); } };
  const shownApps = useMemo(() => (apps ?? []).filter((x) => x.name.toLowerCase().includes(q.toLowerCase())).slice(0, 60), [apps, q]);

  if (!ready) return (
    <div className={card}><h2 className="text-sm font-medium">On your Mac</h2><p className="mt-1 max-w-prose text-sm text-muted">The Mac app adds virtual machines at full speed (Windows, Linux, classic Mac OS, ARM, RISC-V and more, shown right here), 64-bit Windows programs through Wine, and the emulators and apps you have installed.</p>
      <p className="mt-2 text-sm">{bridge ? "This page is paired with the Mac app, but only the app itself may start programs. Open this section there." : <Link className="underline" to="/connect">Get or connect the Mac app</Link>}</p></div>
  );
  return (
    <div className="space-y-3">
      {error && <p role="alert" className="text-sm text-bad">{error}</p>}
      {open && <Suspense fallback={<div className={card}>Opening the screen</div>}><Screen key={open.m.id} bridge={ready} machine={open.m} first={open.t} onClose={() => setOpen(null)} onChanged={() => void refresh()} /></Suspense>}
      <div className={card}>
        <h2 className="flex items-center gap-2 text-sm font-medium"><Monitor className="size-4" />Virtual machine</h2>
        {info && !info.qemu.installed.length ? <p className="mt-2 text-sm text-muted">{info.qemu.hint}</p> : (
          <div className="mt-3 space-y-3">
            <div className="grid gap-3 sm:grid-cols-3">
              <label className="text-sm">Processor<Select label="Processor" value={arch} onValueChange={(v) => { setArch(v); setMemory(0); }} options={QEMU_ARCHES.map((x) => ({ value: x.id, label: x.label, disabled: !!info && !info.qemu.installed.some((i) => i.arch === x.id) }))} /></label>
              <label className="text-sm">Memory (MB)<Input type="number" min={16} max={a.maxMemoryMb} value={mem} onChange={(e) => setMemory(Number(e.target.value))} /></label>
              <label className="text-sm">Processor cores<Input type="number" min={1} max={a.maxCpus} value={Math.min(cpus, a.maxCpus)} onChange={(e) => setCpus(Number(e.target.value))} /></label>
            </div>
            {a.notes && <p className="text-[13px] text-muted">{a.notes}</p>}
            <div className="flex flex-wrap items-center gap-4 text-sm"><label className="flex items-center gap-2"><Switch checked={network} onCheckedChange={setNetwork} aria-label="Internet access" />Internet access</label>{canSound && <label className="flex items-center gap-2"><Switch checked={sound} onCheckedChange={setSound} aria-label="Sound" />Sound</label>}</div>
            {parts.length > 0 && <ul className="space-y-1.5">{parts.map((p) => <li key={p.file.id} className="flex flex-wrap items-center gap-2 text-sm"><HardDrive className="size-4 text-faint" /><span className="min-w-0 flex-1 truncate">{p.file.name}</span><span className="text-[13px] text-muted">{size(p.file.size)}</span><Select label={`Use ${p.file.name} as`} className="w-44" value={p.slot} onValueChange={(v) => attach(p.file, v as Slot)} options={SLOTS} /><Button size="xs" variant="ghost" onClick={() => setParts(parts.filter((x) => x !== p))}>Remove</Button></li>)}</ul>}
            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex cursor-pointer items-center rounded-lg border border-line px-3 py-1.5 text-sm focus-within:ring-2 focus-within:ring-accent hover:bg-overlay">Add a disk, CD or ROM<input type="file" className="sr-only" multiple onChange={async (e) => { const list = [...(e.target.files ?? [])]; e.target.value = ""; for (const f of list) { const h = await upload(f, f.name); if (h) attach(h); } }} /></label>
              {info?.qemu.img && <span className="flex items-center gap-1.5 text-sm"><Button size="sm" onClick={async () => { try { attach(await host.disk(ready, "disk", Number(diskGb)), "disk"); void refresh(); } catch (e) { setNote((e as Error).message); } }}>New empty disk</Button><Input aria-label="Disk size in GB" type="number" min={1} max={2000} className="h-8 w-20" value={diskGb} onChange={(e) => setDiskGb(e.target.value)} />GB</span>}
              <Button variant="primary" icon={<Play />} loading={busy} onClick={() => void start()}>Start</Button>
            </div>
            {copy && <div className="space-y-1"><p className="truncate text-[13px] text-muted">Copying {copy.name}</p><Progress value={copy.part * 100} /></div>}
            {files.length > 0 && <details><summary className="cursor-pointer text-[13px] text-muted">Disks and files kept by the app ({files.length})</summary><ul className="mt-2 space-y-1">{files.map((f) => <li key={f.id} className="flex items-center gap-2 text-sm"><span className="min-w-0 flex-1 truncate">{f.name}</span><span className="text-[13px] text-muted">{size(f.size)}</span><Button size="xs" onClick={() => attach(f)}>Attach</Button><Button size="icon-sm" variant="ghost" aria-label={`Delete ${f.name}`} onClick={() => { if (confirm(`Delete ${f.name}? Everything on this disk is lost.`)) void host.removeFile(ready, f.id).then(() => { setParts((p) => p.filter((x) => x.file.id !== f.id)); void refresh(); }, (e: Error) => setNote(e.message)); }}><Trash2 /></Button></li>)}</ul></details>}
          </div>)}
        <p aria-live="polite" className="mt-2 text-sm text-muted" data-testid="mac-note">{note}</p>
        {machines.length > 0 && <ul className="mt-3 space-y-1 border-t border-line pt-3" aria-label="Machines">{machines.map((m) => <li key={m.id} className="flex items-center gap-2 text-sm"><Badge tone={m.state === "running" ? "ok" : "neutral"}>{m.state === "exited" ? "off" : m.state}</Badge><span className="min-w-0 flex-1 truncate">{m.name}</span><span className="text-[13px] text-muted">{qemuArch(m.arch)?.label}, {m.accel === "tcg" ? "emulated" : "native speed"}</span><Button size="xs" onClick={() => setOpen({ m })}>{m.state === "exited" ? "Log" : "Screen"}</Button>{m.state === "exited" && <Button size="xs" variant="ghost" onClick={() => void host.close(ready, m.id).then(refresh)}>Clear</Button>}</li>)}</ul>}
      </div>
      <div className={card}>
        <h2 className="flex items-center gap-2 text-sm font-medium"><ExternalLink className="size-4" />Programs in their own window</h2>
        <p className="mt-1 max-w-prose text-[13px] text-muted">macOS does not let one app show another app's window inside it, so these open next to OmniForge.</p>
        {pending && info && (() => {
          const list = pending.engine === "mac-wine" ? info.wine.map((w) => ({ ...w, kind: "wine" })) : info.emulators.filter((e) => e.handles.includes(extOf(pending.file.name))).map((e) => ({ ...e, kind: "emulator" }));
          return <div className="mt-3 rounded-lg border border-line p-3 text-sm"><p className="font-medium">Open {pending.file.name} with</p>{list.length ? <div className="mt-2 flex flex-wrap gap-2">{list.map((r) => <Button key={r.id} size="sm" loading={busy} onClick={() => void native(`Open ${pending.file.name} with ${r.name}?`, r.kind === "wine" ? "The program runs on your Mac with your user account's access to your files." : `Starts ${r.path}.`, { kind: r.kind, runner: r.id, fileId: pending.file.id })}>{r.name}</Button>)}</div> : <p className="mt-1 text-muted">{pending.engine === "mac-wine" ? "Wine, CrossOver or Whisky is not installed on this Mac." : `No installed emulator we know opens .${extOf(pending.file.name)} files.`}</p>}</div>;
        })()}
        {info && <p className="mt-2 text-[13px] text-muted">Found: {[...info.wine, ...info.emulators].map((x) => x.name).join(", ") || "no Wine and no emulators"}.</p>}
        {apps === null ? <Button className="mt-3" size="sm" onClick={() => void host.apps(ready).then(setApps, (e: Error) => setNote(e.message))}>Show Mac apps</Button> : <div className="mt-3 space-y-2"><Input aria-label="Search apps" placeholder="Search apps" value={q} onChange={(e) => setQ(e.target.value)} /><ul className="grid max-h-72 gap-1 overflow-auto sm:grid-cols-2 lg:grid-cols-3">{shownApps.map((x) => <li key={x.path}><button type="button" className="w-full truncate rounded-lg px-2 py-1.5 text-left text-sm hover:bg-overlay" title={x.path} onClick={() => void native(`Open ${x.name}?`, x.path, { kind: "app", path: x.path })}>{x.name}</button></li>)}</ul>{!shownApps.length && <p className="text-sm text-muted">No app matches.</p>}</div>}
      </div>
    </div>
  );
}
