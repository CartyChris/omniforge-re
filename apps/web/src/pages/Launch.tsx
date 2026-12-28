/** Launch: runs apps, games and whole operating systems from the user's own files, in isolated browser engines or through the Mac app. */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { ExternalLink, FileUp, Play, Search, Trash2 } from "lucide-react";
import { allWays, inspectFile, inspectInZip, RETRO_SYSTEMS, systemById, type Inspected, type LaunchSettings, type LaunchWay } from "@omniforge/core";
import { Badge, Button, Input, SectionTitle } from "@/components/ui/primitives";
import { Select } from "@/components/ui/overlay";
import { MacPanel, type MacRequest } from "@/components/launch/MacPanel";
import { Player, saveBlob } from "@/components/launch/Player";
import { library, programId, useLibrary, type LaunchItem } from "@/lib/launch/library";
import { PRESETS } from "@/lib/launch/presets";
import { engineDownload } from "@/lib/launch/run";
import { openTab, tabLabel } from "@/lib/launch/tab";
import { cn } from "@/lib/utils";

const card = "rounded-xl border border-line bg-surface p-4";
const wayKey = (w: LaunchWay) => [w.engine, w.system, w.media, w.arch].join(":");
const mb = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`);
const MEDIA = { cdrom: "CD", disk: "Hard disk", floppy: "Floppy" } as const;
type Disc = { media: keyof typeof MEDIA; name: string; file: Blob };
interface Running { item: LaunchItem; file?: Blob; fresh?: boolean; discs?: Disc[]; n: number }

export default function Launch() {
  const { items, firmware } = useLibrary(); const [picked, setPicked] = useState<{ file: File; look: Inspected } | null>(null); const [way, setWay] = useState<LaunchWay | null>(null); const [settings, setSettings] = useState<LaunchSettings>({}); const [discs, setDiscs] = useState<Disc[]>([]);
  const [busy, setBusy] = useState(false); const [note, setNote] = useState(""); const [running, setRunning] = useState<Running | null>(null); const [mac, setMac] = useState<MacRequest | null>(null); const [over, setOver] = useState(false); const [q, setQ] = useState(""); const top = useRef<HTMLDivElement>(null);
  const every = useMemo(() => allWays(), []);

  const choose = useCallback(async (file: File, prefer?: LaunchWay) => {
    setBusy(true); setNote(""); setPicked(null); setDiscs([]);
    try { const look = await inspectFile(file, file.name); setPicked({ file, look }); setWay(prefer ?? look.info.ways[0] ?? null); setSettings(look.programs[0] ? { program: look.programs[0] } : {}); }
    catch (e) { setNote(`That file could not be read: ${(e as Error).message}`); } finally { setBusy(false); }
  }, []);
  const program = async (p: string) => { setSettings((s) => ({ ...s, program: p })); if (!picked) return; const info = await inspectInZip(picked.file, picked.file.name, p); setPicked({ ...picked, look: { ...picked.look, info } }); setWay(info.ways[0] ?? way); };
  const open = (r: Omit<Running, "n">) => { setRunning({ ...r, n: Date.now() }); requestAnimationFrame(() => top.current?.scrollIntoView({ block: "start" })); };

  const inTab = (item: LaunchItem) => void openTab(item.title, (t) => `#/play/${item.id}?hand=${t}`, async () => { const now = Date.now(); if (item.preset) await library.put({ ...item, playedAt: now, addedAt: now }).catch(() => {}); else await library.patch(item.id, { playedAt: now }); const file = item.preset ? undefined : await library.file(item.id); if (!item.preset && !file) throw new Error(`The file for ${item.title} is gone. Add it again: its saves are still here.`); return { item, file }; }).catch((e: Error) => setNote(e.message));
  const launch = async () => {
    if (!picked || !way) return; const { file, look } = picked;
    if (way.where === "mac") { setMac({ file, name: file.name, engine: way.engine as MacRequest["engine"], arch: way.arch, media: way.media }); setNote("Copying it to the Mac panel below."); return; }
    setBusy(true); setNote("");
    try {
      const id = await programId(file, file.name); const now = Date.now(); const item: LaunchItem = { id, name: file.name, size: file.size, title: file.name.replace(/\.[^.]+$/, ""), way, settings, addedAt: now, playedAt: now };
      await library.put(item, file).catch(() => setNote("There is no room to keep this file, so it runs from here only.")); // it still starts; the alert says why
      open({ item, file, discs, fresh: false }); setPicked(null); void look;
    } catch (e) { setNote((e as Error).message); } finally { setBusy(false); }
  };
  const replay = async (item: LaunchItem, fresh: boolean) => { const file = item.preset ? undefined : await library.file(item.id); if (!item.preset && !file) { setNote(`The file for ${item.title} is gone. Add it again: its saves are still here.`); return; } await library.patch(item.id, { playedAt: Date.now() }); open({ item, file, fresh }); };
  const preset = async (item: LaunchItem) => { const now = Date.now(); const next = { ...item, playedAt: now, addedAt: now }; await library.put(next).catch(() => {}); open({ item: next }); };

  // a file dropped anywhere on the page is taken, instead of the browser leaving the app to open it
  useEffect(() => { const stop = (e: DragEvent) => { if (e.dataTransfer?.types.includes("Files")) e.preventDefault(); }; window.addEventListener("dragover", stop); window.addEventListener("drop", stop); return () => { window.removeEventListener("dragover", stop); window.removeEventListener("drop", stop); }; }, []);

  const ways = picked ? [...picked.look.info.ways, ...every.filter((w) => !picked.look.info.ways.some((x) => wayKey(x) === wayKey(w)))] : []; const suggested = picked?.look.info.ways ?? [];
  const sys = way?.system ? systemById(way.system) : undefined; const lacks = sys?.bios && !sys.bios.files.some((f) => firmware.includes(f)) ? sys.bios : null; const down = way?.where === "browser" ? engineDownload({ way, settings }) : 0;
  const list = RETRO_SYSTEMS.filter((s) => `${s.label} ${s.group} ${s.exts.join(" ")}`.toLowerCase().includes(q.trim().toLowerCase()));

  return (
    <div ref={top} className="mx-auto flex w-full max-w-[1600px] flex-col gap-4 p-4 sm:p-6">
      <SectionTitle title="Launch" sub="Run apps, games and whole operating systems from your own files" />
      {running && <Player key={running.n} item={running.item} file={running.file} fresh={running.fresh} discs={running.discs} onClose={() => setRunning(null)} />}

      <div className={cn(card, "border-dashed text-center transition", over && "border-accent bg-overlay")} data-testid="launch-drop" onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); const f = e.dataTransfer.files[0]; if (f) void choose(f); }}>
        <FileUp className="mx-auto size-6 text-faint" /><p className="mt-2 text-sm">Drop a program, game, disk image, CD, ROM or zip here</p>
        <label className="mt-3 inline-flex cursor-pointer items-center rounded-lg border border-line bg-overlay px-4 py-2 text-sm font-medium focus-within:ring-2 focus-within:ring-accent">Choose a file<input type="file" className="sr-only" aria-label="Choose a file to launch" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void choose(f); }} /></label>
        <p className="mx-auto mt-3 max-w-prose text-[13px] text-muted">Files stay on this device. Programs in the browser run in an isolated page with no internet and no access to OmniForge. Use only software you have the right to run.</p>
      </div>
      <p aria-live="polite" className={cn("text-sm text-muted", !note && !busy && "sr-only")} data-testid="launch-message">{busy ? "Looking at the file" : note}</p>

      {picked && (
        <section className={cn(card, "space-y-3")} aria-label="Selected file" data-testid="launch-picked">
          <div className="flex flex-wrap items-baseline gap-2"><h2 className="text-base font-medium">{picked.look.info.title}</h2><span className="text-sm text-muted">{[picked.look.info.detail, picked.file.name].filter(Boolean).join(" · ")}</span></div>
          {picked.look.info.note && <p className="max-w-prose text-sm text-muted">{picked.look.info.note}</p>}
          {picked.look.programs.length > 1 && <label className="block max-w-xl text-sm">Program to start<Select label="Program to start" value={settings.program} onValueChange={(v) => void program(v)} options={picked.look.programs.slice(0, 200).map((p) => ({ value: p, label: p }))} /></label>}
          {suggested.length > 0 && <fieldset className="space-y-1.5"><legend className="mb-1 text-sm">Run it with</legend>{suggested.map((w) => <label key={wayKey(w)} className={cn("flex cursor-pointer items-start gap-3 rounded-lg border border-line px-3 py-2 text-sm", way && wayKey(way) === wayKey(w) && "border-accent bg-overlay")}><input type="radio" name="way" className="mt-1 accent-[var(--color-accent)]" checked={!!way && wayKey(way) === wayKey(w)} onChange={() => setWay(w)} /><span className="min-w-0"><span className="font-medium">{w.label}</span>{w.where === "mac" && <Badge className="ml-2">Mac app</Badge>}<span className="block text-[13px] text-muted">{[w.why, w.needs].filter(Boolean).join(". ")}</span></span></label>)}</fieldset>}
          <details open={!suggested.length}><summary className="cursor-pointer text-sm text-muted">Choose another engine</summary><Select label="Engine" className="mt-2 max-w-xl" value={way ? wayKey(way) : undefined} onValueChange={(v) => setWay(ways.find((w) => wayKey(w) === v) ?? null)} options={ways.map((w) => ({ value: wayKey(w), label: `${w.label}${w.media && w.media !== "kernel" ? ` (${MEDIA[w.media]})` : ""}` }))} /></details>
          {way && <Options way={way} settings={settings} set={(p) => setSettings((s) => ({ ...s, ...p }))} discs={discs} setDiscs={setDiscs} />}
          {sys?.nonCommercial && <p className="text-[13px] text-muted">This emulator may be used for free, but not commercially.</p>}
          {lacks && <Firmware names={lacks.files} required={lacks.required} label={sys!.label} />}
          <div className="flex flex-wrap items-center gap-3"><Button variant="primary" icon={<Play />} disabled={!way || (lacks?.required ?? false)} loading={busy} onClick={() => void launch()}>Launch</Button>{down > 0 && <span className="text-[13px] text-muted">The engine is a {mb(down)} download the first time</span>}<Button variant="ghost" onClick={() => setPicked(null)}>Cancel</Button></div>
        </section>
      )}

      {!!items?.length && <section aria-label="Your programs"><h2 className="mb-2 text-sm font-medium">Your programs</h2><ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">{items.map((i) => (
        <li key={i.id} className={cn(card, "flex flex-col gap-2 p-3")} data-testid="launch-item"><div className="flex items-start gap-2"><div className="min-w-0 flex-1"><p className="truncate text-sm font-medium" title={i.name}>{i.title}</p><p className="truncate text-[13px] text-muted">{i.way.label}{i.size ? `, ${mb(i.size)}` : ""}{i.saved ? `. Saved ${new Date(i.saved.at).toLocaleString()}` : ""}</p></div>
          <Button size="icon-sm" variant="ghost" aria-label={`Remove ${i.title}`} disabled={running?.item.id === i.id} onClick={() => { if (confirm(`Remove ${i.title}${i.saved ? " and its saved game" : ""} from this device?`)) void library.remove(i.id); }}><Trash2 /></Button></div>
          <div className="flex flex-wrap gap-1.5"><Button size="sm" icon={<Play />} onClick={() => void replay(i, false)}>{i.saved?.state ? "Continue" : "Play"}</Button><Button size="sm" variant="ghost" aria-label={`${tabLabel()}: ${i.title}`} title={tabLabel()} icon={<ExternalLink />} onClick={() => inTab(i)} />{i.saved?.state && <Button size="sm" variant="ghost" onClick={() => void replay(i, true)}>Start over</Button>}{i.saved && <Button size="sm" variant="ghost" onClick={async () => { const s = await library.saves(i.id); for (const [k, v] of Object.entries(s)) saveBlob(new Blob([v instanceof Uint8Array ? (v as Uint8Array<ArrayBuffer>) : JSON.stringify(v)]), `${i.title}.${{ state: "state", sram: "srm", files: "zip", webStore: "json" }[k] ?? k}`); }}>Download save</Button>}</div></li>))}</ul></section>}

      <section aria-label="Ready to play"><h2 className="mb-2 text-sm font-medium">Ready to start</h2><ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        {PRESETS.map((p) => <li key={p.item.id} className="relative"><button type="button" onClick={() => void preset(p.item)} className="h-full w-full rounded-xl border border-line bg-surface p-3 pr-12 text-left transition hover:bg-overlay"><span className="block text-sm font-medium">{p.item.title}</span><span className="block text-[13px] text-muted">{p.about}</span></button><Button size="icon-sm" variant="ghost" className="absolute right-1.5 top-1.5 pointer-coarse:size-10" aria-label={`${tabLabel()}: ${p.item.title}`} title={tabLabel()} onClick={() => inTab(p.item)}><ExternalLink /></Button></li>)}
        <li><Link to="/computer" className="block h-full rounded-xl border border-line bg-surface p-3 transition hover:bg-overlay"><span className="block text-sm font-medium">Linux desktop</span><span className="block text-[13px] text-muted">A graphical Linux with Debian packages, in Computer use</span></Link></li></ul></section>

      <MacPanel request={mac} onHandled={() => setMac(null)} />

      <section className={card} aria-label="Consoles and computers"><div className="flex flex-wrap items-center gap-3"><h2 className="mr-auto text-sm font-medium">Consoles and computers in the browser ({RETRO_SYSTEMS.length})</h2><div className="relative"><Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-faint" /><Input className="pl-8" aria-label="Search consoles and computers" placeholder="Name or file type" value={q} onChange={(e) => setQ(e.target.value)} /></div></div>
        <ul className="mt-3 grid gap-x-4 gap-y-1 sm:grid-cols-2 xl:grid-cols-3">{list.map((s) => <li key={s.id} className="text-sm [overflow-wrap:anywhere] sm:flex sm:items-baseline sm:gap-2"><span className="font-medium">{s.label}</span>{" "}<span className="min-w-0 text-[13px] text-muted sm:flex-1 sm:truncate" title={s.note}>{[s.standalone ? "starts by itself" : s.exts.map((e) => `.${e}`).join(" ") || "from a zip or disc image", s.bios?.required ? "needs your firmware file" : "", s.note].filter(Boolean).join(". ")}</span></li>)}</ul>{!list.length && <p className="mt-2 text-sm text-muted">Nothing matches.</p>}
        <Firmware manage names={[...new Set(RETRO_SYSTEMS.flatMap((s) => s.bios?.files ?? []))]} label="" /></section>
    </div>
  );
}

