/**
 * Hardware facts of the machine the desktop engine runs on, as returned by `GET /bridge/system/hardware`.
 * The engine runs real commands (macOS: sysctl, sw_vers, system_profiler, df, pmset; Linux: /proc, /etc/os-release, df, lspci,
 * nvidia-smi, /sys/class/power_supply) and hands their output to these PURE parsers, so every parser is tested against captured output.
 */

export interface HardwareGpu {
  name: string;
  vendor: "apple" | "nvidia" | "amd" | "intel" | "virtual" | "other";
  /** Dedicated video memory. Absent on Apple Silicon (unified memory) and when the OS does not report it. */
  vramBytes?: number;
  /** macOS only: the GPU supports Metal. */
  metal?: boolean;
  /** Apple Silicon: GPU core count, when reported. */
  cores?: number;
  /** The GPU shares system memory (Apple Silicon, most integrated GPUs). */
  unifiedMemory?: boolean;
}
export interface HardwareDisk { mount: string; totalBytes: number; freeBytes: number; device?: string }
export interface HardwareBattery { percent: number; charging: boolean; source: "ac" | "battery" | "unknown" }
export interface HardwareOllama { installed: boolean; running: boolean; url: string; models: { name: string; sizeBytes: number }[]; error?: string }

export interface HardwareInfo {
  /** Human-readable OS name and version, e.g. "macOS 14.5" or "Ubuntu 24.04.5 LTS". */
  os: string;
  platform: string;
  kernel?: string;
  /** Native CPU architecture ("arm64" | "x64" …) — an x64 engine running under Rosetta still reports arm64. */
  arch: string;
  cpu: { model: string; cores: number; threads: number };
  memoryBytes: number;
  gpus: HardwareGpu[];
  disks: HardwareDisk[];
  battery?: HardwareBattery;
  appleSilicon: boolean;
  ollama?: HardwareOllama;
  /** Which commands answered and which did not (shown so a missing value is explained, never invented). */
  sources: { command: string; ok: boolean; note?: string }[];
}

const num = (s: string | undefined) => { const t = String(s ?? "").trim(); if (!t) return undefined; const n = Number(t); return Number.isFinite(n) ? n : undefined; };

/* ------------------------------ macOS ------------------------------ */

/** `sysctl machdep.cpu.brand_string hw.physicalcpu hw.logicalcpu hw.memsize hw.optional.arm64` → key/value map ("key: value" lines). */
export function parseSysctl(out: string): Record<string, string> {
  const m: Record<string, string> = {};
  for (const l of out.split("\n")) { const i = l.indexOf(":"); if (i > 0) m[l.slice(0, i).trim()] = l.slice(i + 1).trim(); }
  return m;
}

export function cpuFromSysctl(kv: Record<string, string>): { model: string; cores: number; threads: number } {
  return { model: kv["machdep.cpu.brand_string"] ?? "Unknown CPU", cores: num(kv["hw.physicalcpu"]) ?? 0, threads: num(kv["hw.logicalcpu"]) ?? num(kv["hw.physicalcpu"]) ?? 0 };
}

/** "8 GB", "1536 MB", "4096 MB" → bytes (system_profiler uses binary units). */
export function parseSizeText(s: string | undefined): number | undefined {
  const m = /([\d.]+)\s*(KB|MB|GB|TB)\b/i.exec(String(s ?? "")); if (!m) return undefined;
  const mul = { KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3, TB: 1024 ** 4 }[m[2]!.toUpperCase() as "KB" | "MB" | "GB" | "TB"];
  return Math.round(Number(m[1]) * mul);
}

const vendorOf = (s: string): HardwareGpu["vendor"] => {
  const t = s.toLowerCase();
  if (/apple/.test(t)) return "apple";
  if (/nvidia|geforce|quadro|tesla|rtx/.test(t)) return "nvidia";
  if (/\bamd\b|ati\b|radeon|advanced micro devices|0x1002/.test(t)) return "amd";
  if (/intel/.test(t)) return "intel";
  if (/virtio|vmware|virtualbox|qxl|cirrus|bochs|red hat|parallels|hyper-v|microsoft basic/.test(t)) return "virtual";
  return "other";
};

