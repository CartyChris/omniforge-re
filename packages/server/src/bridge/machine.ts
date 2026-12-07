/**
 * Machine power for the desktop engine: hardware facts, API keys from the user's login shell, and disposable Linux containers.
 * Commands are real; parsing is done by the pure, tested functions in @omniforge/core (machine/*).
 */
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import {
  CONTAINER_INSTALL_HELP, CONTAINER_PRESETS, LOGIN_ENV_COMMAND, buildArgs, containerExecArgs, containerListArgs, containerRunArgs, containerStopArgs, cpuFromSysctl, dockerFlavor, envKeyStatuses,
  imageListArgs, parseContainers, parseDf, parseImages, parseLinuxBattery, parseLoginEnv, parseLspci, parseNvidiaSmi, parseOllamaTags, parseOsRelease, parsePmsetBatt, parseProcCpuinfo,
  parseProcMeminfo, parseSwVers, parseSysctl, parseSystemProfilerDisplays, type ContainerEngineId, type ContainerRuntime, type EnvKeyStatus, type HardwareInfo,
} from "@omniforge/core";
import { exec, which } from "./detect.js";
import { augmentedPath } from "./jobs.js";
import { terminalEnv, userShell } from "./pty.js";

/* ------------------------------ hardware ------------------------------ */

const read = (p: string) => { try { return fs.readFileSync(p, "utf8"); } catch { return undefined; } };

export async function gatherHardware(o: { ollamaUrl?: string; fetch?: typeof fetch } = {}): Promise<HardwareInfo> {
  const sources: HardwareInfo["sources"] = [];
  const run = async (cmd: string, args: string[], timeoutMs = 8000) => { const bin = which(cmd); if (!bin) { sources.push({ command: cmd, ok: false, note: "not installed" }); return null; } const r = await exec(bin, args, { timeoutMs }); sources.push({ command: [cmd, ...args].join(" "), ok: r.code === 0 }); return r; };
  const platform = process.platform;
  let info: HardwareInfo;
  if (platform === "darwin") {
    const [sc, sw, sp, df, batt] = await Promise.all([run("sysctl", ["machdep.cpu.brand_string", "hw.physicalcpu", "hw.logicalcpu", "hw.memsize", "hw.optional.arm64", "sysctl.proc_translated"]), run("sw_vers", []), run("system_profiler", ["SPDisplaysDataType", "-json"], 20_000), run("df", ["-kP"]), run("pmset", ["-g", "batt"])]);
    const kv = parseSysctl(sc?.stdout ?? "");
    const appleSilicon = kv["hw.optional.arm64"] === "1";
    info = { os: parseSwVers(sw?.stdout ?? ""), platform, kernel: os.release(), arch: appleSilicon ? "arm64" : "x64", cpu: cpuFromSysctl(kv), memoryBytes: Number(kv["hw.memsize"]) || os.totalmem(), gpus: parseSystemProfilerDisplays(sp?.stdout ?? ""), disks: parseDf(df?.stdout ?? "", platform), battery: parsePmsetBatt(batt?.stdout ?? ""), appleSilicon, sources };
  } else {
    const cpuinfo = read("/proc/cpuinfo"); sources.push({ command: "/proc/cpuinfo", ok: !!cpuinfo });
    const meminfo = read("/proc/meminfo"); sources.push({ command: "/proc/meminfo", ok: !!meminfo });
    const [lscpu, df, lspci, smi] = await Promise.all([cpuinfo && /model name/.test(cpuinfo) ? Promise.resolve(null) : run("lscpu", []), run("df", ["-kP"]), run("lspci", []), run("nvidia-smi", ["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"])]);
    const nv = smi?.code === 0 ? parseNvidiaSmi(smi.stdout) : [];
    const pci = lspci?.code === 0 ? parseLspci(lspci.stdout) : [];
    // nvidia-smi knows VRAM; lspci knows everything else — drop lspci's NVIDIA rows when nvidia-smi answered
    const gpus = [...nv, ...pci.filter((g) => !(nv.length && g.vendor === "nvidia"))];
    let battery; try { const bat = fs.readdirSync("/sys/class/power_supply").find((d) => /^BAT/.test(d)); const ac = fs.readdirSync("/sys/class/power_supply").find((d) => /^(AC|ADP)/.test(d)); if (bat) battery = parseLinuxBattery(read(`/sys/class/power_supply/${bat}/capacity`), read(`/sys/class/power_supply/${bat}/status`), ac ? read(`/sys/class/power_supply/${ac}/online`) : undefined); } catch { /* no power_supply class */ }
    const arch = os.arch();
    info = { os: parseOsRelease(read("/etc/os-release") ?? "") ?? `${os.type()} ${os.release()}`, platform, kernel: os.release(), arch, cpu: cpuinfo ? parseProcCpuinfo(cpuinfo, lscpu?.stdout) : { model: os.cpus()[0]?.model ?? "Unknown CPU", cores: os.cpus().length, threads: os.cpus().length }, memoryBytes: meminfo ? parseProcMeminfo(meminfo) : os.totalmem(), gpus, disks: parseDf(df?.stdout ?? "", platform), battery, appleSilicon: false, sources };
  }
  // Ollama: is it installed, is it answering, which models are pulled
  const url = o.ollamaUrl ?? "http://127.0.0.1:11434";
  const installed = !!which("ollama") || fs.existsSync("/Applications/Ollama.app");
  try {
    const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 1500);
    const r = await (o.fetch ?? fetch)(`${url}/api/tags`, { signal: ctrl.signal }).finally(() => clearTimeout(t));
    info.ollama = r.ok ? { installed, running: true, url, models: parseOllamaTags(await r.text()) } : { installed, running: false, url, models: [], error: `HTTP ${r.status}` };
  } catch { info.ollama = { installed, running: false, url, models: [] }; }
  sources.push({ command: `GET ${url}/api/tags`, ok: !!info.ollama?.running });
  return info;
}

