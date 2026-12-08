import fs from "node:fs";
import { describe, expect, it } from "vitest";
import {
  cpuFromSysctl, parseDf, parseLinuxBattery, parseLspci, parseNvidiaSmi, parseOllamaTags, parseOsRelease, parsePmsetBatt, parseProcCpuinfo, parseProcMeminfo,
  parseSizeText, parseSwVers, parseSysctl, parseSystemProfilerDisplays, usableModelMemoryBytes,
} from "../src/machine/hardware";
import { ENV_END, ENV_START, KNOWN_ENV_KEYS, envKeyStatuses, maskEnvSecret as maskSecret, parseLoginEnv } from "../src/machine/envkeys";
import { CONTAINER_LABEL, CONTAINER_PRESETS, containerExecArgs, containerRunArgs, containerStopArgs, dockerFlavor, imageProblem, parseContainers, parseHumanSize, parseImages } from "../src/machine/containers";

const fx = (f: string) => fs.readFileSync(new URL(`./fixtures/machine/${f}`, import.meta.url), "utf8");

describe("hardware parsers — REAL Linux captures", () => {
  it("/proc/cpuinfo of a 4-vCPU Xeon VM: model, cores, threads", () => {
    expect(parseProcCpuinfo(fx("linux-x64-cpuinfo.txt"))).toEqual({ model: "Intel(R) Xeon(R) Processor @ 2.10GHz", cores: 4, threads: 4 });
  });
  it("ARM layout without model name falls back to lscpu's Model name", () => {
    const arm = "processor\t: 0\nBogoMIPS\t: 48.00\nCPU part\t: 0xd0c\n\nprocessor\t: 1\nBogoMIPS\t: 48.00\n";
    expect(parseProcCpuinfo(arm, "Architecture: aarch64\nModel name:  Neoverse-N1\n")).toEqual({ model: "Neoverse-N1", cores: 2, threads: 2 });
  });
  it("/proc/meminfo MemTotal → bytes", () => { expect(parseProcMeminfo(fx("linux-x64-meminfo.txt"))).toBe(16473424 * 1024); });
  it("/etc/os-release PRETTY_NAME", () => { expect(parseOsRelease(fx("linux-ubuntu-os-release.txt"))).toBe("Ubuntu 24.04.5 LTS"); });
  it("df -kP keeps block devices, drops tmpfs and pseudo mounts", () => {
    const d = parseDf(fx("linux-x64-df-kP.txt"), "linux");
    expect(d.map((x) => x.mount)).toEqual(["/", "/opt/claude-code", "/opt/env-runner"]);
    expect(d[0]).toEqual({ device: "/dev/vda", mount: "/", totalBytes: 264212084 * 1024, freeBytes: 60450588 * 1024 });
  });
  it("/sys battery files", () => {
    expect(parseLinuxBattery("54\n", "Charging\n", "1")).toEqual({ percent: 54, charging: true, source: "ac" });
    expect(parseLinuxBattery("90", "Discharging")).toEqual({ percent: 90, charging: false, source: "battery" });
    expect(parseLinuxBattery(undefined, "Full")).toBeUndefined();
  });
});

