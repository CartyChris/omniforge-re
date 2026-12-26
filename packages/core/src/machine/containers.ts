/**
 * Disposable Linux containers ("a real Linux with everything") on the user's machine, through whichever container runtime is installed:
 * Docker Desktop, OrbStack and Colima (all driven with the `docker` CLI), Podman, or Apple's `container` CLI (macOS 26+, Apple Silicon).
 * Everything here is PURE: the engine runs the commands; these functions build their argv and parse their output (tested).
 */

export type ContainerEngineId = "docker" | "podman" | "apple";
export interface ContainerRuntime {
  id: ContainerEngineId;
  /** What the user knows it as: "Docker Desktop", "OrbStack", "Colima", "Docker Engine", "Podman", "Apple container". */
  label: string;
  bin: string;
  installed: boolean;
  /** The daemon / VM answers (Docker Desktop running, `colima start` done, `podman machine start` done, `container system start` done). */
  running: boolean;
  version?: string;
  /** Why it is not usable, in the user's words. */
  detail?: string;
  /** Whether `--network none` is supported by this runtime (Apple's CLI: not verified, so not offered). */
  networkOff: boolean;
}

export interface ContainerPreset {
  id: string; label: string; image: string;
  /** Built on first use from this Dockerfile (needs the network once); tagged `image`. */
  dockerfile?: string;
  shell: string[];
  description: string;
}

export const CONTAINER_PRESETS: ContainerPreset[] = [
  { id: "ubuntu-build", label: "Ubuntu 24.04 + build-essential", image: "omniforge/ubuntu-build:24.04", dockerfile: "FROM ubuntu:24.04\nRUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends build-essential git curl ca-certificates python3 pkg-config && rm -rf /var/lib/apt/lists/*\n", shell: ["bash", "-l"], description: "gcc, g++, make, git, curl, python3 — built once from ubuntu:24.04" },
  { id: "python", label: "Python 3.13", image: "python:3.13-slim", shell: ["bash", "-l"], description: "python:3.13-slim with pip" },
  { id: "node", label: "Node.js 22", image: "node:22", shell: ["bash", "-l"], description: "node:22 (Debian) with npm, git, build tools" },
  { id: "rust", label: "Rust", image: "rust:1", shell: ["bash", "-l"], description: "rust:1 with cargo and rustup" },
  { id: "go", label: "Go", image: "golang:1", shell: ["bash", "-l"], description: "golang:1 (Debian)" },
  { id: "ubuntu", label: "Ubuntu 24.04", image: "ubuntu:24.04", shell: ["bash", "-l"], description: "plain ubuntu:24.04" },
  { id: "alpine", label: "Alpine", image: "alpine:3.20", shell: ["sh", "-l"], description: "tiny alpine:3.20 (busybox sh)" },
];

/** Labels every container OmniForge starts, so listing/cleanup never touches the user's own containers. */
export const CONTAINER_LABEL = "dev.omniforge.sandbox";

export interface ContainerStartOptions {
  image: string;
  /** Absolute host path mounted read-write at /work. */
  mountPath?: string;
  network: boolean;
  cpus?: number;
  memoryMb?: number;
  name: string;
  /** e.g. ["sleep", "infinity"]: keeps the container alive for terminals to exec into. */
  keepAlive?: string[];
}

const IMAGE_RE = /^[a-z0-9]+(?:[._\/-][a-z0-9]+)*(?::[\w][\w.-]{0,127})?(?:@sha256:[a-f0-9]{64})?$/;
const NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}$/;
export function imageProblem(image: string): string | null { return IMAGE_RE.test(image) && image.length <= 200 ? null : "Not a valid image reference (e.g. python:3.13-slim)."; }

/** The CPU and memory limits typed in the form (empty = no limit), or what is wrong with them. */
export function parseContainerLimits(cpus: string, memoryMb: string): { cpus?: number; memoryMb?: number; problem?: string } {
  const c = cpus.trim().replace(",", "."); const m = memoryMb.trim();
  if (c && !(/^\d*\.?\d+$/.test(c) && Number(c) >= 0.25 && Number(c) <= 64)) return { problem: "CPUs must be a number from 0.25 to 64, or empty for no limit." };
  if (m && !(/^\d+$/.test(m) && Number(m) >= 128 && Number(m) <= 262_144)) return { problem: "Memory must be a whole number of MB from 128 to 262144, or empty for no limit." };
  return { ...(c ? { cpus: Number(c) } : {}), ...(m ? { memoryMb: Number(m) } : {}) };
}

