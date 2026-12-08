import { describe, expect, it } from "vitest";
import {
  POLYGLOT_LANGS, adaptSourceForGodbolt, ansiSegments, detectRunLanguage, esmShUrl, godboltAsm, godboltHttpError, godboltRequest, godboltResult,
  isRemoteLang, runLangFromPath, langFromShebang, normalizeLang, pickCompiler, pickPolyglotEntry, reactImportMap, resolveVirtual, stripAnsiAll,
} from "../src/run/polyglot.js";

describe("language table and detection", () => {
  it("every language has a unique id, an entry with one of its extensions (or a known name) and godbolt ids only for remote engines", () => {
    const ids = POLYGLOT_LANGS.map((l) => l.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const l of POLYGLOT_LANGS) {
      expect(l.exts.some((e) => l.entry.toLowerCase().endsWith(e)), l.id).toBe(true);
      expect(!!l.godbolt, l.id).toBe(l.engine === "godbolt");
    }
    for (const id of ["python", "javascript", "typescript", "jsx", "sql", "lua", "ruby", "rust", "go", "c", "cpp", "zig", "java", "csharp", "kotlin", "swift", "haskell"]) expect(ids).toContain(id);
  });
  it("maps extensions, including the React and header cases", () => {
    expect(runLangFromPath("a/b/main.py")).toBe("python");
    expect(runLangFromPath("App.TSX")).toBe("jsx");
    expect(runLangFromPath("x.mts")).toBe("typescript");
    expect(runLangFromPath("lib.hpp")).toBe("cpp");
    expect(runLangFromPath("Program.cs")).toBe("csharp");
    expect(runLangFromPath("README")).toBeUndefined();
  });
  it("reads shebangs, including env -S and versioned interpreters", () => {
    expect(langFromShebang("#!/usr/bin/env python3\nprint(1)")).toBe("python");
    expect(langFromShebang("#!/usr/bin/python3.12")).toBe("python");
    expect(langFromShebang("#!/usr/bin/env -S node --no-warnings\n")).toBe("javascript");
    expect(langFromShebang("#!/usr/bin/env ruby")).toBe("ruby");
    expect(langFromShebang("#!/bin/sh")).toBeUndefined();
    expect(langFromShebang("print(1)")).toBeUndefined();
    expect(runLangFromPath("tool", "#!/usr/bin/env lua\nprint(1)")).toBe("lua");
  });
  it("detects a project's language: entry wins, React beats TS, majority otherwise", () => {
    expect(detectRunLanguage({ "main.ts": "", "App.tsx": "" })).toBe("jsx");
    expect(detectRunLanguage({ "main.ts": "", "App.tsx": "" }, "main.ts")).toBe("typescript");
    expect(detectRunLanguage({ "a.py": "", "b.py": "", "c.rb": "" })).toBe("python");
    expect(detectRunLanguage({ "main.cpp": "", "util.h": "" })).toBe("cpp");
    expect(detectRunLanguage({ script: new TextEncoder().encode("#!/usr/bin/env python3\n") })).toBe("python");
    expect(detectRunLanguage({ "notes.txt": "" })).toBeUndefined();
  });
  it("normalises names", () => {
    expect(normalizeLang("C++")).toBe("cpp"); expect(normalizeLang("py")).toBe("python"); expect(normalizeLang("C#")).toBe("csharp"); expect(normalizeLang("Rust")).toBe("rust"); expect(normalizeLang("cobol")).toBeUndefined();
    expect(isRemoteLang("rust")).toBe(true); expect(isRemoteLang("python")).toBe(false);
  });
  it("picks the entry file and fails clearly", () => {
    expect(pickPolyglotEntry("python", { "util.py": "", "main.py": "" })).toBe("main.py");
    expect(pickPolyglotEntry("python", { "src/app.py": "", "src/z.py": "" })).toBe("src/app.py");
    expect(pickPolyglotEntry("cpp", { "util.hpp": "", "prog.cpp": "" })).toBe("prog.cpp");
    expect(pickPolyglotEntry("java", { "Main.java": "", "Util.java": "" })).toBe("Main.java");
    expect(pickPolyglotEntry("rust", { "x.rs": "" }, "x.rs")).toBe("x.rs");
    expect(() => pickPolyglotEntry("rust", { "x.rs": "" }, "y.rs")).toThrow(/not among/);
    expect(() => pickPolyglotEntry("rust", { "a.py": "", "b.py": "" })).toThrow(/No Rust file/);
    expect(() => pickPolyglotEntry("klingon", {})).toThrow(/Unknown language/);
  });
});