/** `system_profiler SPDisplaysDataType -json` → GPUs. */
export function parseSystemProfilerDisplays(json: string): HardwareGpu[] {
  let j: any; try { j = JSON.parse(json); } catch { return []; }
  const list: any[] = Array.isArray(j?.SPDisplaysDataType) ? j.SPDisplaysDataType : [];
  return list.map((g): HardwareGpu => {
    const name = String(g.sppci_model ?? g._name ?? "GPU");
    const vendor = vendorOf(`${g.spdisplays_vendor ?? ""} ${name}`);
    const metalKey = g.spdisplays_mtlgpufamilysupport ?? g.spdisplays_metal ?? g.spdisplays_metalfamily;
    const vram = parseSizeText(g.spdisplays_vram ?? g["spdisplays_vram_shared"] ?? g.sppci_vram);
    const shared = !g.spdisplays_vram && (!!g.spdisplays_vram_shared || vendor === "apple");
    const cores = num(g.sppci_cores);
    return {
      name, vendor,
      ...(vram !== undefined && !shared ? { vramBytes: vram } : {}),
      metal: typeof metalKey === "string" ? !/unsupported/i.test(metalKey) : false,
      ...(cores ? { cores } : {}),
      ...(shared ? { unifiedMemory: true } : {}),
    };
  });
}

/** `sw_vers` → "macOS 14.5" (ProductName/ProductVersion lines). */
export function parseSwVers(out: string): string {
  const kv = parseSysctl(out);
  const name = kv.ProductName ?? "macOS"; const v = kv.ProductVersion;
  return v ? `${name === "Mac OS X" ? "macOS" : name} ${v}` : name;
}

/** `pmset -g batt` → battery (undefined on Macs without one). */
export function parsePmsetBatt(out: string): HardwareBattery | undefined {
  const m = /(\d{1,3})%;\s*([\w ]+?);/.exec(out); if (!m) return undefined;
  const state = m[2]!.toLowerCase();
  const source = /'AC Power'/.test(out) ? "ac" : /'Battery Power'/.test(out) ? "battery" : "unknown";
  return { percent: Number(m[1]), charging: state === "charging" || state === "finishing charge", source };
}

/* ------------------------------ Linux ------------------------------ */

/** /proc/cpuinfo → model, physical cores, hardware threads (x86 and ARM layouts). */
export function parseProcCpuinfo(text: string, lscpu?: string): { model: string; cores: number; threads: number } {
  const blocks = text.split(/\n\s*\n/).map((b) => Object.fromEntries(b.split("\n").map((l) => { const i = l.indexOf(":"); return i > 0 ? [l.slice(0, i).trim(), l.slice(i + 1).trim()] : ["", ""]; }).filter(([k]) => k))).filter((b) => b.processor !== undefined);
  const threads = blocks.length;
  const pairs = new Set(blocks.filter((b) => b["core id"] !== undefined).map((b) => `${b["physical id"] ?? 0}:${b["core id"]}`));
  const cores = pairs.size || threads;
  let model = blocks.find((b) => b["model name"])?.["model name"] ?? "";
  if (!model && lscpu) model = /^Model name:\s*(.+)$/m.exec(lscpu)?.[1]?.trim() ?? "";
  if (!model) model = /^Hardware\s*:\s*(.+)$/m.exec(text)?.[1]?.trim() ?? "Unknown CPU";
  return { model, cores, threads };
}

/** /proc/meminfo → MemTotal in bytes. */
export function parseProcMeminfo(text: string): number {
  const m = /^MemTotal:\s+(\d+)\s*kB/m.exec(text); return m ? Number(m[1]) * 1024 : 0;
}

/** /etc/os-release → PRETTY_NAME. */
export function parseOsRelease(text: string): string | undefined {
  const m = /^PRETTY_NAME=("?)(.*)\1$/m.exec(text); return m?.[2] || undefined;
}

/** `lspci` (default format) → display controllers. */
export function parseLspci(out: string): HardwareGpu[] {
  return out.split("\n").map((l) => /^\S+\s+(?:VGA compatible controller|3D controller|Display controller)(?: \[[0-9a-f]{4}\])?:\s*(.+?)(?:\s+\(rev [0-9a-f]+\))?$/i.exec(l)?.[1]).filter((x): x is string => !!x)
    .map((desc) => { const bracket = /\[([^\]]+)\]\s*$/.exec(desc)?.[1]; const vendor = vendorOf(desc); return { name: bracket && vendor !== "other" ? `${vendor === "nvidia" ? "NVIDIA " : vendor === "amd" ? "AMD " : ""}${bracket}`.trim() : desc, vendor }; });
}

