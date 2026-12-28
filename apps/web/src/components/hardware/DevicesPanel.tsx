import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Bluetooth, Keyboard, Usb } from "lucide-react";
import { hexByte, usbClassName, usbVendorName } from "@omniforge/core";
import { Badge, Button, Card, CardBody, CardHeader, CardTitle, Input } from "@/components/ui/primitives";
import { Fact, Unsupported } from "./common";

const id4 = (n?: number) => (n === undefined ? "—" : `0x${hexByte(n, 4)}`);
const bytesOf = (v: DataView) => new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
const cancelled = (e: unknown) => (e as Error).name === "NotFoundError"; // the user closed the chooser

/** True once the panel has been left: a device that finishes opening after that is closed again. */
function useGone() {
  const gone = useRef(false);
  useEffect(() => { gone.current = false; return () => { gone.current = true; }; }, []);
  return gone;
}

/* ---------------- WebUSB ---------------- */
export function UsbPanel() {
  const [usb] = useState(() => (navigator as any).usb); // read once: the API object is a per-page singleton
  const [devices, setDevices] = useState<any[]>([]);
  const [sel, setSel] = useState<any | null>(null);
  useEffect(() => {
    if (!usb?.getDevices) return;
    const load = () => void usb.getDevices().then((l: any[]) => { setDevices(l); setSel((s: any) => (s && !l.includes(s) ? null : s)); }).catch(() => {});
    load(); usb.addEventListener?.("connect", load); usb.addEventListener?.("disconnect", load); // an unplugged device leaves the list
    return () => { usb.removeEventListener?.("connect", load); usb.removeEventListener?.("disconnect", load); };
  }, [usb]);
  if (!usb) return <Unsupported api="WebUSB" testId="usb-unsupported" detail="WebUSB works in Chrome and Edge on desktop and Android. Devices whose class the operating system claims (keyboards, storage, serial) are blocked by the browser and won't appear." />;
  const pick = async () => {
    try { const d = await usb.requestDevice({ filters: [] }); setDevices((l) => (l.includes(d) ? l : [...l, d])); setSel(d); }
    catch (e) { if (!cancelled(e)) toast.error((e as Error).message); }
  };
  return (
    <Card data-testid="usb-card">
      <CardHeader><CardTitle className="flex items-center gap-2"><Usb className="size-4" />USB devices (WebUSB)</CardTitle><Button size="sm" variant="primary" onClick={pick}>Choose a USB device…</Button></CardHeader>
      <CardBody className="space-y-3">
        {devices.length === 0 ? <p className="text-[13px] text-muted">No device chosen yet. The browser lists devices and you pick one; OmniForge sees nothing else.</p>
          : <div className="flex flex-wrap gap-2">{devices.map((d, i) => <Button key={i} size="xs" variant={d === sel ? "soft" : "ghost"} onClick={() => setSel(d)}>{d.productName || `${id4(d.vendorId)}:${id4(d.productId)}`}</Button>)}</div>}
        {sel && <UsbDescriptor d={sel} />}
      </CardBody>
    </Card>
  );
}

