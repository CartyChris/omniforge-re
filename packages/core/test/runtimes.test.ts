import { describe, expect, it } from "vitest";
import { RUNTIMES, chooseRuntime, detectServerUrl, planBinaries, planSteps, runtimeById, stripAnsi } from "../src/index";

const choose = (files: Record<string, string>, entry?: string) => chooseRuntime(files, entry)?.id ?? null;
const plan = (files: Record<string, string>, entry?: string) => chooseRuntime(files, entry)!.plan(files, entry);

describe("runtime detection", () => {
  it.each([
    [{ "main.py": "print(1)" }, "python"],
    [{ "requirements.txt": "flask", "app.py": "" }, "python"],
    [{ "package.json": JSON.stringify({ scripts: { start: "node x.js" } }), "x.js": "" }, "node"],
    [{ "index.js": "console.log(1)" }, "node"],
    [{ "index.ts": "console.log(1)" }, "node"],
    [{ "deno.json": "{}", "main.ts": "" }, "deno"],
    [{ "bun.lock": "", "package.json": "{}", "index.ts": "" }, "bun"],
    [{ "go.mod": "module x", "main.go": "" }, "go"],
    [{ "main.go": "" }, "go"],
    [{ "Cargo.toml": "[package]", "src/main.rs": "" }, "rust"],
    [{ "Gemfile": "", "main.rb": "" }, "ruby"],
    [{ "main.rb": "puts 1" }, "ruby"],
    [{ "index.php": "<?php echo 1;" }, "php"],
    [{ "Main.java": "class Main{}" }, "java"],
    [{ "Package.swift": "", "Sources/x/main.swift": "" }, "swift"],
    [{ "main.swift": "print(1)" }, "swift"],
    [{ "Makefile": "all:\n\tcc main.c" }, "c"],
    [{ "hello.c": "int main(){}" }, "c"],
    [{ "hello.cpp": "int main(){}" }, "c"],
    [{ "run.sh": "echo hi" }, "shell"],
  ] as [Record<string, string>, string][])("%j → %s", (files, id) => {
    expect(choose(files)).toBe(id);
    expect(runtimeById(id)!.detect(files)).toBe(true);
    expect(runtimeById(id)!.detect(Object.keys(files))).toBe(true);
  });
  it("a plain web page is not something to run; an explicit entry decides by extension", () => {
    expect(choose({ "index.html": "<h1>x</h1>", "style.css": "" })).toBeNull();
    expect(choose({ "main.py": "", "index.js": "" }, "main.py")).toBe("python");
    expect(choose({ "main.py": "", "tool.rb": "" }, "tool.rb")).toBe("ruby");
    expect(choose({ "deno.json": "{}", "x.ts": "" }, "x.ts")).toBe("deno");
  });
  it("every runtime has an id, label and binaries", () => {
    expect(new Set(RUNTIMES.map((r) => r.id)).size).toBe(RUNTIMES.length);
    for (const r of RUNTIMES) { expect(r.label).toBeTruthy(); expect(r.bins.length).toBeGreaterThan(0); }
  });
});