/** argv (after the binary) for starting a detached, auto-removed container with OmniForge's label. */
export function containerRunArgs(engine: ContainerEngineId, o: ContainerStartOptions): string[] {
  const p = imageProblem(o.image); if (p) throw new Error(p);
  if (!NAME_RE.test(o.name)) throw new Error("Invalid container name.");
  if (o.mountPath !== undefined && (!o.mountPath.startsWith("/") || o.mountPath.includes(",") || o.mountPath.includes("\n"))) throw new Error("The workspace folder must be an absolute path without commas.");
  const cpus = o.cpus !== undefined ? Math.max(0.25, Math.min(64, o.cpus)) : undefined;
  const mem = o.memoryMb !== undefined ? Math.max(128, Math.min(262_144, Math.round(o.memoryMb))) : undefined;
  const keep = o.keepAlive ?? ["sleep", "infinity"];
  if (engine === "apple") {
    // Apple `container run`: --detach --rm --name --cpus --memory --volume --workdir --label (container 0.x `container run --help`)
    if (!o.network) throw new Error("Turning the network off is not supported with Apple's container CLI here.");
    return ["run", "--detach", "--rm", "--name", o.name, "--label", `${CONTAINER_LABEL}=1`, ...(cpus ? ["--cpus", String(Math.ceil(cpus))] : []), ...(mem ? ["--memory", `${mem}M`] : []), ...(o.mountPath ? ["--volume", `${o.mountPath}:/work`, "--workdir", "/work"] : []), o.image, ...keep];
  }
  return ["run", "--detach", "--rm", "--init", "--name", o.name, "--label", `${CONTAINER_LABEL}=1`, "--hostname", "sandbox",
    ...(o.network ? [] : ["--network", "none"]), ...(cpus ? ["--cpus", String(cpus)] : []), ...(mem ? ["--memory", `${mem}m`] : []),
    "--security-opt", "no-new-privileges", "--pids-limit", "4096",
    ...(o.mountPath ? ["--mount", `type=bind,source=${o.mountPath},target=/work`, "--workdir", "/work"] : ["--workdir", "/root"]),
    "--env", "TERM=xterm-256color", o.image, ...keep];
}

/** argv for an interactive shell inside a running container (run under a PTY). */
export function containerExecArgs(engine: ContainerEngineId, id: string, shell: string[]): string[] {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(id)) throw new Error("Invalid container id.");
  return engine === "apple" ? ["exec", "--interactive", "--tty", id, ...shell] : ["exec", "--interactive", "--tty", "--env", "TERM=xterm-256color", id, ...shell];
}
export const containerStopArgs = (engine: ContainerEngineId, id: string) => (engine === "apple" ? ["stop", id] : ["rm", "--force", id]);
export const containerListArgs = (engine: ContainerEngineId) => (engine === "apple" ? ["list", "--format", "json"] : ["ps", "--filter", `label=${CONTAINER_LABEL}`, "--format", "{{json .}}"]);
export const imageListArgs = (engine: ContainerEngineId) => (engine === "apple" ? ["image", "list", "--format", "json"] : ["images", "--format", "{{json .}}"]);
export const buildArgs = (engine: ContainerEngineId, tag: string) => (engine === "apple" ? ["build", "--tag", tag, "--file", "-", "."] : ["build", "--tag", tag, "-"]);

export interface ContainerImage { ref: string; id?: string; sizeBytes?: number; created?: string }
export interface ContainerInfo { id: string; name: string; image: string; status: string; created?: string }

/** "1.23GB", "77.9MB", "512kB", "4.1 MB" (docker/podman human sizes are decimal) → bytes. */
export function parseHumanSize(s: string | undefined): number | undefined {
  const m = /^([\d.]+)\s*([kKMGT]?i?B)$/.exec(String(s ?? "").trim()); if (!m) return undefined;
  const u = m[2]!.toUpperCase(); const bin = u.includes("I");
  const pow = { B: 0, KB: 1, KIB: 1, MB: 2, MIB: 2, GB: 3, GIB: 3, TB: 4, TIB: 4 }[u] ?? 0;
  return Math.round(Number(m[1]) * (bin ? 1024 : 1000) ** pow);
}