/* ------------------------------ login-shell API keys ------------------------------ */

let envCache: { at: number; found: Map<string, string>; shell: string; error?: string } | null = null;

/** Runs `$SHELL -ilc` ONCE (cached until `refresh`) and keeps only the known key names. Values stay in memory; nothing is logged or written. */
export async function loginShellKeys(o: { refresh?: boolean; shell?: string; timeoutMs?: number } = {}): Promise<{ found: Map<string, string>; shell: string; error?: string }> {
  if (envCache && !o.refresh) return envCache;
  const shell = o.shell ?? userShell();
  const out = await new Promise<{ stdout: string; error?: string }>((resolve) => {
    let stdout = ""; let done = false;
    const child = spawn(shell, ["-ilc", LOGIN_ENV_COMMAND], { env: terminalEnv(), stdio: ["ignore", "pipe", "ignore"], detached: true, cwd: os.homedir() });
    const finish = (error?: string) => { if (done) return; done = true; clearTimeout(timer); resolve({ stdout, error }); };
    const timer = setTimeout(() => { try { process.kill(-child.pid!, "SIGKILL"); } catch { /* gone */ } finish(`${shell} did not finish within ${(o.timeoutMs ?? 10_000) / 1000} s (a shell start-up file may be waiting for input)`); }, o.timeoutMs ?? 10_000);
    child.stdout!.on("data", (d: Buffer) => { if (stdout.length < 4_000_000) stdout += d.toString("utf8"); });
    child.on("error", (e) => finish(`Could not start ${shell}: ${e.message}`));
    child.on("close", () => finish());
  });
  envCache = { at: Date.now(), found: parseLoginEnv(out.stdout), shell, error: out.error };
  out.stdout = ""; // drop the full environment dump right away
  return envCache;
}
export async function envKeyList(o: { refresh?: boolean; shell?: string } = {}): Promise<{ shell: string; keys: EnvKeyStatus[]; error?: string }> {
  const r = await loginShellKeys(o); return { shell: r.shell, keys: envKeyStatuses(r.found), ...(r.error ? { error: r.error } : {}) };
}
export function resetEnvKeyCache() { envCache = null; }

/* ------------------------------ containers ------------------------------ */