describe("argv plans", () => {
  it("python: plain script, and a venv only when requirements.txt exists", () => {
    expect(plan({ "main.py": "" })).toEqual({ run: ["python3", "-u", "main.py"] });
    const p = plan({ "requirements.txt": "requests", "app.py": "" });
    expect(p.install).toEqual([["python3", "-m", "venv", ".venv"], [".venv/bin/python", "-m", "pip", "install", "-q", "-r", "requirements.txt"]]);
    expect(p.run).toEqual([".venv/bin/python", "-u", "app.py"]);
    expect(planBinaries(runtimeById("python")!, p)).toEqual(["python3"]);
  });
  it("node: npm start (with install when there are dependencies), plain files, TypeScript", () => {
    expect(plan({ "package.json": JSON.stringify({ scripts: { start: "node s.js" }, dependencies: { a: "1" } }) })).toEqual({ install: [["npm", "install", "--no-audit", "--no-fund"]], run: ["npm", "run", "start"] });
    expect(plan({ "package.json": JSON.stringify({ scripts: { start: "node s.js" } }) })).toEqual({ install: undefined, run: ["npm", "run", "start"] });
    expect(plan({ "index.js": "" }).run).toEqual(["node", "index.js"]);
    expect(plan({ "index.ts": "" }).run).toEqual(["node", "--experimental-strip-types", "index.ts"]);
  });
  it("deno, bun, go, rust, ruby", () => {
    expect(plan({ "deno.json": "{}", "main.ts": "" }).run).toEqual(["deno", "run", "--allow-net", "--allow-read=.", "--allow-write=.", "--allow-env", "main.ts"]);
    expect(plan({ "bun.lock": "", "index.ts": "" }).run).toEqual(["bun", "run", "index.ts"]);
    expect(plan({ "go.mod": "module x", "main.go": "" }).run).toEqual(["go", "run", "."]);
    expect(plan({ "main.go": "" }).run).toEqual(["go", "run", "main.go"]);
    expect(plan({ "Cargo.toml": "", "src/main.rs": "" }).run).toEqual(["cargo", "run", "--quiet"]);
    expect(plan({ "main.rs": "" })).toEqual({ build: [["rustc", "-o", "main", "main.rs"]], run: ["./main"] });
    expect(plan({ "Gemfile": "", "main.rb": "" })).toEqual({ install: [["bundle", "install", "--quiet"]], run: ["bundle", "exec", "ruby", "main.rb"] });
    expect(plan({ "main.rb": "" }).run).toEqual(["ruby", "main.rb"]);
  });
  it("php: index.php is served on a free loopback port; other scripts run directly", () => {
    expect(plan({ "index.php": "" })).toEqual({ run: ["php", "-S", "127.0.0.1:0"], web: true });
    expect(plan({ "cli.php": "" }).run).toEqual(["php", "cli.php"]);
  });
  it("java (javac + java), swift, C, C++, Makefile", () => {
    expect(plan({ "Main.java": "class Main{}", "Util.java": "" })).toEqual({ build: [["javac", "-d", "out", "Main.java", "Util.java"]], run: ["java", "-cp", "out", "Main"] });
    expect(plan({ "Main.java": "package app;\nclass Main{}" }).run).toEqual(["java", "-cp", "out", "app.Main"]);
    expect(plan({ "Package.swift": "" }).run).toEqual(["swift", "run"]);
    expect(plan({ "main.swift": "" })).toEqual({ build: [["swiftc", "-o", "main", "main.swift"]], run: ["./main"] });
    expect(plan({ "a.c": "", "b.c": "" })).toEqual({ build: [["cc", "-O1", "-o", "main", "a.c", "b.c"]], run: ["./main"] });
    expect(plan({ "a.cpp": "" })).toEqual({ build: [["c++", "-std=c++17", "-O1", "-o", "main", "a.cpp"]], run: ["./main"] });
    expect(plan({ "Makefile": "run:\n\t./x" }).run).toEqual(["make", "run"]);
    expect(plan({ "Makefile": "all:\n\tcc main.c -o main" })).toEqual({ build: [["make"]], run: ["./main"] });
    expect(planBinaries(runtimeById("c")!, plan({ "a.cpp": "" }))).toEqual(["cc", "c++"]);
  });
  it("shell scripts run with bash and are flagged as shell", () => {
    const p = plan({ "run.sh": "echo hi" });
    expect(p).toEqual({ run: ["bash", "run.sh"], shell: true });
    expect(runtimeById("shell")!.shell).toBe(true);
  });
  it("argv only: entry names that look like flags are made explicit paths", () => {
    expect(runtimeById("python")!.plan({ "-c.py": "" }, "-c.py").run).toEqual(["python3", "-u", "./-c.py"]);
    for (const r of RUNTIMES) for (const s of planSteps(r.plan({ "main.py": "", "index.js": "", "main.go": "", "main.rs": "", "main.rb": "", "index.php": "", "Main.java": "", "main.swift": "", "main.c": "", "run.sh": "", "main.ts": "" }))) {
      expect(Array.isArray(s.argv)).toBe(true); expect(s.argv.every((a) => typeof a === "string")).toBe(true);
    }
  });
});

describe("helpers", () => {
  it("detects local server URLs (loopback only) and strips ANSI", () => {
    expect(detectServerUrl("Serving HTTP on 127.0.0.1 port 8123 (http://127.0.0.1:8123/) ...")).toBe("http://127.0.0.1:8123/");
    expect(detectServerUrl(" * Running on http://localhost:5000")).toBe("http://127.0.0.1:5000/");
    expect(detectServerUrl("listening on http://0.0.0.0:3000.")).toBe("http://127.0.0.1:3000/");
    expect(detectServerUrl("see https://example.com:8443/")).toBeNull();
    expect(stripAnsi("\x1b[31mred\x1b[0m plain")).toBe("red plain");
  });
});