function UsbDescriptor({ d }: { d: any }) {
  return (
    <div className="space-y-3" data-testid="usb-descriptor">
      <div className="grid gap-x-6 sm:grid-cols-2">
        <Fact k="Product" v={d.productName || "—"} /><Fact k="Manufacturer" v={d.manufacturerName || usbVendorName(d.vendorId) || "—"} />
        <Fact k="Vendor ID" v={id4(d.vendorId)} /><Fact k="Product ID" v={id4(d.productId)} />
        <Fact k="Serial number" v={d.serialNumber || "—"} /><Fact k="USB version" v={`${d.usbVersionMajor}.${d.usbVersionMinor}${d.usbVersionSubminor ? `.${d.usbVersionSubminor}` : ""}`} />
        <Fact k="Device class" v={`${usbClassName(d.deviceClass)} (${d.deviceSubclass}/${d.deviceProtocol})`} /><Fact k="Device version" v={`${d.deviceVersionMajor}.${d.deviceVersionMinor}.${d.deviceVersionSubminor}`} />
      </div>
      {(d.configurations ?? []).map((c: any) => (
        <div key={c.configurationValue} className="rounded-lg border border-line p-3 text-[13px]">
          <div className="font-medium">Configuration {c.configurationValue}{c.configurationName ? ` · ${c.configurationName}` : ""}</div>
          <ul className="mt-1 space-y-1">{(c.interfaces ?? []).map((itf: any) => itf.alternates.map((a: any) => (
            <li key={`${itf.interfaceNumber}-${a.alternateSetting}`} className="text-muted">Interface {itf.interfaceNumber}.{a.alternateSetting}: <span className="text-fg">{usbClassName(a.interfaceClass)}</span> ({a.interfaceSubclass}/{a.interfaceProtocol}){a.interfaceName ? ` “${a.interfaceName}”` : ""}{itf.claimed ? " · claimed" : ""}
              <span className="ml-1 font-mono text-[11px]">{(a.endpoints ?? []).map((e: any) => `EP${e.endpointNumber} ${e.direction} ${e.type} ${e.packetSize}B`).join(" · ")}</span></li>
          )))}</ul>
        </div>
      ))}
    </div>
  );
}

/* ---------------- WebHID ---------------- */
export function HidPanel() {
  const [hid] = useState(() => (navigator as any).hid);
  const [devices, setDevices] = useState<any[]>([]);
  const [mon, setMon] = useState<any | null>(null);
  const [reports, setReports] = useState<{ t: number; id: number; bytes: Uint8Array }[]>([]);
  const handler = useRef<((e: any) => void) | null>(null);
  const gone = useGone();
  useEffect(() => { if (hid?.getDevices) void hid.getDevices().then(setDevices).catch(() => {}); }, [hid]);
  // leaving, or monitoring another device: stop listening and close this one, so other apps can have it. Unplugged: say so.
  useEffect(() => {
    if (!mon) return;
    const h = handler.current;
    const off = (e: any) => { if (e.device !== mon) return; setMon(null); setDevices((l) => l.filter((d) => d !== mon)); toast(`${mon.productName || "The HID device"} was disconnected.`); };
    hid.addEventListener?.("disconnect", off);
    return () => { hid.removeEventListener?.("disconnect", off); if (h) mon.removeEventListener("inputreport", h); void Promise.resolve(mon.close?.()).catch(() => {}); };
  }, [mon, hid]);
  if (!hid) return <Unsupported api="WebHID" testId="hid-unsupported" detail="WebHID works in Chrome and Edge on desktop. Keyboards and mice are hidden by the browser for safety; game controllers, macro pads, sensors and custom HID devices work. In this browser, test a game controller in the Gamepad section instead." />;
  const pick = async () => {
    try { const list = await hid.requestDevice({ filters: [] }); setDevices((l) => [...l, ...list.filter((d: any) => !l.includes(d))]); }
    catch (e) { if (!cancelled(e)) toast.error((e as Error).message); }
  };
  const monitor = async (d: any) => {
    if (mon === d) { setMon(null); return; }
    try {
      if (!d.opened) await d.open();
      if (gone.current) { void d.close?.(); return; }
      const h = (e: any) => setReports((r) => [{ t: Date.now(), id: e.reportId, bytes: new Uint8Array(bytesOf(e.data)) }, ...r].slice(0, 50));
      handler.current = h; d.addEventListener("inputreport", h); setMon(d); setReports([]);
    } catch (e) { toast.error(`Could not open ${d.productName || "the device"}: ${(e as Error).message}`); }
  };
  return (
    <Card data-testid="hid-card">
      <CardHeader><CardTitle className="flex items-center gap-2"><Keyboard className="size-4" />HID devices (WebHID)</CardTitle><Button size="sm" variant="primary" onClick={pick}>Choose a HID device…</Button></CardHeader>
      <CardBody className="space-y-3">
        {devices.length === 0 ? <p className="text-[13px] text-muted">No HID device chosen yet.</p> : <ul className="divide-y divide-line rounded-lg border border-line">{devices.map((d, i) => (
          <li key={i} className="flex flex-wrap items-center gap-2 px-3 py-2 text-[13px]"><span className="font-medium">{d.productName || "HID device"}</span><span className="font-mono text-xs text-muted">{id4(d.vendorId)}:{id4(d.productId)}</span><span className="text-xs text-faint">{(d.collections ?? []).map((c: any) => `usage page 0x${hexByte(c.usagePage, 4)}/0x${hexByte(c.usage, 2)}`).join(", ")}</span><Button size="xs" className="ml-auto" variant={mon === d ? "soft" : "secondary"} onClick={() => monitor(d)}>{mon === d ? "Stop monitoring" : "Monitor input reports"}</Button></li>
        ))}</ul>}
        {mon && <div><div className="mb-1 text-xs text-muted">Input reports from {mon.productName || "device"} (newest first, last 50)</div><pre data-testid="hid-reports" className="max-h-56 overflow-auto rounded-lg border border-line bg-bg p-2 font-mono text-[11px]">{reports.length ? reports.map((r) => `#${r.id}  ${Array.from(r.bytes, (b) => hexByte(b)).join(" ")}`).join("\n") : "Waiting for input… press a button or move a control."}</pre></div>}
      </CardBody>
    </Card>
  );
}

