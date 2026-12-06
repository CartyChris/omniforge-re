/**
 * "Run anything": how to run a set of generated files that are not a web page
 * (Python, Node/TS, Deno, Bun, Go, Rust, Ruby, PHP, Java, Swift, C/C++, shell).
 *
 * Every step is an argv array (never a shell string), so the desktop engine can
 * execute it with execFile/spawn and no shell. Pure and browser-safe: the web UI
 * uses the same table to show the user exactly what will run before approving.
 */

export type RunFiles = Record<string, string>;
export interface RunPlan {
  /** dependency installation, e.g. a Python venv when requirements.txt exists */
  install?: string[][];
  /** compilation */
  build?: string[][];
  /** the program itself */
  run: string[];
  /** the program is expected to serve HTTP (a preview URL will appear) */
  web?: boolean;
  /** the program is a shell script: it can do anything the user can */
  shell?: boolean;
}
export interface Runtime {
  id: string;
  label: string;
  /** binaries that must be installed (checked before anything runs) */
  bins: string[];
  /** do these files look like this runtime's project? (entry files, manifests or extensions) */
  detect: (files: RunFiles | string[]) => boolean;
  plan: (files: RunFiles, entry?: string) => RunPlan;
  /** file extensions that select this runtime when an entry file is named */
  exts: string[];
  shell?: boolean;
}

const names = (files: RunFiles | string[]) => (Array.isArray(files) ? files : Object.keys(files)).map((p) => p.replace(/\\/g, "/"));
const has = (files: RunFiles | string[], ...ps: string[]) => { const n = new Set(names(files)); return ps.some((p) => n.has(p)); };
const withExt = (files: RunFiles | string[], ...exts: string[]) => names(files).filter((p) => exts.some((e) => p.toLowerCase().endsWith(e))).sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b));
const pick = (files: RunFiles, entry: string | undefined, preferred: string[], exts: string[]) => {
  if (entry) return entry;
  for (const p of preferred) if (p in files) return p;
  const any = withExt(files, ...exts)[0];
  if (!any) throw new Error(`No ${exts.join("/")} file to run.`);
  return any;
};
/** An entry that starts with "-" would be read as a flag: make it an explicit relative path. */
const arg = (p: string) => (p.startsWith("-") ? `./${p}` : p);
const json = (s: string | undefined): any => { try { return s ? JSON.parse(s) : undefined; } catch { return undefined; } };

