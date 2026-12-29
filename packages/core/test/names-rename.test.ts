import { afterEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { loadOxc, oxcAvailable, setForceAcorn } from "../src/analyze/parse-program";
import { isSafeIdentifier, renameBindings, verifySameProgram } from "../src/analyze/names/rename";
import { analyzeNames, NAMES_LIMITS, NamesError } from "../src/analyze/names/scope";

/** Rename by old name: every variable called `a` is asked to become map.a. */
const byName = (code: string, map: Record<string, string>) => { const p = analyzeNames(code); return renameBindings(p, p.groups.filter((g) => Object.hasOwn(map, g.name)).map((g) => [g.id, map[g.name]!] as const)); };
const out = (code: string, map: Record<string, string>) => { const r = byName(code, map); expect(r.error).toBeUndefined(); return r.code; };
const wrap = (b: string) => `!function(){${b}}()`;
const fn = (b: string, map: Record<string, string>) => out(wrap(b), map).slice("!function(){".length, -"}()".length);

describe("renameBindings: the text it writes", () => {
  it("keeps everything that is not the variable: comments, strings, properties, labels, spacing", () => {
    expect(fn("var a = 1; /* a */ a:for(;;){ b.a = 'a' + a; break a }", { a: "count" })).toBe("var count = 1; /* a */ a:for(;;){ b.a = 'a' + count; break a }");
  });
  it("expands shorthand, and uses it where the new name is the property's", () => {
    expect(fn("var a,b;return {a,b:b,c:a}", { a: "user", b: "b2" })).toBe("var user,b2;return {a: user,b:b2,c:user}");
    expect(fn("var {a,b:t=1,c:{d:e}}=x;({a}=x);({a=2}=x)", { a: "user", t: "b", e: "d" })).toBe("var {a: user,b=1,c:{d}}=x;({a: user}=x);({a: user=2}=x)");
    expect(fn("var {b /* why */: t}=x", { t: "b" })).toBe("var {b /* why */: b}=x"); // a comment is never dropped
  });
  it("__proto__ keeps its two meanings", () => {
    expect(fn("var a=1;return {__proto__:a}", { a: "__proto__" })).toBe("var a=1;return {__proto__:a}");
    expect(fn("var __proto__=1;return {__proto__}", { __proto__: "value" })).toBe("var __proto__=1;return {__proto__}");
  });
  it("imports and exports keep their outer names", () => {
    expect(out("import a,{b,c as d,default as e}from'x';import*as f from'y';export{a,b as g,d as default};export{h}from'z';export const i=e(f)", { a: "main", b: "g", d: "c", e: "fallback", f: "all", h: "no", i: "no" }))
      .toBe("import main,{b as g,c,default as fallback}from'x';import*as all from'y';export{main as a,g,c as default};export{h}from'z';export const i=fallback(all)");
  });
  it("handles identifiers written with escapes", () => {
    expect(fn("var \\u0061=1;return {a,\\u0061}", { a: "value" })).toBe("var value=1;return {a: value,\\u0061: value}");
  });
});

describe("renameBindings: names that would change the meaning get a number, or are refused", () => {
  it("a name declared in the same place", () => {
    expect(fn("var a,b;a+b", { a: "b" })).toBe("var b2,b;b2+b");
    expect(fn("var a,b;a+b", { a: "x", b: "x" })).toBe("var x,x2;x+x2");
    expect(fn("function f(a){var b;let c}", { a: "b" })).toBe("function f(b2){var b;let c}"); // the parameter would give b its value
    expect(fn("function f(a){let b}", { b: "a" })).toBe("function f(a){let a2}");
    expect(fn("try{}catch(a){let b}", { b: "a" })).toBe("try{}catch(a){let a2}");
  });
  it("a name the code below uses from further out, or a global", () => {
    expect(fn("var b;function f(a){return a+b}", { a: "b" })).toBe("var b;function f(b2){return b2+b}");
    expect(fn("function f(a){return ()=>document.x+a}", { a: "document" })).toBe("function f(document2){return ()=>document.x+document2}");
  });
  it("a name declared between the variable and its use", () => {
    expect(fn("var a;function f(b){return a}", { a: "b" })).toBe("var b2;function f(b){return b2}");
    expect(fn("{let b;{var a}}", { a: "b" })).toBe("{let b;{var b2}}");
    expect(fn("var a;function f(b){return b}a", { a: "b" })).toBe("var b;function f(b){return b}b"); // no clash: f does not use a
  });
  it("refuses reserved words, values, and anything that is not a plain identifier", () => {
    for (const bad of ["class", "let", "await", "async", "undefined", "arguments", "eval", "__proto__", "NaN", "a-b", "1a", "", "a b", "a;alert(1)", "ab\u200d", "é", "x".repeat(65)]) {
      const r = byName(wrap("var a;a"), { a: bad });
      expect([bad, r.code, r.applied.length, r.refused.length]).toEqual([bad, wrap("var a;a"), 0, 1]);
      expect(isSafeIdentifier(bad)).toBe(false);
    }
  });
  it("refuses fixed names and names that are not there, with the reason", () => {
    const r = byName("var a;", { a: "count" });
    expect(r).toMatchObject({ code: "var a;", ok: true, applied: [], refused: [{ from: "a", wanted: "count", why: expect.stringMatching(/top-level/) }] });
    expect(renameBindings("let a", [[99, "count"]]).refused[0]!.why).toMatch(/no such name/);
  });
  it("reports each rename with its line and number of uses", () => {
    expect(byName("!function(){\n var a;\n a+a }()", { a: "count" }).applied).toEqual([{ id: 18, from: "a", to: "count", line: 2, refs: 2 }]);
  });
});

describe("verifySameProgram", () => {
  const ok = (a: string, b: string) => verifySameProgram(a, b).ok;
  it("accepts a program where only variable names differ", () => {
    expect(ok(wrap("var a=1;return {a}"), wrap("var b=1;return {a:b}"))).toBe(true);
    expect(ok("import {a} from 'x';let b=a", "import {a as c} from 'x';let d=c")).toBe(true);
  });
  it.each([
    ["another property", "var a;return a.b", "var a;return a.c"], ["another key", "var a;return {a}", "var b;return {b}"],
    ["another string", "return 'a'", "return 'b'"], ["another number form", "return 10", "return 1e1"], ["another regular expression", "return /a/g", "return /a/i"], ["another operator", "return 1+1", "return 1-1"],
    ["another template", "return `a`", "return `b`"], ["another global", "return a", "return b"], ["a captured global", "var a;return b", "var b;return b"],
    ["another variable", "var a,b;return a", "var a,b;return b"], ["two variables made one", "var a;{let b;b}", "var a;{let b;a}"], ["a removed statement", "var a;a;a", "var a;a"],
    ["another label", "a:for(;;)break a", "b:for(;;)break b"], ["the meaning of __proto__", "var __proto__;return {__proto__}", "var __proto__;return {__proto__:__proto__}"],
    ["a private name", "class a{#b=1}", "class a{#c=1}"], ["not JavaScript", "var a", "var ="],
  ])("rejects %s", (_n, a, b) => { expect(ok(wrap(a), wrap(b))).toBe(false); });
  it("rejects changed exports and changed top-level names of a script", () => {
    expect(ok("let a;export{a}", "let b;export{b}")).toBe(false);
    expect(ok("import {a} from 'x'", "import {b} from 'x'")).toBe(false);
    expect(ok("export const a=1", "export const b=1")).toBe(false);
    expect(ok("var a=1", "var b=1")).toBe(false);
  });
});

/* ---- the property that matters: a renamed program does the same thing ---- */

/** A small seeded generator (mulberry32), so a failure can be repeated. */
const rng = (seed: number) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const POOL = ["a", "b", "c", "d", "e"];

/** A random program over five names, so shadowing, capture, hoisting and shorthand all happen constantly. It logs what it does. */
function program(r: () => number): string {
  const pick = <T,>(xs: T[]) => xs[Math.floor(r() * xs.length)]!; const v = () => pick(POOL);
  let budget = 60;
  const expr = (d: number): string => {
    if (d <= 0 || --budget < 0) return pick([v, () => String(Math.floor(r() * 9)), v])();
    return pick([
      () => v(), () => `(${expr(d - 1)}+${expr(d - 1)})`, () => `(${v()}=${expr(d - 1)})`, () => `{${v()}}`.replace(/^/, "(").concat(")"), () => `({${v()},b:${expr(d - 1)}}).b`, () => `({${v()}:${v()}})`,
      () => `(typeof ${v()})`, () => `call(${v()},${expr(d - 1)})`, () => `(${v()}=>${expr(d - 1)})(${expr(d - 1)})`, () => `(function ${r() < 0.5 ? v() : ""}(${v()},${v()}=${expr(d - 1)}){${body(d - 1)}})(${expr(d - 1)})`,
      () => `(({${v()},b:${v()}=${expr(d - 1)},...${v()}})=>{${body(d - 1)}})({a:1,c:${expr(d - 1)}})`, () => `[${v()},${expr(d - 1)}][0]`, () => `(class ${r() < 0.5 ? v() : ""}{static c=${expr(d - 1)};static{${body(d - 2)}}}).c`, () => `\`\${${expr(d - 1)}}\``, () => `({[${expr(d - 1)}]:1})`,
    ])();
  };
  const decl = (d: number) => pick([
    () => `var ${v()}=${expr(d - 1)}`, () => `let ${v()}=${expr(d - 1)}`, () => `const ${v()}=${expr(d - 1)}`, () => `var ${v()}`, () => `var {${v()},c:${v()}=${expr(d - 1)}}={a:${expr(d - 1)},b:2}`, () => `let [${v()},${v()}]=[${expr(d - 1)},3]`,
  ])();
  const stmt = (d: number): string => {
    if (d <= 0 || --budget < 0) return `log(${v()})`;
    return pick([
      () => decl(d), () => decl(d), () => `log(${expr(d)})`, () => `log(${expr(d)})`, () => expr(d).replace(/^/, "0,"), () => `{${body(d - 1)}}`, () => `if(${expr(d - 1)}){${body(d - 1)}}else{${body(d - 1)}}`,
      () => `function ${v()}(${v()}${r() < 0.4 ? `,${v()}=${expr(d - 1)}` : ""}){${body(d - 1)}}`, () => `for(let ${v()}=0,n=0;n<2;n++){${body(d - 1)}}`, () => `for(var ${v()} of [1,2]){${body(d - 1)}}`, () => `for(const ${v()} in {a:1}){${body(d - 1)}}`,
      () => `try{${body(d - 1)};throw ${expr(d - 1)}}catch(${v()}){${body(d - 1)}}`, () => `try{${body(d - 1)}}catch{${body(d - 1)}}finally{${body(d - 1)}}`, () => `${v()}:for(;;){${body(d - 1)};break}`, () => `switch(${expr(d - 1)}){case ${expr(d - 1)}:${body(d - 1)};default:${body(d - 1)}}`,
      () => `class ${v()}{constructor(${v()}){log(${v()})}static a(){${body(d - 1)}}}`, () => `({${v()}}={a:1,b:2,c:3})`, () => `return ${expr(d - 1)}`,
    ])();
  };
  const body = (d: number): string => Array.from({ length: 1 + Math.floor(r() * 3) }, () => stmt(d)).join(";\n");
  return `${r() < 0.3 ? "'use strict';" : ""}(function(${v()}){${r() < 0.2 ? "'use strict';" : ""}${body(3)};\n${body(2)}})(7)`;
}

/** What a program does: everything it logs, and the kind of error that ends it (an error's message may contain a variable's name). */
function run(code: string): string {
  const log: string[] = []; let steps = 0;
  const show = (x: any, d = 0): string => (typeof x === "function" ? `function/${x.length}` : typeof x === "symbol" ? "symbol" : x && typeof x === "object" && d < 3 ? `{${Object.keys(x).map((k) => `${k}:${show(x[k], d + 1)}`)}}` : typeof x + String(x && typeof x === "object" ? "" : x));
  // names of functions, functions turned into text and names in the engine's own messages are the part a rename may change
  const quiet = (s: string) => s.replace(/\b(\w*Error): [^]*/g, "$1").replace(/(?:async )?(?:function|class)\b[^]*|\([^()]*\)=>[^]*|[a-z]\w*=>[^]*/g, "source");
  const g: Record<string, unknown> = { log: (x: unknown) => { if (++steps > 300) throw new RangeError("steps"); log.push(quiet(show(x))); }, call: (f: any, x: unknown) => { if (++steps > 300) throw new RangeError("steps"); return typeof f === "function" ? f(x) : f; } };
  try { log.push(`end ${quiet(show(vm.runInNewContext(code, g, { timeout: 2_000 })))}`); } catch (e) { log.push(`throws ${(e as Error)?.name ?? quiet(show(e))}`); }
  for (const k of Object.keys(g).sort()) if (k !== "log" && k !== "call") log.push(`global ${k}=${quiet(show(g[k]))}`);
  return log.join("\n");
}

describe("a renamed program does the same as the original", () => {
  it("holds for 600 random programs and random names", () => {
    let checked = 0, renamed = 0, numbered = 0;
    for (let seed = 1; checked < 600 && seed < 6_000; seed++) {
      const r = rng(seed); const code = program(r);
      try { new vm.Script(code); } catch { continue; } // the generator does not avoid every early error
      let p; try { p = analyzeNames(code); } catch (e) { if (e instanceof NamesError && e.code === "syntax") continue; throw e; } // engines take a little more than the parser does
      const names = [...POOL, "log", "x", "call", "y"];
      const res = renameBindings(p, p.groups.map((g) => [g.id, names[Math.floor(r() * names.length)]!] as const));
      if (!res.ok) throw new Error(`seed ${seed}: ${res.error}\n${code}`);
      if (run(res.code) !== run(code)) throw new Error(`seed ${seed} behaves differently\n--- before\n${code}\n${run(code)}\n--- after\n${res.code}\n${run(res.code)}`);
      checked++; renamed += res.applied.length; numbered += res.applied.filter((a) => /\d$/.test(a.to)).length;
    }
    expect(checked).toBe(600); expect(renamed).toBeGreaterThan(2_000); expect(numbered).toBeGreaterThan(300);
  }, 60_000);

  const fixture = (n: string) => readFileSync(fileURLToPath(new URL(`./fixtures/retire/${n}`, import.meta.url)), "utf8");
  it("holds for lodash with every variable renamed", () => {
    const code = fixture("lodash-4.17.4.min.js"); const p = analyzeNames(code);
    const r = renameBindings(p, p.groups.map((g) => [g.id, `name_${g.name}`] as const));
    expect(r.error).toBeUndefined(); expect(r.applied.length).toBeGreaterThan(1_500);
    const use = (src: string) => { const g: any = {}; g.window = g.self = g; g.global = g; vm.runInNewContext(src, g); const _ = g._; return JSON.stringify([_.chunk([1, 2, 3, 4, 5], 2), _.groupBy([1.2, 1.8, 2.1], Math.floor), _.template("hi <%= who %>")({ who: "you" }), _.camelCase("some-long name"), _.merge({ a: { b: 1 } }, { a: { c: [2] } }), _([3, 1, 2]).sortBy().map((n: number) => n * 2).value()]); };
    expect(use(r.code)).toBe(use(code));
  }, 60_000);
  it("jQuery passes the check with every variable renamed", () => {
    const code = fixture("jquery-1.12.4.min.js"); const p = analyzeNames(code);
    const r = renameBindings(p, p.groups.map((g) => [g.id, "value"] as const));
    expect(r.error).toBeUndefined(); expect(r.applied.length).toBeGreaterThan(1_000);
    expect(() => new vm.Script(r.code)).not.toThrow();
  }, 60_000);
});

const fixtureText = () => "import a,{b as c}from'x';const d=async({e,f:[g=1]},...h)=>{try{for await(const i of h)await i(e,g)}catch(j){var k={a,c};return`${k?.a}`}finally{l:for(;;)break l}};class m extends a{#n=1;static o=()=>m;p(){return super.p(this.#n)}}export{d as q,m};export default function*(r){yield*r}";
describe("hostile input", () => {
  it("cut-off and altered files give a result or a stated reason", () => {
    const base = fixtureText(); const r = rng(42); let parsed = 0;
    for (let i = 0; i < 400; i++) {
      let code = base;
      if (i % 2) code = base.slice(0, Math.floor(r() * base.length));
      else for (let k = 0; k < 3; k++) { const at = Math.floor(r() * code.length); code = code.slice(0, at) + String.fromCharCode(32 + Math.floor(r() * 95)) + code.slice(at + 1); }
      try { const p = analyzeNames(code); const x = renameBindings(p, p.groups.map((g) => [g.id, POOL[Math.floor(r() * 5)]!] as const)); expect(x.error).toBeUndefined(); parsed++; } catch (e) { if (!(e instanceof NamesError)) throw e; }
    }
    expect(parsed).toBeGreaterThan(20);
  });
});

/* ---- the tree oxc-parser returns. The package is not on every machine; CI has it. ---- */
const hasOxc = await loadOxc();
describe("a syntax tree shaped as oxc-parser documents it (plain objects, extra fields)", () => {
  const like = (n: any): any => {
    if (Array.isArray(n)) return n.map(like);
    if (!n || typeof n !== "object" || n instanceof RegExp) return n;
    const o: any = Object.fromEntries(Object.entries(n).map(([k, v]) => [k, like(v)]));
    if (n.type === "Program") return { hashbang: { type: "Hashbang", value: "/usr/bin/env node", start: 0, end: 0 }, comments: [], ...o };
    if (n.type === "ImportDeclaration" || n.type === "ImportExpression") return { ...o, phase: null, options: o.options ?? null };
    if (/^(?:Class(?:Declaration|Expression)|MethodDefinition|PropertyDefinition)$/.test(n.type)) return { decorators: [], ...o };
    return o;
  };
  it("gives the same variables", () => {
    for (const code of [fixtureText(), "import a from'b'with{type:'json'};import('c');const d=/a/u,e=1n;"]) {
      const p = analyzeNames(code); const q = analyzeNames(code, { ast: like(p.ast), parser: "oxc", module: true });
      const all = (x: typeof p) => x.groups.map((g) => [g.id, g.name, g.kind, g.fixed, g.sites.map((s) => s.start)]);
      expect(all(q)).toEqual(all(p)); expect(q.groups.length).toBeGreaterThan(2);
    }
  });
  it("stops at syntax it does not know, and at positions that do not fit the text", () => {
    const code = "import 'x';let a=1"; const tree = () => like(analyzeNames(code).ast); const run = (ast: any) => () => analyzeNames(code, { ast, parser: "oxc", module: true });
    const jsx = tree(); jsx.body[1].declarations[0].init = { type: "JSXElement", start: 0, end: 1 }; expect(run(jsx)).toThrow(/JSXElement/);
    const off = tree(); off.body[1].declarations[0].id.start++; expect(run(off)).toThrow(/positions/);
  });
});
describe.runIf(hasOxc)("with oxc-parser's syntax tree", () => {
  afterEach(() => setForceAcorn(false));
  it("finds the same variables as with acorn, and renames them the same way", () => {
    const names = [fixtureText(), "#!/usr/bin/env node\nconst a=require('x');exports.b=(c,{d})=>/a/u.test(c)?10n:d", wrap("{function a(){}}var é='😀',b=1;return {b}"), readFileSync(fileURLToPath(new URL("./fixtures/retire/lodash-4.17.4.min.js", import.meta.url)), "utf8")];
    for (const code of names) {
      setForceAcorn(false); expect(oxcAvailable()).toBe(true);
      const viaOxc = analyzeNames(code); expect(viaOxc.parser).toBe("oxc");
      const all = (p: typeof viaOxc) => p.groups.map((g) => [g.id, g.name, g.kind, g.fixed, g.sites.map((s) => s.start).sort((x, y) => x - y)]);
      const renamed = renameBindings(viaOxc, viaOxc.groups.map((g) => [g.id, `v_${g.id}`] as const)); expect(renamed.error).toBeUndefined();
      setForceAcorn(true);
      const viaAcorn = analyzeNames(code); expect(viaAcorn.parser).toBe("acorn");
      expect(all(viaOxc)).toEqual(all(viaAcorn));
      expect(renamed.code).toBe(renameBindings(viaAcorn, viaAcorn.groups.map((g) => [g.id, `v_${g.id}`] as const)).code);
    }
  });
});

it("checks a renamed file that grew past the size limit for the original", () => {
  // just under the limit; the longer names make it larger, which used to fail the check
  const one = "!function(){var a=1;return a+a+a+a+a+a+a+a}();\n", code = one + `/*${"x".repeat(NAMES_LIMITS.chars - one.length - 10)}*/`, r = byName(code, { a: "aMuchLongerName" });
  expect(r.error).toBeUndefined(); expect(r.code.length).toBeGreaterThan(NAMES_LIMITS.chars); expect(() => analyzeNames(r.code)).toThrow(/limit for renaming is 1,500,000/);
});