const runCapture = (bin: string, args: string[], o: { stdin?: string; timeoutMs?: number; onLine?: (l: string) => void } = {}) => new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
  const child = spawn(bin, args, { env: { ...terminalEnv(), PATH: augmentedPath() }, stdio: [o.stdin !== undefined ? "pipe" : "ignore", "pipe", "pipe"], detached: true });
  let stdout = "", stderr = "", lb = "";
  const line = (d: Buffer) => { if (!o.onLine) return; lb += d.toString("utf8"); let i; while ((i = lb.search(/[\r\n]/)) >= 0) { const l = lb.slice(0, i).trim(); lb = lb.slice(i + 1); if (l) o.onLine(l); } };
  child.stdout!.on("data", (d: Buffer) => { stdout = (stdout + d).slice(-2_000_000); line(d); });
  child.stderr!.on("data", (d: Buffer) => { stderr = (stderr + d).slice(-200_000); line(d); });
  if (o.stdin !== undefined) { child.stdin!.on("error", () => {}); child.stdin!.end(o.stdin); }
  const timer = setTimeout(() => { try { process.kill(-child.pid!, "SIGKILL"); } catch { /* gone */ } }, o.timeoutMs ?? 30_000);
  child.on("error", (e) => { clearTimeout(timer); resolve({ code: 127, stdout, stderr: stderr + e.message }); });
  child.on("close", (c) => { clearTimeout(timer); resolve({ code: c ?? 1, stdout, stderr }); });
});

export interface ContainerStatus { runtimes: ContainerRuntime[]; active: ContainerRuntime | null; presets: typeof CONTAINER_PRESETS; install: typeof CONTAINER_INSTALL_HELP }

export async function detectContainerRuntimes(o: { bins?: Partial<Record<ContainerEngineId, string | null>> } = {}): Promise<ContainerStatus> {
  const pick = (id: ContainerEngineId, name: string) => (o.bins && id in o.bins ? o.bins[id] ?? null : which(name));
  const out: ContainerRuntime[] = [];
  const docker = pick("docker", "docker");
  if (docker) {
    const [v, ctx] = await Promise.all([exec(docker, ["version", "--format", "json"], { timeoutMs: 8000 }), exec(docker, ["context", "show"], { timeoutMs: 5000 })]);
    let j: any = null; try { j = JSON.parse(v.stdout.trim().split("\n")[0] ?? ""); } catch { /* not json */ }
    const running = !!j?.Server && v.code === 0;
    const label = dockerFlavor(ctx.stdout, j?.Server?.Platform?.Name);
    out.push({ id: "docker", label, bin: docker, installed: true, running, version: j?.Server?.Version ?? j?.Client?.Version, networkOff: true, detail: running ? undefined : `The docker CLI is installed but no engine is answering. ${label === "Colima" ? "Run `colima start`." : label === "OrbStack" ? "Open OrbStack." : "Start Docker Desktop, OrbStack or `colima start`."}` });
  } else out.push({ id: "docker", label: "Docker", bin: "docker", installed: false, running: false, networkOff: true, detail: "docker CLI not found" });
  const podman = pick("podman", "podman");
  if (podman) { const v = await exec(podman, ["info", "--format", "{{.Version.Version}}"], { timeoutMs: 10_000 }); out.push({ id: "podman", label: "Podman", bin: podman, installed: true, running: v.code === 0, version: v.stdout.trim() || undefined, networkOff: true, detail: v.code === 0 ? undefined : "Podman is installed but its machine is not running: `podman machine start`." }); }
  const apple = process.platform === "darwin" ? pick("apple", "container") : null;
  if (apple) { const v = await exec(apple, ["system", "status"], { timeoutMs: 8000 }); out.push({ id: "apple", label: "Apple container", bin: apple, installed: true, running: v.code === 0, networkOff: false, detail: v.code === 0 ? undefined : "Run `container system start` once." }); }
  return { runtimes: out, active: out.find((r) => r.installed && r.running) ?? null, presets: CONTAINER_PRESETS, install: CONTAINER_INSTALL_HELP };
}

export class ContainerError extends Error { constructor(public status: number, message: string) { super(message); } }

export class Containers {
  /** Containers this engine started (stopped on shutdown — they are disposable). */
  private started = new Map<string, { engine: ContainerEngineId; bin: string; image: string; network: boolean; mount?: string; name: string; startedAt: number; shell: string[] }>();
  constructor(private o: { bins?: Partial<Record<ContainerEngineId, string | null>> } = {}) {}
  async runtime(id?: ContainerEngineId): Promise<ContainerRuntime> {
    const st = await detectContainerRuntimes(this.o);
    const r = id ? st.runtimes.find((x) => x.id === id) : st.active;
    if (!r?.installed) throw new ContainerError(400, "No container runtime is installed. Install OrbStack, Docker Desktop, Colima or Podman.");
    if (!r.running) throw new ContainerError(400, r.detail ?? `${r.label} is not running.`);
    return r;
  }
  async images(rt: ContainerRuntime) { const r = await runCapture(rt.bin, imageListArgs(rt.id), { timeoutMs: 20_000 }); if (r.code !== 0) throw new ContainerError(502, `${rt.label}: ${r.stderr.trim().slice(0, 300)}`); return parseImages(rt.id, r.stdout); }
  async list(rt: ContainerRuntime) { const r = await runCapture(rt.bin, containerListArgs(rt.id), { timeoutMs: 20_000 }); if (r.code !== 0) throw new ContainerError(502, `${rt.label}: ${r.stderr.trim().slice(0, 300)}`); return parseContainers(rt.id, r.stdout).map((c) => ({ ...c, ownedByThisSession: [...this.started.keys()].some((k) => k.startsWith(c.id) || c.id.startsWith(k.slice(0, 12))) })); }