export const RUNTIMES: Runtime[] = [
  {
    id: "deno", label: "Deno", bins: ["deno"], exts: [],
    detect: (f) => has(f, "deno.json", "deno.jsonc"),
    plan: (f, entry) => ({ run: ["deno", "run", "--allow-net", "--allow-read=.", "--allow-write=.", "--allow-env", arg(pick(f, entry, ["main.ts", "mod.ts", "index.ts", "main.js"], [".ts", ".js"]))] }),
  },
  {
    id: "bun", label: "Bun", bins: ["bun"], exts: [],
    detect: (f) => has(f, "bun.lockb", "bun.lock", "bunfig.toml"),
    plan: (f, entry) => {
      const pkg = json(f["package.json"]);
      const install = pkg && (pkg.dependencies || pkg.devDependencies) ? [["bun", "install"]] : undefined;
      if (!entry && pkg?.scripts?.start) return { install, run: ["bun", "run", "start"] };
      return { install, run: ["bun", "run", arg(pick(f, entry, ["index.ts", "index.js", "main.ts", "main.js"], [".ts", ".js"]))] };
    },
  },
  {
    id: "node", label: "Node.js", bins: ["node"], exts: [".js", ".mjs", ".cjs", ".ts", ".mts"],
    detect: (f) => has(f, "package.json", "index.js", "index.mjs", "index.ts", "main.js", "main.mjs", "main.ts", "server.js", "app.js"),
    plan: (f, entry) => {
      const pkg = json(f["package.json"]);
      const install = pkg && (pkg.dependencies || pkg.devDependencies) ? [["npm", "install", "--no-audit", "--no-fund"]] : undefined;
      if (!entry && pkg?.scripts?.start) return { install, run: ["npm", "run", "start"] };
      const e = pick(f, entry ?? (typeof pkg?.main === "string" ? pkg.main.replace(/^\.\//, "") : undefined), ["index.js", "index.mjs", "main.js", "main.mjs", "server.js", "app.js", "index.ts", "main.ts"], [".js", ".mjs", ".cjs", ".ts", ".mts"]);
      return { install, run: /\.m?ts$/.test(e) ? ["node", "--experimental-strip-types", arg(e)] : ["node", arg(e)] };
    },
  },
  {
    id: "python", label: "Python", bins: ["python3"], exts: [".py"],
    detect: (f) => has(f, "main.py", "app.py", "requirements.txt", "pyproject.toml") || withExt(f, ".py").length > 0,
    plan: (f, entry) => {
      const e = arg(pick(f, entry, ["main.py", "app.py", "__main__.py", "run.py"], [".py"]));
      if ("requirements.txt" in f) return { install: [["python3", "-m", "venv", ".venv"], [".venv/bin/python", "-m", "pip", "install", "-q", "-r", "requirements.txt"]], run: [".venv/bin/python", "-u", e] };
      return { run: ["python3", "-u", e] };
    },
  },
  {
    id: "go", label: "Go", bins: ["go"], exts: [".go"],
    detect: (f) => has(f, "go.mod", "main.go") || withExt(f, ".go").length > 0,
    plan: (f, entry) => (has(f, "go.mod") && !entry ? { run: ["go", "run", "."] } : { run: ["go", "run", arg(pick(f, entry, ["main.go"], [".go"]))] }),
  },
  {
    id: "rust", label: "Rust", bins: ["cargo"], exts: [".rs"],
    detect: (f) => has(f, "Cargo.toml") || withExt(f, ".rs").length > 0,
    plan: (f, entry) => (has(f, "Cargo.toml") ? { run: ["cargo", "run", "--quiet"] } : { build: [["rustc", "-o", "main", arg(pick(f, entry, ["main.rs"], [".rs"]))]], run: ["./main"] }),
  },
  {
    id: "ruby", label: "Ruby", bins: ["ruby"], exts: [".rb"],
    detect: (f) => has(f, "Gemfile", "main.rb", "app.rb") || withExt(f, ".rb").length > 0,
    plan: (f, entry) => {
      const e = arg(pick(f, entry, ["main.rb", "app.rb", "run.rb"], [".rb"]));
      return has(f, "Gemfile") ? { install: [["bundle", "install", "--quiet"]], run: ["bundle", "exec", "ruby", e] } : { run: ["ruby", e] };
    },
  },
  {
    id: "php", label: "PHP", bins: ["php"], exts: [".php"],
    detect: (f) => has(f, "index.php", "composer.json") || withExt(f, ".php").length > 0,
    plan: (f, entry) => {
      if ((!entry && has(f, "index.php")) || entry === "index.php") return { run: ["php", "-S", "127.0.0.1:0"], web: true };
      return { run: ["php", arg(pick(f, entry, ["main.php"], [".php"]))] };
    },
  },
  {
    id: "java", label: "Java", bins: ["javac", "java"], exts: [".java"],
    detect: (f) => has(f, "Main.java") || withExt(f, ".java").length > 0,
    plan: (f, entry) => {
      const e = pick(f, entry, ["Main.java"], [".java"]);
      const cls = e.split("/").pop()!.replace(/\.java$/, "");
      const pkg = f[e]?.match(/^\s*package\s+([\w.]+)\s*;/m)?.[1];
      return { build: [["javac", "-d", "out", ...withExt(f, ".java").map(arg)]], run: ["java", "-cp", "out", pkg ? `${pkg}.${cls}` : cls] };
    },
  },
  {
    id: "swift", label: "Swift", bins: ["swift"], exts: [".swift"],
    detect: (f) => has(f, "Package.swift", "main.swift") || withExt(f, ".swift").length > 0,
    plan: (f, entry) => (has(f, "Package.swift") ? { run: ["swift", "run"] } : { build: [["swiftc", "-o", "main", ...(entry ? [arg(entry)] : withExt(f, ".swift").map(arg))]], run: ["./main"] }),
  },
  {
    id: "c", label: "C / C++", bins: ["cc"], exts: [".c", ".cpp", ".cc", ".cxx"],
    detect: (f) => has(f, "Makefile", "makefile") || withExt(f, ".c", ".cpp", ".cc", ".cxx").length > 0,
    plan: (f) => {
      const mk = f["Makefile"] ?? f["makefile"];
      if (mk !== undefined) return /^run\s*:/m.test(mk) ? { run: ["make", "run"] } : { build: [["make"]], run: ["./main"] };
      const cpp = withExt(f, ".cpp", ".cc", ".cxx");
      if (cpp.length) return { build: [["c++", "-std=c++17", "-O1", "-o", "main", ...cpp.map(arg)]], run: ["./main"] };
      return { build: [["cc", "-O1", "-o", "main", ...withExt(f, ".c").map(arg)]], run: ["./main"] };
    },
  },
  {
    id: "shell", label: "Shell script", bins: ["bash"], exts: [".sh", ".bash"], shell: true,
    detect: (f) => has(f, "run.sh", "main.sh") || withExt(f, ".sh").length > 0,
    plan: (f, entry) => ({ run: ["bash", arg(pick(f, entry, ["run.sh", "main.sh", "start.sh"], [".sh", ".bash"]))], shell: true }),
  },
];

export const runtimeById = (id: string) => RUNTIMES.find((r) => r.id === id);

/**
 * Pick the runtime for a set of files. With an entry file, its extension decides
 * (unless a manifest says otherwise, e.g. deno.json for a .ts file). Manifests win
 * over loose files; a lone index.html is a web page, not something to run.
 */
export function chooseRuntime(files: RunFiles | string[], entry?: string): Runtime | null {
  if (entry) {
    const e = entry.toLowerCase();
    if (/\.(m?ts|js)$/.test(e)) { if (has(files, "deno.json", "deno.jsonc")) return runtimeById("deno")!; if (has(files, "bun.lockb", "bun.lock", "bunfig.toml")) return runtimeById("bun")!; }
    const byExt = RUNTIMES.find((r) => r.exts.some((x) => e.endsWith(x)));
    if (byExt) return byExt;
  }
  // manifests first, then well-known entry files, then any file with a matching extension
  const manifests: [string[], string][] = [[["deno.json", "deno.jsonc"], "deno"], [["bun.lockb", "bun.lock", "bunfig.toml"], "bun"], [["Cargo.toml"], "rust"], [["go.mod"], "go"], [["Package.swift"], "swift"], [["Gemfile"], "ruby"], [["requirements.txt", "pyproject.toml"], "python"], [["composer.json"], "php"], [["Makefile", "makefile"], "c"]];
  for (const [m, id] of manifests) if (has(files, ...m)) return runtimeById(id)!;
  const pkg = Array.isArray(files) ? undefined : json(files["package.json"]);
  if (pkg?.scripts?.start || has(files, "index.js", "index.mjs", "index.ts", "main.js", "main.ts", "server.js")) return runtimeById("node")!;
  const entries: [string, string][] = [["main.py", "python"], ["app.py", "python"], ["main.go", "go"], ["main.rb", "ruby"], ["app.rb", "ruby"], ["index.php", "php"], ["Main.java", "java"], ["main.swift", "swift"], ["main.rs", "rust"], ["main.c", "c"], ["main.cpp", "c"], ["run.sh", "shell"]];
  for (const [f, id] of entries) if (has(files, f)) return runtimeById(id)!;
  for (const id of ["python", "go", "rust", "ruby", "php", "java", "swift", "c", "shell"]) { const r = runtimeById(id)!; if (withExt(files, ...r.exts).length) return r; }
  if (pkg && has(files, "package.json") && withExt(files, ".js", ".mjs", ".ts").length) return runtimeById("node")!;
  return null;
}

/** All argv steps of a plan in order, labelled by phase. */
export function planSteps(p: RunPlan): { phase: "install" | "build" | "run"; argv: string[] }[] {
  return [...(p.install ?? []).map((argv) => ({ phase: "install" as const, argv })), ...(p.build ?? []).map((argv) => ({ phase: "build" as const, argv })), { phase: "run" as const, argv: p.run }];
}

/** Binaries a plan needs on PATH (relative paths such as ./main or .venv/bin/python are produced by earlier steps). */
export function planBinaries(rt: Runtime, p: RunPlan): string[] {
  const out = new Set(rt.bins);
  for (const s of planSteps(p)) if (!s.argv[0]!.includes("/")) out.add(s.argv[0]!);
  return [...out];
}

/** Find a local server address in program output ("listening on http://127.0.0.1:PORT", "Running on http://…"); loopback only. */
export function detectServerUrl(text: string): string | null {
  const m = text.match(/https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):(\d{2,5})(\/[^\s)"'<>]*)?/i);
  if (!m) return null;
  const port = Number(m[1]); if (!port || port > 65535) return null;
  return `http://127.0.0.1:${port}${(m[2] ?? "/").replace(/[.,;]+$/, "")}`;
}

/** Remove ANSI colour/cursor escape sequences from program output. */
export const stripAnsi = (s: string) => s.replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g, "");