describe("hardware parsers — documented SAMPLE outputs (no Mac/GPU here; see fixtures/machine/PROVENANCE.txt)", () => {
  it("sysctl on Apple Silicon and Intel", () => {
    const a = parseSysctl(fx("macos-SAMPLE-sysctl-applesilicon.txt"));
    expect(cpuFromSysctl(a)).toEqual({ model: "Apple M2 Pro", cores: 12, threads: 12 });
    expect(Number(a["hw.memsize"])).toBe(32 * 1024 ** 3); expect(a["hw.optional.arm64"]).toBe("1");
    expect(cpuFromSysctl(parseSysctl(fx("macos-SAMPLE-sysctl-intel.txt")))).toEqual({ model: "Intel(R) Core(TM) i9-9880H CPU @ 2.30GHz", cores: 8, threads: 16 });
  });
  it("system_profiler: Apple GPU is Metal + unified memory with core count; Intel Mac lists dedicated AMD VRAM", () => {
    expect(parseSystemProfilerDisplays(fx("macos-SAMPLE-system_profiler-displays-applesilicon.json"))).toEqual([{ name: "Apple M2 Pro", vendor: "apple", metal: true, cores: 19, unifiedMemory: true }]);
    const g = parseSystemProfilerDisplays(fx("macos-SAMPLE-system_profiler-displays-intel-amd.json"));
    expect(g).toEqual([{ name: "Intel UHD Graphics 630", vendor: "intel", metal: true, unifiedMemory: true }, { name: "AMD Radeon Pro 5500M", vendor: "amd", metal: true, vramBytes: 8 * 1024 ** 3 }]);
    expect(parseSystemProfilerDisplays("not json")).toEqual([]);
  });
  it("df on APFS: / reported once with the Data volume's free space; external volumes kept; system volumes dropped", () => {
    const d = parseDf(fx("macos-SAMPLE-df-kP.txt"), "darwin");
    expect(d.map((x) => x.mount)).toEqual(["/", "/Volumes/Backup Drive"]);
    expect(d[0]!.freeBytes).toBe(512145304 * 1024);
  });
  it("pmset -g batt: discharging, charging, desktop Mac without battery", () => {
    expect(parsePmsetBatt(fx("macos-SAMPLE-pmset-batt-discharging.txt"))).toEqual({ percent: 87, charging: false, source: "battery" });
    expect(parsePmsetBatt(fx("macos-SAMPLE-pmset-batt-charging.txt"))).toEqual({ percent: 64, charging: true, source: "ac" });
    expect(parsePmsetBatt(fx("macos-SAMPLE-pmset-batt-desktop.txt"))).toBeUndefined();
  });
  it("sw_vers", () => { expect(parseSwVers(fx("macos-SAMPLE-sw_vers.txt"))).toBe("macOS 14.5"); });
  it("lspci display controllers and nvidia-smi CSV", () => {
    expect(parseLspci(fx("linux-SAMPLE-lspci.txt"))).toEqual([{ name: "UHD Graphics 770", vendor: "intel" }, { name: "NVIDIA GeForce RTX 4090", vendor: "nvidia" }, { name: "AMD Radeon RX 7900 XT/7900 XTX", vendor: "amd" }]);
    expect(parseNvidiaSmi(fx("linux-SAMPLE-nvidia-smi.csv"))).toEqual([{ name: "NVIDIA GeForce RTX 4090", vendor: "nvidia", vramBytes: 24564 * 1024 ** 2 }, { name: "NVIDIA RTX A6000", vendor: "nvidia", vramBytes: 49140 * 1024 ** 2 }]);
  });
  it("sizes, ollama tags, usable model memory", () => {
    expect(parseSizeText("1536 MB")).toBe(1536 * 1024 ** 2); expect(parseSizeText("n/a")).toBeUndefined();
    expect(parseOllamaTags(JSON.stringify({ models: [{ name: "llama3.2:3b", size: 2019393189 }, { model: "qwen3:8b", size: 5 }] }))).toEqual([{ name: "llama3.2:3b", sizeBytes: 2019393189 }, { name: "qwen3:8b", sizeBytes: 5 }]);
    expect(parseOllamaTags("{")).toEqual([]);
    expect(usableModelMemoryBytes({ appleSilicon: true, memoryBytes: 64 * 1024 ** 3, gpus: [] })).toBe(48 * 1024 ** 3);
    expect(usableModelMemoryBytes({ appleSilicon: false, memoryBytes: 1, gpus: [{ name: "x", vendor: "nvidia", vramBytes: 24 }] })).toBe(24);
  });
});

describe("login-shell env keys", () => {
  // values are assembled at run time: no secret-shaped literal sits in the repository
  const k1 = ["sk", "proj", "A1b2C3d4E5f6G7h8I9j0KLmn"].join("-");
  const k2 = ["gsk", "Zz9Yy8Xx7Ww6Vv5Uu4Tt3Ss2"].join("_");
  it("NUL-separated dump between markers: only known names, multi-line value kept, banner noise ignored", () => {
    const out = `Welcome to zsh!\nOPENAI_API_KEY=fake-from-banner\n${ENV_START}\nPATH=/usr/bin\0OPENAI_API_KEY=${k1}\0GROQ_API_KEY=${k2}\0WEIRD=a\nb\0HF_TOKEN=\0GH_TOKEN=line1\nline2\0${ENV_END}\n`;
    const m = parseLoginEnv(out);
    expect([...m.keys()].sort()).toEqual(["GH_TOKEN", "GROQ_API_KEY", "OPENAI_API_KEY"]);
    expect(m.get("OPENAI_API_KEY")).toBe(k1); expect(m.get("GH_TOKEN")).toBe("line1\nline2");
  });
  it("newline-separated fallback (no env -0) joins continuation lines", () => {
    const m = parseLoginEnv(`${ENV_START}\nHOME=/x\nANTHROPIC_API_KEY=abc\ndef\nXAI_API_KEY=${k2}\n${ENV_END}\n`);
    expect(m.get("ANTHROPIC_API_KEY")).toBe("abc\ndef"); expect(m.get("XAI_API_KEY")).toBe(k2); expect(m.has("HOME")).toBe(false);
  });
  it("masking reveals only a vendor prefix and the last 4 characters of long keys", () => {
    expect(maskSecret(k1)).toBe("sk-proj-…KLmn");
    expect(maskSecret(k2)).toBe("gsk_…3Ss2");
    expect(maskSecret("short")).toBe("…");
    expect(maskSecret("abcdefghijklmno")).toBe("…"); // 15 chars: no tail
    expect(maskSecret(k1)).not.toContain("A1b2");
  });
  it("statuses cover every known name with provider ids; values never appear", () => {
    const s = envKeyStatuses(new Map([["OPENAI_API_KEY", k1]]));
    expect(s).toHaveLength(KNOWN_ENV_KEYS.length);
    expect(s.find((x) => x.name === "OPENAI_API_KEY")).toEqual({ name: "OPENAI_API_KEY", provider: "openai", present: true, masked: "sk-proj-…KLmn" });
    expect(s.find((x) => x.name === "VERCEL_TOKEN")).toEqual({ name: "VERCEL_TOKEN", provider: "vercel", present: false });
    expect(JSON.stringify(s)).not.toContain(k1);
  });
});