const jsonLines = (out: string): any[] => { const t = out.trim(); if (!t) return []; if (t.startsWith("[")) { try { return JSON.parse(t); } catch { return []; } } return t.split("\n").flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }); };

/** `docker images --format '{{json .}}'` / `podman images --format '{{json .}}'` / Apple `container image list --format json`. */
export function parseImages(engine: ContainerEngineId, out: string): ContainerImage[] {
  return jsonLines(out).flatMap((j): ContainerImage[] => {
    if (engine === "apple") { const ref = j.reference ?? j.name ?? j.configuration?.reference; return ref ? [{ ref: String(ref), id: j.digest ?? j.descriptor?.digest, sizeBytes: Number(j.descriptor?.size) || undefined }] : []; }
    if (engine === "podman" && Array.isArray(j.Names)) return (j.Names as string[]).map((n) => ({ ref: n.replace(/^(?:docker\.io\/)?(?:library\/)?/, ""), id: String(j.Id ?? "").slice(0, 12), sizeBytes: Number(j.Size) || undefined, created: j.CreatedAt }));
    const repo = String(j.Repository ?? ""); const tag = String(j.Tag ?? "");
    if (!repo || repo === "<none>") return [];
    return [{ ref: tag && tag !== "<none>" ? `${repo}:${tag}` : repo, id: j.ID, sizeBytes: parseHumanSize(j.Size), created: j.CreatedAt ?? j.CreatedSince }];
  });
}

/** `docker ps --format '{{json .}}'` (+ podman, Apple `container list --format json`) → OmniForge's containers. */
export function parseContainers(engine: ContainerEngineId, out: string): ContainerInfo[] {
  return jsonLines(out).flatMap((j): ContainerInfo[] => {
    if (engine === "apple") { const labels = j.configuration?.labels ?? {}; if (!(CONTAINER_LABEL in labels)) return []; return [{ id: String(j.configuration?.id ?? ""), name: String(j.configuration?.id ?? ""), image: String(j.configuration?.image?.reference ?? ""), status: String(j.status ?? "") }]; }
    const names = Array.isArray(j.Names) ? j.Names.join(",") : String(j.Names ?? "");
    return [{ id: String(j.ID ?? j.Id ?? "").slice(0, 12), name: names, image: String(j.Image ?? ""), status: String(j.Status ?? j.State ?? ""), created: j.CreatedAt }];
  });
}

/** Which product a `docker` CLI talks to, from `docker context show` and `docker version --format json` (Server.Platform.Name). */
export function dockerFlavor(context: string, serverPlatform: string | undefined): string {
  const c = context.trim().toLowerCase(); const p = String(serverPlatform ?? "").toLowerCase();
  if (c.includes("orbstack") || p.includes("orbstack")) return "OrbStack";
  if (c.includes("colima")) return "Colima";
  if (c.includes("rancher") || p.includes("rancher")) return "Rancher Desktop";
  if (p.includes("docker desktop") || c === "desktop-linux") return "Docker Desktop";
  return "Docker Engine";
}

/** How to get a runtime when none is usable (macOS first; shown verbatim). */
export const CONTAINER_INSTALL_HELP: { label: string; how: string; url: string }[] = [
  { label: "OrbStack (fast, light)", how: "brew install --cask orbstack", url: "https://orbstack.dev" },
  { label: "Docker Desktop", how: "brew install --cask docker", url: "https://docs.docker.com/desktop/setup/install/mac-install/" },
  { label: "Colima (open source)", how: "brew install colima docker && colima start", url: "https://github.com/abiosoft/colima" },
  { label: "Podman", how: "brew install podman && podman machine init && podman machine start", url: "https://podman.io" },
  { label: "Apple container (macOS 26, Apple Silicon)", how: "Install the signed package from github.com/apple/container/releases, then `container system start`", url: "https://github.com/apple/container" },
];
