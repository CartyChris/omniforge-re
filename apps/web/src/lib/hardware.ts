/** Browser device facts for the Hardware Lab. Every probe reports `supported: false` with a reason instead of guessing. */

export type Probe<T> = { supported: true; value: T } | { supported: false; reason: string };
const no = (reason = "not supported in this browser"): { supported: false; reason: string } => ({ supported: false, reason });
const yes = <T,>(value: T): Probe<T> => ({ supported: true, value });
type Nav = Navigator & Record<string, any>;
const nav = () => navigator as Nav;

export interface DeviceOverview {
  cores: Probe<number>;
  memory: Probe<number>;
  platform: Probe<{ platform: string; mobile?: boolean; architecture?: string; bitness?: string; model?: string; platformVersion?: string; brands?: string }>;
  storage: Probe<{ usage: number; quota: number; persisted?: boolean }>;
  network: Probe<{ online: boolean; effectiveType?: string; downlinkMbps?: number; rttMs?: number; saveData?: boolean; type?: string }>;
  battery: Probe<{ level: number; charging: boolean; chargingTime: number; dischargingTime: number }>;
  screen: Probe<{ width: number; height: number; availWidth: number; availHeight: number; dpr: number; colorDepth: number; orientation?: string; hdr: boolean; p3: boolean; touchPoints: number }>;
  codecs: Probe<{ name: string; decode: boolean | null; encode: boolean | null }[]>;
  webnn: Probe<{ context: string }>;
}

const CODECS: { name: string; video?: string; audio?: string }[] = [
  { name: "H.264 (AVC)", video: "avc1.42001f" }, { name: "H.265 (HEVC)", video: "hvc1.1.6.L93.B0" }, { name: "VP9", video: "vp09.00.10.08" }, { name: "AV1", video: "av01.0.04M.08" },
  { name: "Opus", audio: "opus" }, { name: "AAC", audio: "mp4a.40.2" },
];

async function codecs(): Promise<DeviceOverview["codecs"]> {
  const w = window as any;
  if (!w.VideoDecoder && !w.AudioDecoder) return no("WebCodecs is not supported in this browser");
  const out: { name: string; decode: boolean | null; encode: boolean | null }[] = [];
  for (const c of CODECS) {
    const q = async (cls: any, cfg: object) => { if (!cls?.isConfigSupported) return null; try { return !!(await cls.isConfigSupported(cfg)).supported; } catch { return false; } };
    if (c.video) out.push({ name: c.name, decode: await q(w.VideoDecoder, { codec: c.video }), encode: await q(w.VideoEncoder, { codec: c.video, width: 1280, height: 720, bitrate: 2_000_000, framerate: 30 }) });
    else out.push({ name: c.name, decode: await q(w.AudioDecoder, { codec: c.audio, sampleRate: 48000, numberOfChannels: 2 }), encode: await q(w.AudioEncoder, { codec: c.audio, sampleRate: 48000, numberOfChannels: 2, bitrate: 128000 }) });
  }
  return yes(out);
}

export async function collectOverview(): Promise<DeviceOverview> {
  const n = nav();
  const platform = async (): Promise<DeviceOverview["platform"]> => {
    const ua = n.userAgentData;
    if (ua?.getHighEntropyValues) {
      try { const h = await ua.getHighEntropyValues(["architecture", "bitness", "model", "platformVersion"]); return yes({ platform: ua.platform, mobile: ua.mobile, architecture: h.architecture, bitness: h.bitness, model: h.model || undefined, platformVersion: h.platformVersion, brands: (ua.brands ?? []).filter((b: any) => !/not.?a.?brand/i.test(b.brand)).map((b: any) => `${b.brand} ${b.version}`).join(", ") }); }
      catch { return yes({ platform: ua.platform, mobile: ua.mobile }); }
    }
    return n.platform ? yes({ platform: n.platform }) : no("the browser does not report its platform");
  };
  const storage = async (): Promise<DeviceOverview["storage"]> => {
    if (!n.storage?.estimate) return no("the Storage API is not supported in this browser");
    try { const e = await n.storage.estimate(); const persisted = n.storage.persisted ? await n.storage.persisted() : undefined; return yes({ usage: e.usage ?? 0, quota: e.quota ?? 0, persisted }); } catch (e) { return no((e as Error).message); }
  };
  const battery = async (): Promise<DeviceOverview["battery"]> => {
    if (!n.getBattery) return no("the Battery Status API is not supported in this browser");
    try { const b = await n.getBattery(); return yes({ level: b.level, charging: b.charging, chargingTime: b.chargingTime, dischargingTime: b.dischargingTime }); } catch (e) { return no((e as Error).message); }
  };
  const webnn = async (): Promise<DeviceOverview["webnn"]> => {
    if (!n.ml?.createContext) return no("WebNN is not supported in this browser");
    try { const ctx = await n.ml.createContext(); return yes({ context: ctx ? "context created" : "no context" }); } catch (e) { return no(`WebNN is present but createContext failed: ${(e as Error).message}`); }
  };
  const c = n.connection;
  const [pl, st, bt, cd, nn] = await Promise.all([platform(), storage(), battery(), codecs(), webnn()]);
  return {
    cores: typeof n.hardwareConcurrency === "number" ? yes(n.hardwareConcurrency) : no(),
    memory: typeof n.deviceMemory === "number" ? yes(n.deviceMemory) : no("navigator.deviceMemory is not supported in this browser"),
    platform: pl, storage: st, battery: bt, codecs: cd, webnn: nn,
    network: yes({ online: n.onLine, ...(c ? { effectiveType: c.effectiveType, downlinkMbps: c.downlink, rttMs: c.rtt, saveData: c.saveData, type: c.type } : {}) }),
    screen: yes({ width: screen.width, height: screen.height, availWidth: screen.availWidth, availHeight: screen.availHeight, dpr: window.devicePixelRatio, colorDepth: screen.colorDepth, orientation: screen.orientation?.type, hdr: matchMedia("(dynamic-range: high)").matches, p3: matchMedia("(color-gamut: p3)").matches, touchPoints: n.maxTouchPoints ?? 0 }),
  };
}

/** Which device APIs exist (for the picker cards). Presence only; permission is asked per use. */
export const apiPresence = () => {
  const n = nav(); const w = window as any;
  return {
    serial: !!n.serial, usb: !!n.usb, hid: !!n.hid, bluetooth: !!n.bluetooth, midi: !!n.requestMIDIAccess, gamepad: !!n.getGamepads,
    media: !!n.mediaDevices?.getUserMedia, display: !!n.mediaDevices?.getDisplayMedia,
    sensors: { Accelerometer: !!w.Accelerometer, Gyroscope: !!w.Gyroscope, Magnetometer: !!w.Magnetometer, AmbientLightSensor: !!w.AmbientLightSensor, LinearAccelerationSensor: !!w.LinearAccelerationSensor, GravitySensor: !!w.GravitySensor },
    secure: window.isSecureContext,
  };
};