function Options({ way, settings, set, discs, setDiscs }: { way: LaunchWay; settings: LaunchSettings; set: (p: LaunchSettings) => void; discs: Disc[]; setDiscs: (d: Disc[]) => void }) {
  if (way.engine === "pc") return (
    <div className="flex flex-wrap items-end gap-3 text-sm"><label>Memory<Select label="Memory" className="w-32" value={String(settings.memoryMb ?? 128)} onValueChange={(v) => set({ memoryMb: Number(v) })} options={[16, 32, 64, 128, 256, 512, 1024].map((n) => ({ value: String(n), label: `${n} MB` }))} /></label>
      {(["disk", "cdrom", "floppy"] as const).filter((m) => m !== way.media || m === "disk").map((m) => <label key={m} className="inline-flex h-9 cursor-pointer items-center rounded-lg border border-line px-3 focus-within:ring-2 focus-within:ring-accent hover:bg-overlay">Add a {MEDIA[m].toLowerCase().replace("cd", "CD")}<input type="file" className="sr-only" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) setDiscs([...discs.filter((d) => d.media !== m), { media: m, name: f.name, file: f }]); }} /></label>)}
      {discs.map((d) => <Badge key={d.media}>{MEDIA[d.media]}: {d.name}</Badge>)}
      <label>Start from<Select label="Start from" className="w-32" value={settings.boot ?? (way.media as "disk")} onValueChange={(v) => set({ boot: v as "disk" })} options={(["cdrom", "disk", "floppy"] as const).map((v) => ({ value: v, label: MEDIA[v] }))} /></label></div>);
  if (way.engine === "dos") return <div className="flex flex-wrap items-end gap-3 text-sm"><label>Start-up options<Input value={settings.args ?? ""} onChange={(e) => set({ args: e.target.value })} placeholder="none" /></label><label className="flex h-9 items-center gap-2"><input type="checkbox" checked={!!settings.dosboxX} onChange={(e) => set({ dosboxX: e.target.checked })} />Use DOSBox-X (more hardware, slower)</label></div>;
  if (way.engine === "wine") return <div className="flex flex-wrap items-end gap-3 text-sm"><label>Start-up options<Input value={settings.args ?? ""} onChange={(e) => set({ args: e.target.value })} placeholder="none" /></label><label>Screen<Select label="Screen size" className="w-36" value={settings.resolution ?? "800x600"} onValueChange={(v) => set({ resolution: v })} options={["640x480", "800x600", "1024x768", "1280x720"].map((v) => ({ value: v, label: v.replace("x", " × ") }))} /></label><label className="flex h-9 items-center gap-2"><input type="checkbox" checked={!!settings.desktop} onChange={(e) => set({ desktop: e.target.checked })} />Open the Windows desktop instead of the program</label></div>;
  return null;
}