/** `nvidia-smi --query-gpu=name,memory.total --format=csv,noheader,nounits` → GPUs (memory in MiB). */
export function parseNvidiaSmi(out: string): HardwareGpu[] {
  return out.split("\n").map((l) => l.trim()).filter(Boolean).map((l) => { const [name, mem] = l.split(",").map((x) => x.trim()); const mib = num(mem); return { name: name!, vendor: "nvidia" as const, ...(mib ? { vramBytes: mib * 1024 * 1024 } : {}) }; });
}

/** /sys/class/power_supply/BAT*: capacity + status files. */
export function parseLinuxBattery(capacity: string | undefined, status: string | undefined, acOnline?: string): HardwareBattery | undefined {
  const p = num(capacity); if (p === undefined) return undefined;
  const st = String(status ?? "").trim().toLowerCase();
  return { percent: p, charging: st === "charging", source: acOnline?.trim() === "1" ? "ac" : acOnline?.trim() === "0" ? "battery" : st === "discharging" ? "battery" : "unknown" };
}

/* ------------------------------ both ------------------------------ */

/** `df -kP` → real disks (pseudo and system-internal filesystems are left out). */
export function parseDf(out: string, platform: string): HardwareDisk[] {
  const rows = out.split("\n").slice(1).map((l) => l.trim()).filter(Boolean).map((l) => {
    // the mount point is everything after the capacity column ("NN%"), so mounts with spaces survive
    const m = /^(.+?)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+%|-)\s+(\/.*)$/.exec(l); if (!m) return null;
    return { device: m[1]!, totalBytes: Number(m[2]) * 1024, freeBytes: Number(m[4]) * 1024, mount: m[6]! };
  }).filter((r): r is NonNullable<typeof r> => !!r);
  const out2 = rows.filter((r) => {
    if (!r.device.startsWith("/dev/") || r.totalBytes === 0) return false;
    if (platform === "darwin") return r.mount === "/" || r.mount === "/System/Volumes/Data" || r.mount.startsWith("/Volumes/");
    return !/^\/dev\/loop/.test(r.device) && !/^\/(?:boot|snap)(?:\/|$)/.test(r.mount);
  });
  // macOS: "/" (sealed system snapshot) and "/System/Volumes/Data" share one APFS container — report the free space once, as "/"
  if (platform === "darwin") { const data = out2.find((r) => r.mount === "/System/Volumes/Data"); const root = out2.find((r) => r.mount === "/"); if (data && root) { root.freeBytes = Math.min(root.freeBytes, data.freeBytes); root.totalBytes = Math.max(root.totalBytes, data.totalBytes); return out2.filter((r) => r !== data); } }
  return out2;
}

/** Ollama `GET /api/tags` body → models. */
export function parseOllamaTags(json: string): { name: string; sizeBytes: number }[] {
  let j: any; try { j = JSON.parse(json); } catch { return []; }
  return (Array.isArray(j?.models) ? j.models : []).map((m: any) => ({ name: String(m.name ?? m.model ?? ""), sizeBytes: Number(m.size) || 0 })).filter((m: { name: string }) => m.name);
}

/** Rough guide for local models: how much memory a model can use (unified memory counts on Apple Silicon). */
export function usableModelMemoryBytes(h: Pick<HardwareInfo, "appleSilicon" | "memoryBytes" | "gpus">): number {
  const vram = Math.max(0, ...h.gpus.map((g) => g.vramBytes ?? 0));
  // macOS lets the GPU wire roughly 2/3 (≤36 GB RAM) to 3/4 (more) of unified memory by default
  if (h.appleSilicon) return Math.round(h.memoryBytes * (h.memoryBytes > 36 * 1024 ** 3 ? 0.75 : 0.66));
  return vram || 0;
}