describe("containers", () => {
  it("docker run argv: label, network none, limits, bind mount at /work", () => {
    const a = containerRunArgs("docker", { image: "python:3.13-slim", mountPath: "/Users/me/proj", network: false, cpus: 2, memoryMb: 2048, name: "omniforge-abc" });
    expect(a.slice(0, 5)).toEqual(["run", "--detach", "--rm", "--init", "--name"]);
    expect(a).toContain(`${CONTAINER_LABEL}=1`);
    expect(a.join(" ")).toContain("--network none");
    expect(a.join(" ")).toContain("--cpus 2 --memory 2048m");
    expect(a.join(" ")).toContain("--mount type=bind,source=/Users/me/proj,target=/work --workdir /work");
    expect(a.slice(-3)).toEqual(["python:3.13-slim", "sleep", "infinity"]);
    expect(containerRunArgs("podman", { image: "node:22", network: true, name: "n1" }).join(" ")).not.toContain("--network");
  });
  it("rejects bad images, names, relative or comma paths; Apple CLI cannot turn the network off", () => {
    expect(() => containerRunArgs("docker", { image: "python; rm -rf /", network: true, name: "x" })).toThrow(/valid image/);
    expect(() => containerRunArgs("docker", { image: "alpine", network: true, name: "-x" })).toThrow(/name/);
    expect(() => containerRunArgs("docker", { image: "alpine", network: true, name: "x", mountPath: "rel/path" })).toThrow(/absolute/);
    expect(() => containerRunArgs("docker", { image: "alpine", network: true, name: "x", mountPath: "/a,target=/etc" })).toThrow(/commas/);
    expect(() => containerRunArgs("apple", { image: "alpine", network: false, name: "x" })).toThrow(/network/);
    expect(containerRunArgs("apple", { image: "alpine", network: true, name: "x", mountPath: "/p" }).join(" ")).toContain("--volume /p:/work");
    expect(imageProblem("ghcr.io/owner/img:1.2@sha256:" + "a".repeat(64))).toBeNull();
    for (const p of CONTAINER_PRESETS) expect(imageProblem(p.image), p.id).toBeNull();
  });
  it("exec/stop argv", () => {
    expect(containerExecArgs("docker", "1fd8dab02bd9", ["bash", "-l"])).toEqual(["exec", "--interactive", "--tty", "--env", "TERM=xterm-256color", "1fd8dab02bd9", "bash", "-l"]);
    expect(() => containerExecArgs("docker", "$(id)", ["sh"])).toThrow();
    expect(containerStopArgs("docker", "abc")).toEqual(["rm", "--force", "abc"]);
  });
  it("parses REAL docker 29.10 images/ps output; flavour from context", () => {
    expect(parseImages("docker", fx("docker-29.10-images.jsonl"))).toEqual([
      { ref: "busybox:latest", id: "a46257e06c82", sizeBytes: 6_810_000, created: "2026-05-13 02:21:49 +0000 UTC" },
      { ref: "alpine:3.20", id: "d9e853e87e55", sizeBytes: 12_200_000, created: "2026-04-16 23:53:26 +0000 UTC" },
    ]);
    expect(parseContainers("docker", fx("docker-29.10-ps.jsonl"))).toEqual([{ id: "1fd8dab02bd9", name: "omni-fixture", image: "alpine:3.20", status: "Up Less than a second", created: "2026-12-07 02:05:07 +0000 UTC" }]);
    const v = JSON.parse(fx("docker-29.10-version.json")); expect(dockerFlavor(fx("docker-29.10-context-show.txt"), v.Server?.Platform?.Name)).toBe("Docker Engine");
    expect(JSON.parse(fx("docker-29.10-version-no-daemon.json")).Server).toBeNull();
    expect(dockerFlavor("orbstack", "")).toBe("OrbStack"); expect(dockerFlavor("colima", "Docker Engine - Community")).toBe("Colima"); expect(dockerFlavor("desktop-linux", "Docker Desktop 4.40.0 (187762)")).toBe("Docker Desktop");
    expect(parseHumanSize("1.5GB")).toBe(1_500_000_000); expect(parseHumanSize("2KiB")).toBe(2048);
  });
});