/** Firmware files belong to their makers, so the user adds their own; they stay on this device. */
function Firmware({ names, required, label, manage }: { names: string[]; required?: boolean; label: string; manage?: boolean }) {
  const { firmware } = useLibrary(); const [note, setNote] = useState("");
  const add = async (list: FileList | null) => { const bad: string[] = []; for (const f of list ?? []) { const n = names.find((x) => x.toLowerCase() === f.name.toLowerCase()); if (n) await library.addFirmware(n, f).catch(() => {}); else bad.push(f.name); } setNote(bad.length ? `Not a name any system here uses: ${bad.join(", ")}. Rename it to match.` : ""); };
  const pick = <label className="inline-flex cursor-pointer items-center rounded-lg border border-line px-3 py-1.5 text-sm focus-within:ring-2 focus-within:ring-accent hover:bg-overlay">Add firmware<input type="file" multiple className="sr-only" onChange={(e) => { void add(e.target.files); e.target.value = ""; }} /></label>;
  const have = <>{firmware.length > 0 && <ul className="flex flex-wrap gap-1.5">{firmware.map((f) => <li key={f}><Badge>{f}<button type="button" className="ml-1" aria-label={`Remove ${f}`} onClick={() => void library.removeFirmware(f)}>×</button></Badge></li>)}</ul>}{note && <p role="alert" className="text-sm text-warn">{note}</p>}</>;
  if (manage) return <details className="mt-3"><summary className="cursor-pointer text-[13px] text-muted">Firmware files ({firmware.length} added)</summary><div className="mt-2 space-y-2"><p className="max-w-prose text-[13px] text-muted">Some machines need the original maker's firmware, copied from a machine you own. File names we look for: {names.join(", ")}.</p>{pick}{have}</div></details>;
  return <div className="space-y-2 rounded-lg border border-line p-3 text-sm"><p>{required ? `The ${label} needs its own firmware to start` : `The ${label} works better with its own firmware`}: {names.join(" or ")}. It belongs to its maker, so you add a copy from a machine you own.</p>{pick}{note && <p role="alert" className="text-warn">{note}</p>}</div>;
}