/* ---------------- Web Bluetooth ---------------- */
const KNOWN_SERVICES = ["generic_access", "device_information", "battery_service", "heart_rate", "environmental_sensing", "human_interface_device", "cycling_speed_and_cadence", "running_speed_and_cadence", "health_thermometer", "current_time", "tx_power", "immediate_alert", "link_loss", "user_data", "weight_scale", "glucose", "blood_pressure", "fitness_machine"];
interface Char { uuid: string; props: string[]; c: any; value?: Uint8Array; notifying?: boolean }
interface Svc { uuid: string; chars: Char[] }

export function BluetoothPanel() {
  const [bt] = useState(() => (navigator as any).bluetooth);
  const [avail, setAvail] = useState<boolean | null>(null);
  const [extra, setExtra] = useState("");
  const [dev, setDev] = useState<any | null>(null);
  const [svcs, setSvcs] = useState<Svc[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (bt?.getAvailability) void bt.getAvailability().then(setAvail).catch(() => setAvail(null)); }, [bt]);
  const [linked, setLinked] = useState(false);
  const gone = useGone();
  useEffect(() => {
    if (!dev) return;
    const off = () => { setLinked(false); setSvcs((l) => l.map((s) => ({ ...s, chars: s.chars.map((c) => ({ ...c, notifying: false })) }))); };
    dev.addEventListener?.("gattserverdisconnected", off);
    return () => { dev.removeEventListener?.("gattserverdisconnected", off); try { dev.gatt?.disconnect(); } catch { /* gone */ } };
  }, [dev]);
  if (!bt) return <Unsupported api="Web Bluetooth" testId="bluetooth-unsupported" detail="Web Bluetooth works in Chrome and Edge on desktop and Android (Bluetooth Low Energy / GATT only). The Mac app lists paired Bluetooth devices under Connected devices." />;
  const scan = async () => {
    const custom = extra.split(/[\s,]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);
    setBusy(true);
    try {
      const d = await bt.requestDevice({ acceptAllDevices: true, optionalServices: [...KNOWN_SERVICES, ...custom.map((u) => (/^[0-9a-f]{4}$/.test(u) ? parseInt(u, 16) : u))] });
      if (gone.current) return;
      setDev(d); setSvcs([]);
      const server = await d.gatt.connect();
      if (gone.current) { d.gatt.disconnect(); return; }
      setLinked(true);
      const list: Svc[] = [];
      for (const s of await server.getPrimaryServices()) {
        let chars: Char[] = [];
        try { chars = (await s.getCharacteristics()).map((c: any) => ({ uuid: c.uuid, c, props: Object.entries(c.properties ?? {}).filter(([, v]) => v === true).map(([k]) => k) })); } catch { /* service without readable characteristics */ }
        list.push({ uuid: s.uuid, chars });
      }
      setSvcs(list);
    } catch (e) { if (!cancelled(e) && !gone.current) toast.error((e as Error).message); } finally { setBusy(false); }
  };
  const update = (svc: string, uuid: string, patch: Partial<Char>) => setSvcs((l) => l.map((s) => (s.uuid !== svc ? s : { ...s, chars: s.chars.map((c) => (c.uuid === uuid ? { ...c, ...patch } : c)) })));
  const read = async (s: Svc, ch: Char) => { try { update(s.uuid, ch.uuid, { value: new Uint8Array(bytesOf(await ch.c.readValue())) }); } catch (e) { toast.error(`Read failed: ${(e as Error).message}`); } };
  const notify = async (s: Svc, ch: Char) => {
    try {
      if (ch.notifying) { await ch.c.stopNotifications(); update(s.uuid, ch.uuid, { notifying: false }); return; }
      ch.c.oncharacteristicvaluechanged = (e: any) => update(s.uuid, ch.uuid, { value: new Uint8Array(bytesOf(e.target.value)) }); // assigned, so Stop then Notify does not stack listeners
      await ch.c.startNotifications(); update(s.uuid, ch.uuid, { notifying: true });
    } catch (e) { toast.error(`Notifications failed: ${(e as Error).message}`); }
  };
  return (
    <Card data-testid="bluetooth-card">
      <CardHeader className="flex-wrap"><CardTitle className="flex items-center gap-2"><Bluetooth className="size-4" />Bluetooth LE (Web Bluetooth)</CardTitle>
        <div className="flex items-center gap-2">{avail === false && <Badge tone="warn">no Bluetooth adapter / off</Badge>}{dev && <Badge tone={linked ? "ok" : "neutral"} dot={linked}>{dev.name || dev.id}{linked ? "" : busy ? " · connecting" : " · disconnected"}</Badge>}<Button size="sm" variant="primary" loading={busy} onClick={scan}>Scan for a device…</Button></div></CardHeader>
      <CardBody className="space-y-3">
        <label className="block space-y-1"><span className="text-xs text-muted">Extra service UUIDs to explore (the browser only exposes services named before scanning; {KNOWN_SERVICES.length} standard ones are included)</span><Input aria-label="Extra service UUIDs" placeholder="e.g. 6e400001-b5a3-f393-e0a9-e50e24dcca9e or 181a" value={extra} onChange={(e) => setExtra(e.target.value)} /></label>
        {dev && svcs.length === 0 && !busy && <p className="text-[13px] text-muted">No accessible services. Add the device's service UUIDs above and scan again.</p>}
        {svcs.length > 0 && <ul className="space-y-2" data-testid="gatt-services">{svcs.map((s) => (
          <li key={s.uuid} className="rounded-lg border border-line p-3 text-[13px]"><div className="font-mono text-xs font-medium">Service {s.uuid}</div>
            <ul className="mt-1 space-y-1">{s.chars.map((ch) => (
              <li key={ch.uuid} className="flex flex-wrap items-center gap-2"><span className="font-mono text-[11px] text-muted">{ch.uuid}</span><span className="text-[11px] text-faint">{ch.props.join(", ")}</span>
                {ch.props.includes("read") && <Button size="xs" variant="ghost" onClick={() => read(s, ch)}>Read</Button>}
                {(ch.props.includes("notify") || ch.props.includes("indicate")) && <Button size="xs" variant={ch.notifying ? "soft" : "ghost"} onClick={() => notify(s, ch)}>{ch.notifying ? "Stop notify" : "Notify"}</Button>}
                {ch.value && <code className="text-[11px] [overflow-wrap:anywhere]" data-testid="gatt-value">{Array.from(ch.value, (b) => hexByte(b)).join(" ")} {/^[\x20-\x7e]*$/.test(new TextDecoder().decode(ch.value)) ? `“${new TextDecoder().decode(ch.value)}”` : ""}{ch.value.length === 1 ? ` (${ch.value[0]})` : ""}</code>}
              </li>
            ))}</ul></li>
        ))}</ul>}
      </CardBody>
    </Card>
  );
}

