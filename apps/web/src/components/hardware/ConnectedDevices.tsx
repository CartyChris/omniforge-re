import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { rememberDevices } from "@/lib/handoff";
import { toast } from "sonner";
import { Download, Network, Plug, Radio, RefreshCw, ScanSearch, ShieldCheck, ShieldOff, Usb } from "lucide-react";
import { diffInventory, KIND_LABEL, KIND_ORDER, mergeDevices, type SensedDevice } from "@omniforge/core";
import { useApp } from "@/lib/store";
import { camerasFromFiles, filesFromDirectory, forgetAdbKey, identifyKind, identifyUsbDevice, METHODS, methodById, type MethodDef, type MethodId, type SenseCtx } from "@/lib/sensing";
import { Badge, Button, Card, CardBody, CardHeader, CardTitle } from "@/components/ui/primitives";
import { deviceReport } from "@/lib/deviceReport";
import { cn, download } from "@/lib/utils";

interface Reading { devices: SensedDevice[]; error?: string; at: number; note?: string }
interface Change { at: number; kind: "added" | "removed" | "changed"; name: string; detail?: string }
const TRANSPORT: Record<string, string> = { usb: "USB", thunderbolt: "Thunderbolt", bluetooth: "Bluetooth", hdmi: "HDMI", displayport: "DisplayPort / USB-C", network: "Network", nfc: "NFC", internal: "Built in", unknown: "" };