  /** Pull/build if needed (progress lines go to `onLine`), then start the container detached. */
  async start(rt: ContainerRuntime, o: { presetId?: string; image?: string; mountPath?: string; network: boolean; cpus?: number; memoryMb?: number }, onLine: (l: string) => void, signal?: AbortSignal) {
    const preset = o.presetId ? CONTAINER_PRESETS.find((p) => p.id === o.presetId) : undefined;
    if (o.presetId && !preset) throw new ContainerError(400, "Unknown preset.");
    const image = preset?.image ?? String(o.image ?? "");
    const name = `omniforge-${crypto.randomBytes(5).toString("hex")}`;
    const args = containerRunArgs(rt.id, { image, mountPath: o.mountPath, network: o.network, cpus: o.cpus, memoryMb: o.memoryMb, name }); // validates
    const present = (await runCapture(rt.bin, rt.id === "apple" ? ["image", "inspect", image] : ["image", "inspect", image], { timeoutMs: 15_000 })).code === 0;
    if (!present) {
      if (signal?.aborted) throw new ContainerError(499, "Cancelled.");
      if (preset?.dockerfile) { onLine(`Building ${image} (first use; needs the network once)…`); const b = await runCapture(rt.bin, buildArgs(rt.id, image), { stdin: preset.dockerfile, timeoutMs: 30 * 60_000, onLine }); if (b.code !== 0) throw new ContainerError(502, `Building ${image} failed: ${b.stderr.trim().split("\n").slice(-3).join(" ").slice(0, 400)}`); }
      else { onLine(`Pulling ${image}…`); const p = await runCapture(rt.bin, rt.id === "apple" ? ["image", "pull", image] : ["pull", image], { timeoutMs: 30 * 60_000, onLine }); if (p.code !== 0) throw new ContainerError(502, `Pulling ${image} failed: ${p.stderr.trim().split("\n").slice(-2).join(" ").slice(0, 400)}`); }
    }
    onLine(`Starting ${image}${o.network ? "" : " with the network off"}…`);
    const r = await runCapture(rt.bin, args, { timeoutMs: 120_000 });
    if (r.code !== 0) throw new ContainerError(502, `${rt.label} could not start the container: ${r.stderr.trim().slice(0, 400)}`);
    const id = r.stdout.trim().split("\n").pop()!.trim().slice(0, 64) || name;
    const shell = preset?.shell ?? (/alpine|busybox/.test(image) ? ["sh", "-l"] : ["bash", "-l"]);
    this.started.set(id, { engine: rt.id, bin: rt.bin, image, network: o.network, mount: o.mountPath, name, startedAt: Date.now(), shell });
    return { id, name, image, network: o.network, mount: o.mountPath ? "/work" : undefined, shell };
  }
  /** argv for an interactive shell in a running container (spawned under a PTY by the terminal hub). */
  execCommand(rt: ContainerRuntime, id: string, shell?: string[]) { const s = shell ?? this.started.get(id)?.shell ?? ["sh", "-l"]; return { file: rt.bin, args: containerExecArgs(rt.id, id, s) }; }
  async stop(rt: ContainerRuntime, id: string) { const r = await runCapture(rt.bin, containerStopArgs(rt.id, id), { timeoutMs: 60_000 }); this.started.delete(id); if (r.code !== 0 && !/no such container/i.test(r.stderr)) throw new ContainerError(502, r.stderr.trim().slice(0, 300)); return { ok: true }; }
  async stopAll() { await Promise.all([...this.started.entries()].map(([id, c]) => runCapture(c.bin, containerStopArgs(c.engine, id), { timeoutMs: 20_000 }))); this.started.clear(); }
}