describe("ANSI", () => {
  const rustErr = "\u001b[1m\u001b[91merror[E0308]\u001b[0m\u001b[1m: mismatched types\u001b[0m";
  it("strips colour, cursor and OSC sequences", () => {
    expect(stripAnsiAll(rustErr)).toBe("error[E0308]: mismatched types");
    expect(stripAnsiAll("a\u001b[2Kb\u001b]0;title\u0007c")).toBe("abc");
  });
  it("splits SGR into styled segments", () => {
    expect(ansiSegments(rustErr)).toEqual([{ text: "error[E0308]", bold: true, fg: "bright-red" }, { text: ": mismatched types", bold: true }]);
    expect(ansiSegments("plain")).toEqual([{ text: "plain" }]);
    expect(ansiSegments("\u001b[38;2;255;0;16mx\u001b[39my")).toEqual([{ text: "x", fg: "#ff0010" }, { text: "y" }]);
    expect(ansiSegments("\u001b[32mok\u001b[0m done")).toEqual([{ text: "ok", fg: "green" }, { text: " done" }]);
  });
});

describe("Compiler Explorer mapping", () => {
  it("builds exactly the documented execute request, with extra files only when present", () => {
    expect(godboltRequest("rust", 'fn main(){println!("hi {}", 6*7);}')).toEqual({
      source: 'fn main(){println!("hi {}", 6*7);}',
      options: { userArguments: "", executeParameters: { args: [], stdin: "" }, compilerOptions: { executorRequest: true }, filters: { execute: true }, tools: [] },
      lang: "rust", allowStoreCodeDebug: false,
    });
    const r = godboltRequest("cpp", "int main(){}", { "util.h": "int x;" }, { args: ["a b"], stdin: "in", compilerArgs: "-O2" });
    expect(r.lang).toBe("c++");
    expect(r.files).toEqual([{ filename: "util.h", contents: "int x;" }]);
    expect(r.options).toMatchObject({ userArguments: "-O2", executeParameters: { args: ["a b"], stdin: "in" } });
    const asm = godboltRequest("c", "int f(){return 1;}", {}, { asm: true });
    expect(asm.options).not.toHaveProperty("executeParameters");
    expect(asm.options.filters).toMatchObject({ intel: true, labels: true, directives: true });
    expect(() => godboltRequest("python", "")).toThrow(/does not run on Compiler Explorer/);
  });
  it("picks the default compiler when it executes, otherwise the newest stable of its family", () => {
    const list = [
      { id: "r1890", name: "rustc 1.89.0", supportsExecute: true, semver: "1.89.0", instructionSet: "amd64" },
      { id: "r1900", name: "rustc 1.90.0", supportsExecute: true, semver: "1.90.0", instructionSet: "amd64" },
      { id: "r11000", name: "rustc 1.100.0", supportsExecute: true, semver: "1.100.0", instructionSet: "amd64" },
      { id: "nightly", name: "rustc nightly", supportsExecute: true, semver: "nightly", instructionSet: "amd64" },
      { id: "rnoexec", name: "rustc 1.200.0", supportsExecute: false, semver: "1.200.0" },
      { id: "arm-r1990", name: "aarch64 rustc 1.99", supportsExecute: true, semver: "1.99.0", instructionSet: "aarch64" },
    ];
    expect(pickCompiler(list, "r1890")?.id).toBe("r1890");
    expect(pickCompiler(list, "rnoexec")?.id).toBe("r11000"); // numeric, not lexical: 1.100 > 1.90
    expect(pickCompiler(list)?.id).toBe("r11000");
    expect(pickCompiler([{ id: "x", name: "x trunk", supportsExecute: true }])?.id).toBe("x");
    expect(pickCompiler([{ id: "x", name: "x", supportsExecute: false }])).toBeUndefined();
  });
  it("maps a successful run", () => {
    const r = godboltResult({ code: 3, didExecute: true, stdout: [{ text: "hi 42" }], stderr: [{ text: "warn" }], buildResult: { code: 0, stdout: [], stderr: [] } }, "rustc 1.100.0", 900);
    expect(r).toMatchObject({ stdout: "hi 42\n", stderr: "warn\n", code: 3, engine: "Compiler Explorer · rustc 1.100.0", durationMs: 900, build: { code: 0, stderr: "" } });
  });
  it("maps a build failure with ANSI-free compiler errors and the compiler's exit code", () => {
    const r = godboltResult({ code: -1, didExecute: false, stdout: [], stderr: [{ text: "Build failed" }], buildResult: { code: 1, stderr: [{ text: "\u001b[1m\u001b[91merror[E0308]\u001b[0m: mismatched types" }, { text: " --> <source>:1:25" }] } }, "rustc", 10);
    expect(r.code).toBe(1);
    expect(r.stdout).toBe("");
    expect(r.stderr).toBe("error[E0308]: mismatched types\n --> <source>:1:25\nBuild failed (exit 1).\n");
    expect(r.build?.stderr).not.toContain("\u001b");
  });
  it("reports timeouts and truncation honestly", () => {
    expect(godboltResult({ didExecute: true, code: -1, stdout: [{ text: "x" }], timedOut: true, truncated: true }, "c", 1).stderr).toMatch(/ran too long[\s\S]*truncated/);
    expect(godboltResult({ didExecute: false, timedOut: true }, "c", 1)).toMatchObject({ timedOut: true, code: -1, stderr: "Timed out.\n" });
  });
  it("extracts assembly and errors", () => {
    expect(godboltAsm({ code: 0, asm: [{ text: "square:" }, { text: "  ret" }] })).toEqual({ asm: "square:\n  ret", ok: true });
    expect(godboltAsm({ code: 1, asm: [], stderr: [{ text: "<source>:1: error" }] })).toEqual({ asm: "<source>:1: error\n", ok: false });
  });
  it("explains rate limits and server errors", () => {
    expect(godboltHttpError(429, "30")).toMatch(/rate-limiting.*30 s/);
    expect(godboltHttpError(429)).toMatch(/wait a minute/);
    expect(godboltHttpError(503)).toMatch(/overloaded/);
  });
  it("adapts Java's public main class and says so", () => {
    const { source, notes } = adaptSourceForGodbolt("java", "public final class Main {\n  public static void main(String[] a) {}\n}\npublic interface X {}\n");
    expect(source).toBe("final class Main {\n  public static void main(String[] a) {}\n}\ninterface X {}\n");
    expect(notes[0]).toMatch(/2 top-level types/);
    expect(adaptSourceForGodbolt("rust", "pub fn main(){}")).toEqual({ source: "pub fn main(){}", notes: [] });
  });
});