/** Hardware Lab → Connected devices: user-granted ways to sense USB/USB-C and other hardware, one merged inventory, live plug/unplug. */
export function ConnectedDevices() {
  const { bridge, settings, patchSettings } = useApp();
  const ctx: SenseCtx = useMemo(() => ({ nav: navigator as any, win: window as any, bridge }), [bridge]);
  const grants = settings.sensing ?? {};
  const live = settings.sensingLive !== false;
  const [readings, setReadings] = useState<Partial<Record<MethodId, Reading>>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [changes, setChanges] = useState<Change[]>([]);
  const prev = useRef<SensedDevice[] | null>(null);

  const setGrant = (id: MethodId, on: boolean) => patchSettings({ sensing: { ...useApp.getState().settings.sensing, [id]: on } }); // the current grants: a permission prompt may have been open for a while
  const seq = useRef<Partial<Record<MethodId, number>>>({}); // an answer that arrives after a newer read, or after Revoke, is dropped
  const nfc = useRef<AbortController | null>(null);
  useEffect(() => () => nfc.current?.abort(), []);
  const read = useCallback(async (m: MethodDef) => {
    const n = seq.current[m.id] = (seq.current[m.id] ?? 0) + 1;
    try { const got = await m.collect(ctx); if (seq.current[m.id] !== n) return; const devices = Array.isArray(got) ? got : got.devices; const note = Array.isArray(got) ? undefined : got.note; setReadings((r) => ({ ...r, [m.id]: { devices, at: Date.now(), note: note ?? (Array.isArray(got) ? r[m.id]?.note : undefined) } })); }
    catch (e) { if (seq.current[m.id] === n) setReadings((r) => ({ ...r, [m.id]: { devices: r[m.id]?.devices ?? [], error: (e as Error).message, at: Date.now() } })); }
  }, [ctx]);

  // read every allowed, supported method on load / when grants change; watch the ones that can be watched
  const allowed = METHODS.filter((m) => grants[m.id] && m.support(ctx).ok);
  const allowedKey = allowed.map((m) => m.id).join(",");
  useEffect(() => {
    for (const m of allowed) if (m.id !== "network" && m.id !== "folder" && m.id !== "nfc") void read(m);
    if (!live) return;
    const offs = allowed.filter((m) => m.watch).map((m) => m.watch!(ctx, () => void read(m)));
    // the desktop list has no push events: poll it gently while live
    const t = grants.desktop && bridge ? setInterval(() => void read(methodById("desktop")), 6000) : null;
    return () => { for (const o of offs) o(); if (t) clearInterval(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allowedKey, live, ctx]);

  const merged = useMemo(() => mergeDevices(...Object.values(readings).filter((r): r is Reading => !!r).map((r) => r.devices)), [readings]);
  useEffect(() => { if (merged.length) rememberDevices(merged); }, [merged]);
  // plug/unplug log between consecutive inventories
  useEffect(() => {
    const before = prev.current; prev.current = merged;
    if (!before) return;
    const d = diffInventory(before, merged);
    const now = Date.now();
    const add: Change[] = [...d.added.map((x) => ({ at: now, kind: "added" as const, name: x.name })), ...d.removed.map((x) => ({ at: now, kind: "removed" as const, name: x.name })), ...d.changed.map((c) => ({ at: now, kind: "changed" as const, name: c.after.name, detail: c.fields.includes("state") ? `${c.before.details?.State ?? "?"} → ${c.after.details?.State ?? "?"}` : c.fields.join(", ") }))];
    if (!add.length) return;
    setChanges((l) => [...add, ...l].slice(0, 20));
    if (live && before.length) for (const c of add.slice(0, 3)) toast(`${c.kind === "added" ? "Connected" : c.kind === "removed" ? "Disconnected" : "Changed"}: ${c.name}${c.detail ? ` (${c.detail})` : ""}`);
  }, [merged, live]);

  const allow = async (m: MethodDef) => {
    setBusy(m.id);
    try { if (m.grant) await m.grant(ctx); setGrant(m.id, true); if (m.id !== "network" && m.id !== "folder" && m.id !== "nfc") await read(m); toast.success(`Allowed: ${m.label}`); }
    catch (e) { toast.error(`${m.label}: ${(e as Error).message}`); } finally { setBusy(null); }
  };
  const revoke = async (m: MethodDef) => {
    setBusy(m.id);
    try { await m.revoke?.(ctx); if (m.id === "webusb") forgetAdbKey(); } catch { /* best effort */ }
    seq.current[m.id] = (seq.current[m.id] ?? 0) + 1;
    setGrant(m.id, false); setReadings((r) => { const n = { ...r }; delete n[m.id]; return n; }); setBusy(null);
    toast.success(`Revoked: ${m.label}`, m.revokeHint ? { description: m.revokeHint } : undefined);
  };
  const extra = async (m: MethodDef) => {
    setBusy(`${m.id}:extra`);
    try {
      if (m.grant && ["webusb", "webserial", "webhid", "webbluetooth"].includes(m.id)) { await m.grant(ctx); await read(m); }
      else if (m.id === "desktop") await read(m);
      else if (m.id === "network") {
        const r = await bridge!.post<{ devices: SensedDevice[]; sources: { label: string; ok: boolean; count: number; note?: string }[] }>("/bridge/devices/discover", { timeoutMs: 4000 });
        setReadings((x) => ({ ...x, network: { devices: r.devices, at: Date.now(), note: r.sources.map((s) => `${s.label}: ${s.ok ? `${s.count} found` : "failed"}${s.note ? ` — ${s.note}` : ""}`).join(" · ") } }));
      } else if (m.id === "folder") {
        const files = await pickFolder();
        if (!files) return;
        const res = await camerasFromFiles(files);
        setReadings((x) => ({ ...x, folder: { devices: res.devices, at: Date.now(), note: `${res.scanned} photo${res.scanned === 1 ? "" : "s"} read, ${res.withExif} with camera metadata` } }));
      } else if (m.id === "nfc") {
        const reader = new (window as any).NDEFReader(); const ctrl = new AbortController(); nfc.current = ctrl; const timer = setTimeout(() => { ctrl.abort(); toast.info("No tag was read in 20 seconds. Press “Read a tag…” to try again."); }, 20_000);
        ctrl.signal.addEventListener("abort", () => clearTimeout(timer));
        await reader.scan({ signal: ctrl.signal });
        toast.info("Hold a tag to the back of the phone…");
        await new Promise<void>((resolve) => { ctrl.signal.addEventListener("abort", () => resolve()); reader.addEventListener("reading", (ev: any) => { setReadings((x) => ({ ...x, nfc: { devices: [...(x.nfc?.devices ?? []), { id: `nfc:${ev.serialNumber}`, name: `NFC tag ${ev.serialNumber || ""}`.trim(), kind: "other", transport: "nfc", via: ["nfc"], details: { Records: String(ev.message?.records?.length ?? 0), ...(ev.message?.records?.[0]?.recordType ? { "First record": ev.message.records[0].recordType } : {}) } }], at: Date.now() } })); ctrl.abort(); }, { once: true }); });
      } else await read(m);
    } catch (e) { if ((e as Error).name !== "AbortError") toast.error(`${m.label}: ${(e as Error).message}`); } finally { setBusy(null); }
  };
  const identify = async (dev: SensedDevice) => {
    setBusy(`id:${dev.id}`);
    try {
      const raw = (await (navigator as any).usb.getDevices()).find((d: any) => d.vendorId === dev.vendorId && d.productId === dev.productId && (!dev.serial || d.serialNumber === dev.serial));
      if (!raw) throw new Error("The browser no longer has this device — plug it in and pick it again.");
      const got = await identifyUsbDevice(raw, { onPrompt: () => toast.info("Unlock the phone and tap “Allow” on “Allow USB debugging?”", { duration: 15_000 }) });
      setReadings((r) => ({ ...r, webusb: { ...(r.webusb ?? { at: Date.now() }), devices: (r.webusb?.devices ?? []).map((d) => (d.id === dev.id ? { ...got, id: d.id } : d)) } as Reading }));
      toast.success(`Identified: ${got.name}`);
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(null); }
  };

  const saveReport = () => {
    const sources = METHODS.flatMap((m) => { const r = readings[m.id]; return r ? [{ label: m.label, devices: r.devices.length, at: r.at, error: r.error, note: r.note }] : []; });
    download(`devices-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.md`, deviceReport(merged, sources), "text/markdown");
  };

  const groups = KIND_ORDER.map((k) => ({ k, list: merged.filter((d) => d.kind === k) })).filter((g) => g.list.length);
  return (
    <div className="space-y-3" data-testid="connected-devices">
      <Card>
        <CardHeader className="flex-wrap"><CardTitle className="flex items-center gap-2"><ShieldCheck className="size-4" />Ways OmniForge may sense your hardware</CardTitle>
          <label className="flex items-center gap-2 text-xs text-muted"><input type="checkbox" checked={live} onChange={(e) => patchSettings({ sensingLive: e.target.checked })} aria-label="Watch for plug and unplug" />Watch for plug/unplug</label></CardHeader>
        <CardBody className="space-y-1 p-0">
          <p className="px-4 pt-3 text-[13px] text-muted">Nothing is sensed until you allow it. Each switch asks the browser (or the desktop app) for its own permission, is remembered on this device, and can be revoked here at any time. Readings stay on this device.</p>
          <ul className="divide-y divide-line">{METHODS.map((m) => {
            const sup = m.support(ctx); const on = !!grants[m.id] && sup.ok; const r = readings[m.id];
            const action = on ? actionLabel(m.id) : null;
            return (
              <li key={m.id} className="flex flex-wrap items-start gap-3 px-4 py-3 text-[13px]" data-testid={`method-${m.id}`}>
                <div className="min-w-0 flex-1 basis-64">
                  <div className="flex flex-wrap items-center gap-2"><span className="font-medium">{m.label}</span>
                    {!sup.ok ? <Badge>not available here</Badge> : on ? <Badge tone="ok" dot>allowed</Badge> : <Badge>off</Badge>}
                    {on && r && !r.error && <span className="text-xs text-faint">{r.devices.length} device{r.devices.length === 1 ? "" : "s"}</span>}</div>
                  <p className="mt-0.5 text-xs text-muted">{sup.ok ? m.what : sup.reason}</p>
                  {on && r?.error && <p className="mt-1 text-xs text-bad" role="alert">{r.error}</p>}
                  {on && r?.note && <p className="mt-1 text-xs text-faint" data-testid={`method-note-${m.id}`}>{r.note}</p>}
                </div>
                {sup.ok && <div className="flex shrink-0 items-center gap-2">
                  {action && <Button size="xs" variant="secondary" loading={busy === `${m.id}:extra`} onClick={() => void extra(m)}>{action}</Button>}
                  {on ? <Button size="xs" variant="ghost" icon={<ShieldOff className="size-3.5" />} loading={busy === m.id} onClick={() => void revoke(m)}>Revoke</Button>
                    : <Button size="xs" variant="primary" loading={busy === m.id} onClick={() => void allow(m)}>Allow</Button>}
                </div>}
              </li>);
          })}</ul>
        </CardBody>
      </Card>

      <Card>
        <CardHeader className="flex-wrap"><CardTitle className="flex items-center gap-2"><Plug className="size-4" />Connected devices{merged.length ? <span className="text-xs font-normal text-faint">{merged.length}</span> : null}</CardTitle>
          <div className="flex flex-wrap items-center gap-1"><Button size="xs" variant="ghost" icon={<Download className="size-3.5" />} disabled={!merged.length} title="Save this list as a Markdown file on this device" onClick={saveReport}>Save report</Button>
          <Button size="xs" variant="ghost" icon={<RefreshCw className="size-3.5" />} onClick={() => { for (const m of allowed) if (!["network", "folder", "nfc"].includes(m.id)) void read(m); }}>Re-read</Button></div></CardHeader>
        <CardBody className="space-y-4">
          {!merged.length ? <p className="text-[13px] text-muted" data-testid="devices-empty">{allowed.length ? "Nothing found yet with the methods you allowed. Plug something in, pick it in a chooser, or allow another method above." : "Allow at least one method above to see your devices here."}</p>
            : groups.map((g) => (
              <section key={g.k} aria-label={KIND_LABEL[g.k]}>
                <h3 className="mb-1.5 text-[11px] font-medium uppercase tracking-wider text-faint">{KIND_LABEL[g.k]}</h3>
                <ul className="space-y-2">{g.list.map((d) => <DeviceRow key={d.id} d={d} busy={busy === `id:${d.id}`} onIdentify={d.via.includes("webusb") && canIdentify(d) ? () => void identify(d) : undefined} />)}</ul>
              </section>))}
          {changes.length > 0 && <div><h3 className="mb-1 text-[11px] font-medium uppercase tracking-wider text-faint">Recent changes</h3><ul className="space-y-0.5 text-xs" data-testid="device-changes">{changes.map((c, i) => <li key={i} className="text-muted"><span className="tabular-nums text-faint">{new Date(c.at).toLocaleTimeString()}</span> · <span className={c.kind === "added" ? "text-ok" : c.kind === "removed" ? "text-bad" : "text-fg"}>{c.kind === "added" ? "connected" : c.kind === "removed" ? "disconnected" : "changed"}</span> {c.name}{c.detail ? ` (${c.detail})` : ""}</li>)}</ul></div>}
        </CardBody>
      </Card>
    </div>
  );
}

const actionLabel = (id: MethodId): string | null => ({ webusb: "Add a device…", webserial: "Add a port…", webhid: "Add a device…", webbluetooth: "Add a device…", folder: "Choose folder…", nfc: "Read a tag…", network: "Scan network", desktop: "Rescan", gamepad: "Re-read", cast: "Check again" } as Partial<Record<MethodId, string>>)[id] ?? null;
const canIdentify = (d: SensedDevice) => (d.modes ?? []).some((m) => /^(PTP|MTP|ADB)$/.test(m));

function DeviceRow({ d, busy, onIdentify }: { d: SensedDevice; busy: boolean; onIdentify?: () => void }) {
  const [open, setOpen] = useState(false);
  const facts = Object.entries(d.details ?? {});
  return (
    <li className="rounded-lg border border-line px-3 py-2 text-[13px]" data-testid="sensed-device" data-kind={d.kind}>
      <div className="flex flex-wrap items-center gap-2">
        {d.transport === "network" ? <Network className="size-3.5 text-faint" /> : d.transport === "usb" ? <Usb className="size-3.5 text-faint" /> : <Radio className="size-3.5 text-faint" />}
        <span className="font-medium">{d.name}</span>{d.vendor && d.vendor !== d.name && <span className="text-xs text-muted">{d.vendor}</span>}
        {TRANSPORT[d.transport] && <Badge>{TRANSPORT[d.transport]}</Badge>}
        {(d.modes ?? []).slice(0, 4).map((m) => <Badge key={m} tone="accent">{m}</Badge>)}
        <span className="ml-auto flex items-center gap-1.5">{d.via.map((v) => <span key={v} className="rounded bg-overlay px-1.5 py-0.5 font-mono text-[10px] text-faint">{v}</span>)}
          {onIdentify && <Button size="xs" variant="secondary" icon={<ScanSearch className="size-3.5" />} loading={busy} onClick={onIdentify}>Identify</Button>}
          {(facts.length > 0 || (d.reasons?.length ?? 0) > 0) && <Button size="xs" variant="ghost" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Less" : "Details"}</Button>}</span>
      </div>
      {open && <div className="mt-2 grid gap-x-6 gap-y-0.5 sm:grid-cols-2">{facts.map(([k, v]) => <div key={k} className="flex justify-between gap-3 text-xs"><span className="text-muted">{k}</span><span className="truncate text-right" title={v}>{v}</span></div>)}
        {d.reasons?.length ? <p className={cn("text-xs text-faint sm:col-span-2")}>Why “{KIND_LABEL[d.kind]}”: {d.reasons.join("; ")}</p> : null}</div>}
    </li>
  );
}

/** Folder picker: File System Access where available, else a webkitdirectory input (Safari, Firefox, mobile). */
async function pickFolder(): Promise<{ path: string; file: File }[] | null> {
  const w = window as any;
  if (w.showDirectoryPicker) {
    try { return await filesFromDirectory(await w.showDirectoryPicker({ mode: "read" })); } catch (e) { if ((e as Error).name === "AbortError") return null; throw e; }
  }
  return new Promise((resolve) => {
    const input = document.createElement("input"); input.type = "file"; (input as any).webkitdirectory = true; input.multiple = true;
    input.onchange = () => resolve([...(input.files ?? [])].map((f) => ({ path: (f as any).webkitRelativePath || f.name, file: f })));
    input.addEventListener("cancel", () => resolve(null));
    input.click();
  });
}

