import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Activity, Camera, Gamepad2, Mic, MonitorUp, Piano, Square, Vibrate } from "lucide-react";
import { hexByte } from "@omniforge/core";
import { Badge, Button, Card, CardBody, CardHeader, CardTitle } from "@/components/ui/primitives";
import { Fact, Meter, Unsupported } from "./common";

/* ---------------- Gamepad ---------------- */
interface PadState { index: number; id: string; mapping: string; axes: number[]; buttons: { pressed: boolean; value: number }[]; rumble: boolean }
export function GamepadPanel() {
  const supported = typeof navigator.getGamepads === "function";
  const [pads, setPads] = useState<PadState[]>([]);
  useEffect(() => {
    if (!supported) return;
    let raf = 0;
    const tick = () => {
      const list = Array.from(navigator.getGamepads?.() ?? []).filter(Boolean) as Gamepad[];
      setPads(list.map((g) => ({ index: g.index, id: g.id, mapping: g.mapping || "non-standard", axes: [...g.axes], buttons: g.buttons.map((b) => ({ pressed: b.pressed, value: b.value })), rumble: !!(g as any).vibrationActuator })));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [supported]);
  if (!supported) return <Unsupported api="Gamepad API" testId="gamepad-unsupported" />;
  const rumble = async (i: number) => {
    const g = navigator.getGamepads()[i] as any;
    try { await g?.vibrationActuator?.playEffect?.("dual-rumble", { duration: 400, strongMagnitude: 1, weakMagnitude: 0.6 }); } catch (e) { toast.error(`Vibration failed: ${(e as Error).message}`); }
  };
  return (
    <Card data-testid="gamepad-card">
      <CardHeader><CardTitle className="flex items-center gap-2"><Gamepad2 className="size-4" />Gamepad tester</CardTitle><Badge>{pads.length} connected</Badge></CardHeader>
      <CardBody className="space-y-4">
        {pads.length === 0 && <p className="text-[13px] text-muted">Connect a controller and press any button — browsers only reveal a gamepad after it has been used on this page.</p>}
        {pads.map((p) => (
          <div key={p.index} className="space-y-2" data-testid="gamepad">
            <div className="flex flex-wrap items-center gap-2 text-[13px]"><span className="font-medium">#{p.index} {p.id}</span><Badge>{p.mapping}</Badge>{p.rumble ? <Button size="xs" variant="secondary" icon={<Vibrate className="size-3.5" />} onClick={() => rumble(p.index)}>Vibrate</Button> : <span className="text-xs text-faint">no vibration actuator</span>}</div>
            <div className="grid gap-2 sm:grid-cols-2">{p.axes.map((a, i) => <div key={i} className="flex items-center gap-2 text-xs"><span className="w-12 shrink-0 text-muted">Axis {i}</span><Meter signed value={a} label={`Axis ${i}`} /><span className="w-12 text-right tabular-nums">{a.toFixed(2)}</span></div>)}</div>
            <div className="flex flex-wrap gap-1">{p.buttons.map((b, i) => <span key={i} data-pressed={b.pressed} className={`grid size-8 place-items-center rounded-md border text-[11px] tabular-nums ${b.pressed ? "border-accent bg-accent text-accent-fg" : "border-line text-muted"}`} title={`value ${b.value.toFixed(2)}`}>{i}</span>)}</div>
          </div>
        ))}
      </CardBody>
    </Card>
  );
}

/* ---------------- Web MIDI ---------------- */
const NOTE = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
export function describeMidi(d: Uint8Array): string {
  const [s = 0, a = 0, b = 0] = d; const ch = (s & 0x0f) + 1;
  switch (s & 0xf0) {
    case 0x90: return b ? `Note on  ch${ch} ${NOTE[a % 12]}${Math.floor(a / 12) - 1} vel ${b}` : `Note off ch${ch} ${NOTE[a % 12]}${Math.floor(a / 12) - 1}`;
    case 0x80: return `Note off ch${ch} ${NOTE[a % 12]}${Math.floor(a / 12) - 1}`;
    case 0xb0: return `CC ch${ch} #${a} = ${b}`;
    case 0xc0: return `Program ch${ch} ${a}`;
    case 0xe0: return `Pitch bend ch${ch} ${((b << 7) | a) - 8192}`;
    case 0xd0: return `Aftertouch ch${ch} ${a}`;
    default: return s === 0xf8 ? "Clock" : s === 0xfe ? "Active sensing" : "System";
  }
}
export function MidiPanel() {
  const supported = typeof (navigator as any).requestMIDIAccess === "function";
  const [access, setAccess] = useState<any | null>(null);
  const [, bump] = useState(0);
  const [log, setLog] = useState<string[]>([]);
  useEffect(() => {
    if (!access) return;
    const attach = () => { for (const i of access.inputs.values()) i.onmidimessage = (e: any) => { const d = new Uint8Array(e.data); if (d[0] === 0xf8 || d[0] === 0xfe) return; setLog((l) => [`${i.name}: ${Array.from(d, (x) => hexByte(x)).join(" ")}  ${describeMidi(d)}`, ...l].slice(0, 80)); }; bump((n) => n + 1); };
    attach(); access.onstatechange = attach;
    return () => { access.onstatechange = null; for (const i of access.inputs.values()) i.onmidimessage = null; };
  }, [access]);
  if (!supported) return <Unsupported api="Web MIDI" testId="midi-unsupported" detail="Web MIDI works in Chrome, Edge, Firefox and Opera." />;
  const enable = async () => { try { setAccess(await (navigator as any).requestMIDIAccess({ sysex: false })); } catch (e) { toast.error(`MIDI access was refused: ${(e as Error).message}`); } };
  const testNote = (o: any) => { o.send([0x90, 60, 100]); o.send([0x80, 60, 0], performance.now() + 400); toast.success(`Sent middle C to ${o.name}`); };
  const ins = access ? [...access.inputs.values()] : []; const outs = access ? [...access.outputs.values()] : [];
  return (
    <Card data-testid="midi-card">
      <CardHeader><CardTitle className="flex items-center gap-2"><Piano className="size-4" />MIDI monitor</CardTitle>{!access ? <Button size="sm" variant="primary" onClick={enable}>Enable MIDI</Button> : <Badge tone="ok">{ins.length} in · {outs.length} out</Badge>}</CardHeader>
      {access && <CardBody className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2 text-[13px]">
          <div><div className="mb-1 text-xs text-muted">Inputs</div>{ins.length ? ins.map((i: any) => <div key={i.id}>{i.name} <span className="text-xs text-faint">{i.manufacturer}</span></div>) : <span className="text-muted">none</span>}</div>
          <div><div className="mb-1 text-xs text-muted">Outputs</div>{outs.length ? outs.map((o: any) => <div key={o.id} className="flex items-center gap-2">{o.name}<Button size="xs" variant="ghost" onClick={() => testNote(o)}>Send test note</Button></div>) : <span className="text-muted">none</span>}</div>
        </div>
        <pre data-testid="midi-log" className="max-h-48 overflow-auto rounded-lg border border-line bg-bg p-2 font-mono text-[11px]">{log.length ? log.join("\n") : "Play something on a connected MIDI device…"}</pre>
      </CardBody>}
    </Card>
  );
}

/* ---------------- Camera / microphone / screen ---------------- */
const stopTracks = (s: MediaStream | null) => s?.getTracks().forEach((t) => t.stop());
/** Effect body for a live stream: `ended` when a track ends on its own; the cleanup stops every track. */
export function holdStream(s: MediaStream | null, ended: () => void): (() => void) | undefined {
  if (!s) return;
  const tracks = s.getTracks(); for (const t of tracks) t.addEventListener("ended", ended);
  return () => { for (const t of tracks) { t.removeEventListener("ended", ended); t.stop(); } };
}
export function MediaPanel() {
  const md = navigator.mediaDevices;
  const video = useRef<HTMLVideoElement>(null); const screenV = useRef<HTMLVideoElement>(null);
  const [cam, setCam] = useState<MediaStream | null>(null); const [mic, setMic] = useState<MediaStream | null>(null); const [scr, setScr] = useState<MediaStream | null>(null);
  const [level, setLevel] = useState(0); const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [camInfo, setCamInfo] = useState<string>(""); const [scrInfo, setScrInfo] = useState<string>("");
  const policyBlocked = (f: string) => { const fp = (document as any).featurePolicy ?? (document as any).permissionsPolicy; try { return fp?.allowsFeature ? !fp.allowsFeature(f) : false; } catch { return false; } };
  useEffect(() => { void md?.enumerateDevices?.().then(setDevices).catch(() => {}); }, [md, cam, mic]);
  useEffect(() => { if (video.current) video.current.srcObject = cam; }, [cam]);
  useEffect(() => { if (screenV.current) screenV.current.srcObject = scr; }, [scr]);
  useEffect(() => {
    if (!mic) return;
    const ctx = new AudioContext(); const an = ctx.createAnalyser(); an.fftSize = 1024; ctx.createMediaStreamSource(mic).connect(an);
    const buf = new Float32Array(an.fftSize); let raf = 0;
    const tick = () => { an.getFloatTimeDomainData(buf); let s = 0; for (const x of buf) s += x * x; setLevel(Math.min(1, Math.sqrt(s / buf.length) * 4)); raf = requestAnimationFrame(tick); };
    tick();
    return () => { cancelAnimationFrame(raf); void ctx.close(); };
  }, [mic]);
  // one effect per stream: starting the microphone must not stop a running camera. A track that ends by itself (unplugged, access taken back) clears its card.
  const gone = useRef(false);
  useEffect(() => { gone.current = false; return () => { gone.current = true; }; }, []);
  useEffect(() => holdStream(cam, () => { setCam(null); toast("The camera stopped: it was unplugged or its permission was taken back."); }), [cam]);
  useEffect(() => holdStream(mic, () => { setMic(null); toast("The microphone stopped: it was unplugged or its permission was taken back."); }), [mic]);
  useEffect(() => holdStream(scr, () => setScr(null)), [scr]);
  if (!md?.getUserMedia) return <Unsupported api="Camera & microphone (getUserMedia)" testId="media-unsupported" detail="Needs a secure (https) page in a browser with media capture." />;
  const stop = (s: MediaStream | null, set: (v: null) => void) => { stopTracks(s); set(null); };
  const get = async (kind: "camera" | "microphone") => {
    if (policyBlocked(kind)) return toast.error(`This site's Permissions-Policy blocks the ${kind}.`);
    try {
      const s = await md.getUserMedia(kind === "camera" ? { video: true } : { audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
      if (gone.current) return stopTracks(s); // allowed after the page was left: do not keep the device on
      if (kind === "camera") { const st = s.getVideoTracks()[0]?.getSettings(); setCamInfo(st ? `${st.width}×${st.height} @ ${Math.round(st.frameRate ?? 0)} fps` : ""); setCam(s); } else setMic(s);
    } catch (e) { toast.error(`${kind === "camera" ? "Camera" : "Microphone"}: ${(e as Error).name === "NotAllowedError" ? "permission denied" : (e as Error).message}`); }
  };
  const share = async () => {
    if (!md.getDisplayMedia) return;
    try { const s = await md.getDisplayMedia({ video: true, audio: false }); if (gone.current) return stopTracks(s); const st = s.getVideoTracks()[0]?.getSettings(); setScrInfo(st ? `${st.width}×${st.height}${(st as any).displaySurface ? ` · ${(st as any).displaySurface}` : ""}` : ""); setScr(s); }
    catch (e) { if ((e as Error).name !== "NotAllowedError") toast.error((e as Error).message); }
  };
  const cams = devices.filter((d) => d.kind === "videoinput").length, mics = devices.filter((d) => d.kind === "audioinput").length, spk = devices.filter((d) => d.kind === "audiooutput").length;
  return (
    <div className="grid gap-4 lg:grid-cols-2" data-testid="media-card">
      <Card>
        <CardHeader><CardTitle className="flex items-center gap-2"><Camera className="size-4" />Camera</CardTitle>{cam ? <Button size="sm" variant="secondary" icon={<Square className="size-3.5" />} onClick={() => stop(cam, setCam)}>Stop</Button> : <Button size="sm" variant="primary" onClick={() => get("camera")}>Test camera</Button>}</CardHeader>
        <CardBody className="space-y-2"><video ref={video} autoPlay playsInline muted className="aspect-video w-full rounded-lg border border-line bg-black" aria-label="Camera preview" /><p className="text-xs text-muted">{cam ? camInfo : `${cams} camera(s) found. Nothing is recorded or sent.`}</p></CardBody>
      </Card>
      <Card>
        <CardHeader><CardTitle className="flex items-center gap-2"><Mic className="size-4" />Microphone</CardTitle>{mic ? <Button size="sm" variant="secondary" icon={<Square className="size-3.5" />} onClick={() => stop(mic, setMic)}>Stop</Button> : <Button size="sm" variant="primary" onClick={() => get("microphone")}>Test microphone</Button>}</CardHeader>
        <CardBody className="space-y-2"><Meter value={mic ? level : 0} label="Microphone level" /><p className="text-xs text-muted">{mic ? `${mic.getAudioTracks()[0]?.label || "microphone"} — speak to see the level` : `${mics} microphone(s), ${spk} output(s) found.`}</p></CardBody>
      </Card>
      <Card className="lg:col-span-2">
        <CardHeader><CardTitle className="flex items-center gap-2"><MonitorUp className="size-4" />Screen capture</CardTitle>{!md.getDisplayMedia ? <Badge>not supported in this browser</Badge> : scr ? <Button size="sm" variant="secondary" icon={<Square className="size-3.5" />} onClick={() => stop(scr, setScr)}>Stop</Button> : <Button size="sm" variant="primary" onClick={share}>Share a screen or window</Button>}</CardHeader>
        {scr && <CardBody className="space-y-2"><video ref={screenV} autoPlay playsInline muted className="max-h-80 w-full rounded-lg border border-line bg-black object-contain" aria-label="Screen capture preview" /><p className="text-xs text-muted">{scrInfo}</p></CardBody>}
      </Card>
    </div>
  );
}

/* ---------------- Generic Sensors ---------------- */
const SENSORS = ["Accelerometer", "LinearAccelerationSensor", "GravitySensor", "Gyroscope", "Magnetometer", "AmbientLightSensor"] as const;
export function SensorsPanel() {
  const w = window as any;
  const avail = SENSORS.filter((s) => typeof w[s] === "function");
  const [read, setRead] = useState<Record<string, string>>({});
  const [on, setOn] = useState<Record<string, "live" | "ended">>({});
  const live = useRef(new Map<string, any>()); // at most one running sensor per type
  const stop = (name: string) => { const s = live.current.get(name); live.current.delete(name); try { s?.stop(); } catch { /* stopped */ } setOn((o) => (o[name] ? { ...o, [name]: "ended" } : o)); };
  useEffect(() => { const m = live.current; return () => { for (const s of m.values()) { try { s.stop(); } catch { /* stopped */ } } m.clear(); }; }, []);
  if (!avail.length) return <Unsupported api="Generic Sensor API" testId="sensors-unsupported" detail="Motion and light sensors are exposed by Chrome on Android and some laptops with sensors." />;
  const start = (name: string) => {
    stop(name);
    try {
      const s = new w[name]({ frequency: 10 });
      s.onreading = () => setRead((r) => ({ ...r, [name]: name === "AmbientLightSensor" ? `${s.illuminance?.toFixed(0)} lux` : `x ${s.x?.toFixed(2)}  y ${s.y?.toFixed(2)}  z ${s.z?.toFixed(2)}` }));
      s.onerror = (e: any) => { setRead((r) => ({ ...r, [name]: `error: ${e.error?.name === "NotReadableError" ? "no such sensor on this device" : e.error?.message ?? "failed"}` })); stop(name); };
      live.current.set(name, s); s.start(); setOn((o) => ({ ...o, [name]: "live" }));
    } catch (e) { setRead((r) => ({ ...r, [name]: `error: ${(e as Error).message}` })); }
  };
  return (
    <Card data-testid="sensors-card">
      <CardHeader><CardTitle className="flex items-center gap-2"><Activity className="size-4" />Sensors</CardTitle></CardHeader>
      <CardBody>{avail.map((n) => <div key={n} className="flex flex-wrap items-center gap-2 py-1"><Fact k={n} v={read[n] ?? "—"} className="min-w-0 flex-1 basis-full sm:basis-0" />{on[n] && <Badge tone={on[n] === "live" ? "ok" : "neutral"} dot={on[n] === "live"}>{on[n] === "live" ? "live" : "ended"}</Badge>}{on[n] === "live" ? <Button size="xs" variant="ghost" aria-label={`Stop ${n}`} onClick={() => stop(n)}>Stop</Button> : <Button size="xs" variant="ghost" aria-label={`Read ${n}`} onClick={() => start(n)}>Read</Button>}</div>)}
        <p className="mt-1 text-xs text-faint">{SENSORS.length - avail.length} other sensor type(s) are not supported in this browser.</p></CardBody>
    </Card>
  );
}