describe("browser JS module helpers", () => {
  it("maps bare imports to esm.sh with one pinned React", () => {
    expect(esmShUrl("react")).toBe("https://esm.sh/react@19.2.0");
    expect(esmShUrl("react-dom/client")).toBe("https://esm.sh/react-dom@19.2.0/client");
    expect(esmShUrl("lodash-es")).toBe("https://esm.sh/lodash-es?external=react,react-dom");
    expect(esmShUrl("@tanstack/react-query@5/build")).toBe("https://esm.sh/@tanstack/react-query@5/build?external=react,react-dom");
    expect(reactImportMap().imports["react/"]).toBe("https://esm.sh/react@19.2.0/");
  });
  it("resolves relative imports in the virtual tree", () => {
    const files = { "src/main.ts": "", "src/util.ts": "", "src/lib/index.tsx": "", "data.json": "" };
    expect(resolveVirtual(files, "src/main.ts", "./util")).toBe("src/util.ts");
    expect(resolveVirtual(files, "src/main.ts", "./util.js")).toBe("src/util.ts");
    expect(resolveVirtual(files, "src/main.ts", "./lib")).toBe("src/lib/index.tsx");
    expect(resolveVirtual(files, "src/main.ts", "../data.json")).toBe("data.json");
    expect(resolveVirtual(files, "src/main.ts", "./missing")).toBeUndefined();
  });
});

// Opt-in: calls the real Compiler Explorer API (OMNIFORGE_LIVE_GODBOLT=1; behind a proxy also NODE_USE_ENV_PROXY=1).
describe.skipIf(!process.env.OMNIFORGE_LIVE_GODBOLT)("Compiler Explorer, live", () => {
  it("picks a Rust compiler from the live list and runs a program through it", async () => {
    const h = { accept: "application/json" };
    const langs = (await (await fetch("https://godbolt.org/api/languages?fields=id,defaultCompiler", { headers: h })).json()) as { id: string; defaultCompiler: string }[];
    const list = await (await fetch("https://godbolt.org/api/compilers/rust?fields=id,name,lang,supportsExecute,semver,instructionSet", { headers: h })).json();
    const c = pickCompiler(list, langs.find((l) => l.id === "rust")?.defaultCompiler)!;
    expect(c.supportsExecute).toBe(true);
    const r = await fetch(`https://godbolt.org/api/compiler/${c.id}/compile`, { method: "POST", headers: { ...h, "content-type": "application/json" }, body: JSON.stringify(godboltRequest("rust", 'fn main(){println!("hi {}", 6*7);}')) });
    expect(godboltResult(await r.json(), c.name, 0)).toMatchObject({ stdout: "hi 42\n", code: 0 });
  }, 60_000);
});
