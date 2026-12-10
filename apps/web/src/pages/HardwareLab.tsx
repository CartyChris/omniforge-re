import type { ReactNode } from "react";
import { useSearchParams } from "react-router";
import { Activity, Bluetooth, Cable, Camera, Cpu, Gamepad2, Gpu, Keyboard, Laptop, Piano, Plug, Usb } from "lucide-react";
import { apiPresence } from "@/lib/hardware";
import { SectionTitle } from "@/components/ui/primitives";
import { cn } from "@/lib/utils";
import { OverviewPanel } from "@/components/hardware/OverviewPanel";
import { ConnectedDevices } from "@/components/hardware/ConnectedDevices";
import { GpuPanel } from "@/components/hardware/GpuPanel";
import { MachinePanel } from "@/components/hardware/MachinePanel";
import { SerialPanel } from "@/components/hardware/SerialPanel";
import { BluetoothPanel, HidPanel, UsbPanel } from "@/components/hardware/DevicesPanel";
import { GamepadPanel, MediaPanel, MidiPanel, SensorsPanel } from "@/components/hardware/InputsPanel";

type Sec = "overview" | "devices" | "gpu" | "machine" | "serial" | "usb" | "hid" | "bluetooth" | "gamepad" | "midi" | "media" | "sensors";
const SECTIONS: { id: Sec; label: string; icon: ReactNode; avail?: (p: ReturnType<typeof apiPresence>) => boolean }[] = [
  { id: "overview", label: "Device overview", icon: <Cpu className="size-4" /> },
  { id: "devices", label: "Connected devices", icon: <Plug className="size-4" /> },
  { id: "gpu", label: "GPU & benchmark", icon: <Gpu className="size-4" /> },
  { id: "machine", label: "Machine & model fit", icon: <Laptop className="size-4" /> },
  { id: "serial", label: "Serial / ESP32", icon: <Cable className="size-4" />, avail: (p) => p.serial },
  { id: "usb", label: "USB", icon: <Usb className="size-4" />, avail: (p) => p.usb },
  { id: "hid", label: "HID", icon: <Keyboard className="size-4" />, avail: (p) => p.hid },
  { id: "bluetooth", label: "Bluetooth", icon: <Bluetooth className="size-4" />, avail: (p) => p.bluetooth },
  { id: "gamepad", label: "Gamepad", icon: <Gamepad2 className="size-4" />, avail: (p) => p.gamepad },
  { id: "midi", label: "MIDI", icon: <Piano className="size-4" />, avail: (p) => p.midi },
  { id: "media", label: "Camera, mic & screen", icon: <Camera className="size-4" />, avail: (p) => p.media },
  { id: "sensors", label: "Sensors", icon: <Activity className="size-4" />, avail: (p) => Object.values(p.sensors).some(Boolean) },
];

export default function HardwareLab() {
  const [params, setParams] = useSearchParams();
  const sec = (SECTIONS.find((s) => s.id === params.get("s"))?.id ?? "overview") as Sec;
  const presence = apiPresence();
  const meta = SECTIONS.find((s) => s.id === sec)!;
  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-4 p-4 sm:p-6">
      <SectionTitle title="Hardware Lab" sub="What this device can do: CPU, memory, GPU compute, codecs — and sense the phones, cameras, TVs and USB/USB-C devices you allow, and talk to boards, controllers and peripherals over Web Serial, USB, HID, Bluetooth, MIDI and more. Everything runs locally; the browser asks before any device is shared." />
      <div className="grid gap-4 md:grid-cols-[13rem_1fr]">
        <nav aria-label="Hardware sections" className="flex gap-1 overflow-x-auto md:flex-col md:overflow-visible [scrollbar-width:none]">
          {SECTIONS.map((s) => { const off = s.avail ? !s.avail(presence) : false; return (
            <button key={s.id} type="button" aria-current={s.id === sec ? "page" : undefined} onClick={() => setParams({ s: s.id }, { replace: true })} title={off ? "Not supported in this browser" : undefined}
              className={cn("flex shrink-0 items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm transition", s.id === sec ? "bg-accent-soft font-medium text-fg" : "text-muted hover:bg-elevated hover:text-fg")}>
              {s.icon}<span>{s.label}</span>{off && <span className="ml-auto hidden text-[10px] uppercase tracking-wide text-faint md:inline">n/a</span>}
            </button>); })}
        </nav>
        <section aria-labelledby="hw-section-title" className="min-w-0 space-y-3">
          <h2 id="hw-section-title" className="sr-only">{meta.label}</h2>
          {sec === "overview" && <OverviewPanel />}
          {sec === "devices" && <ConnectedDevices />}
          {sec === "gpu" && <GpuPanel />}
          {sec === "machine" && <MachinePanel />}
          {sec === "serial" && <SerialPanel />}
          {sec === "usb" && <UsbPanel />}
          {sec === "hid" && <HidPanel />}
          {sec === "bluetooth" && <BluetoothPanel />}
          {sec === "gamepad" && <GamepadPanel />}
          {sec === "midi" && <MidiPanel />}
          {sec === "media" && <MediaPanel />}
          {sec === "sensors" && <SensorsPanel />}
        </section>
      </div>
    </div>
  );
}
