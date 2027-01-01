import { Binary, Bot, Boxes, Cable, CircuitBoard, CodeXml, Combine, Cpu, GitFork, History, LayoutDashboard, MessagesSquare, Microscope, Gamepad2, MonitorCog, Play, Plug, Puzzle, Rocket, ScanSearch, Settings, SquareTerminal, UsersRound, Wand2, Wrench, type LucideIcon } from "lucide-react";

export interface NavItem { id: string; to: string; label: string; short?: string; icon: LucideIcon; chord: string; desc: string; mobile?: boolean }
export const NAV: NavItem[] = [
  { id: "dashboard", to: "/", label: "Dashboard", icon: LayoutDashboard, chord: "d", desc: "Projects, jobs, providers and status at a glance", mobile: true },
  { id: "analyze", to: "/analyze", label: "Analyze", icon: ScanSearch, chord: "a", desc: "Paste a URL or repo, or drop files — start an investigation", mobile: true },
  { id: "chat", to: "/chat", label: "AI Chat", short: "Chat", icon: MessagesSquare, chord: "c", desc: "Chat with one model, or an orchestrator that analyses, delegates to subagents and rebuilds", mobile: true },
  { id: "agents", to: "/agents", label: "Agent Teams", short: "Agents", icon: UsersRound, chord: "g", desc: "Teams of agents on the models you choose: code within scopes, live QA, DevSecOps, Jev and Juice-1" },
  { id: "repo-rip", to: "/repo-rip", label: "Repo Rip", icon: GitFork, chord: "r", desc: "Clone, re-create or mesh GitHub repositories" },
  { id: "investigations", to: "/investigations", label: "Investigations", short: "Cases", icon: Microscope, chord: "i", desc: "Evidence-backed analysis reports, graphs and features", mobile: true },
  { id: "applications", to: "/applications", label: "Applications", short: "Apps", icon: Boxes, chord: "p", desc: "Your projects — open, import, export, checkpoint" },
  { id: "features", to: "/features", label: "Feature Library", short: "Features", icon: Puzzle, chord: "f", desc: "Discovered features as reusable, recreatable cards" },
  { id: "frankenstein", to: "/frankenstein", label: "Frankenstein Builder", short: "Fuse", icon: Combine, chord: "k", desc: "Take features from sites, repos, Craft results, devices and your spec; test compatibility; get a schematic and blueprint" },
  { id: "remake", to: "/remake", label: "Remake", icon: Wand2, chord: "x", desc: "Remake any site, repo or screenshot in any stack — framework packs, live preview, ship to GitHub" },
  { id: "studio", to: "/studio", label: "AI Studio", short: "AI", icon: Bot, chord: "s", desc: "Providers, models, routing and agent task graphs" },
  { id: "workspace", to: "/workspace", label: "Code Workspace", short: "Code", icon: CodeXml, chord: "w", desc: "Editor, preview, terminal, git and tests", mobile: true },
  { id: "linux", to: "/linux", label: "Linux Sandbox", short: "Linux", icon: SquareTerminal, chord: "l", desc: "A free Linux VM in your browser — root shell, files, snapshots" },
  { id: "computer", to: "/computer", label: "Computer use", short: "Computer", icon: MonitorCog, chord: "v", desc: "A real Linux desktop in the browser that you and the AI drive: terminals, screen, files, testing recipes" },
  { id: "launch", to: "/launch", label: "Launch", icon: Gamepad2, chord: "z", desc: "Run apps, games and other operating systems: Windows and DOS programs, consoles, disk images, virtual machines" },
  { id: "binary", to: "/binary", label: "Binary Lab", short: "Binary", icon: Binary, chord: "b", desc: "ELF, PE, Mach-O and WebAssembly: headers, sections, imports, strings, entropy, hex, disassembly, call graph, AI explanations; Ghidra/radare2 on desktop" },
  { id: "runtimes", to: "/runtimes", label: "Code Runners", short: "Run", icon: Play, chord: "u", desc: "Run Python, JS/TS, React, SQL, Lua, Ruby in the browser; Rust, Go, C/C++, Java … via Compiler Explorer" },
  { id: "tools", to: "/tools", label: "Dev Tools", short: "Tools", icon: Wrench, chord: "t", desc: "JSON, JWT, regex, diff, hashes, colours, cron, HTTP client and more" },
  { id: "models", to: "/models", label: "Local Models", short: "Models", icon: Cpu, chord: "m", desc: "Ollama, LM Studio, llama.cpp, MLX, Unsloth; in the browser: any GGUF (upload or Hugging Face) and WebLLM — on phones too" },
  { id: "connect", to: "/connect", label: "Connect", icon: Cable, chord: "o", desc: "Connect everything: API keys, local servers, subscription CLIs, OpenRouter, shell keys — one Sync" },
  { id: "hardware", to: "/hardware", label: "Hardware Lab", short: "Hardware", icon: CircuitBoard, chord: "h", desc: "Device info, GPU benchmark, model fit, serial/ESP32, USB, HID, Bluetooth, MIDI, gamepads, camera" },
  { id: "integrations", to: "/integrations", label: "Integrations", icon: Plug, chord: "n", desc: "GitHub, Vercel, REA, AI CLIs, desktop companion" },
  { id: "deployments", to: "/deployments", label: "Deployments", icon: Rocket, chord: "y", desc: "Ship to Vercel/GitHub with verified URLs" },
  { id: "history", to: "/history", label: "History", icon: History, chord: "j", desc: "Every AI run, tool call and file change: replay any point, diff, restore, rewind, branch" },
  { id: "settings", to: "/settings", label: "Settings", icon: Settings, chord: "e", desc: "Theme, privacy, security, data" },
];

/** The same sections by what you want to do; every section is in exactly one group (nav.test.ts). */
export const NAV_GROUPS: { id: string; label: string; items: NavItem[] }[] = ([
  ["start", "Start", ["dashboard", "analyze", "chat"]],
  ["understand", "Understand", ["investigations", "features", "repo-rip", "binary"]],
  ["build", "Build", ["applications", "studio", "agents", "remake", "frankenstein", "workspace", "deployments", "history"]],
  ["run", "Run", ["launch", "runtimes", "tools", "linux", "computer"]],
  ["setup", "Setup", ["connect", "models", "integrations", "hardware", "settings"]],
] as [string, string, string[]][]).map(([id, label, ids]) => ({ id, label, items: ids.map((x) => NAV.find((n) => n.id === x)!) }));
