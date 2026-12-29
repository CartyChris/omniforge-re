import { describe, expect, it } from "vitest";
import { analyzeNames, NAMES_LIMITS, NamesError, type NameProgram } from "../src/analyze/names/scope";

/** Offsets of the identifiers in the same group as the one at `marker`, as the text of the source with those marked. */
const marks = (p: NameProgram, at: number) => { const g = p.at(at)!; return [...new Set(g.sites.map((s) => s.start))].sort((a, b) => a - b); };
const nth = (code: string, name: string, n: number) => { let i = -1; const re = new RegExp(`(?<![\\w$.])${name.replace("$", "\\$")}(?![\\w$])`, "g"); for (let m; (m = re.exec(code)); ) if (++i === n) return m.index; throw new Error(`no ${name} #${n}`); };
/** Which occurrences of `name` belong to the same variable as occurrence `n`. */
const same = (code: string, name: string, n: number) => { const p = analyzeNames(code); const set = new Set(marks(p, nth(code, name, n))); const out: number[] = []; for (let i = 0; ; i++) { try { if (set.has(nth(code, name, i))) out.push(i); } catch { return out; } } };
const fixed = (code: string, name: string, n = 0) => analyzeNames(code).at(nth(code, name, n))?.fixed;
const inFn = (body: string) => `!function(){${body}}()`;

describe("analyzeNames: which declaration an identifier refers to", () => {
  it("var is hoisted to the function, let and const stay in their block", () => {
    expect(same(inFn("a=1;{var a;a}a"), "a", 0)).toEqual([0, 1, 2, 3]);
    expect(same(inFn("let a;{let a;a}a"), "a", 0)).toEqual([0, 3]);
    expect(same(inFn("let a;{let a;a}a"), "a", 1)).toEqual([1, 2]);
    expect(same(inFn("for(let a=0;a<1;a++){a}let b;{const a=b}"), "a", 0)).toEqual([0, 1, 2, 3]);
  });
  it("switch cases share one scope, and the value tested is outside it", () => {
    expect(same(inFn("let a;switch(a){case 1:let a;case a:a}"), "a", 1)).toEqual([0, 1]);
    expect(same(inFn("let a;switch(a){case 1:let a;case a:a}"), "a", 2)).toEqual([2, 3, 4]);
  });
  it("a default value sees the parameters, not the body's variables", () => {
    const code = inFn("let a;function f(b=()=>a,c){var a;return a}");
    expect(same(code, "a", 0)).toEqual([0, 1]);
    expect(same(code, "a", 2)).toEqual([2, 3]);
    expect(same(inFn("function f(a,b=a){var a;return a}"), "a", 0)).toEqual([0, 1, 2, 3]); // the body's var a is the parameter
  });
  it("destructuring declares its targets; property names are not variables", () => {
    const code = inFn("const {a,b:c=d,[e]:f,...g}=h,[i,,j=a]=k;a;b;c");
    expect(same(code, "a", 0)).toEqual([0, 1, 2]);
    expect(same(code, "c", 0)).toEqual([0, 1]);
    const p = analyzeNames(code);
    expect(p.groups.map((g) => g.name)).toEqual(["a", "c", "f", "g", "i", "j"]);
    expect(p.at(nth(code, "b", 0))).toBeUndefined();
    expect(p.at(nth(code, "b", 1))).toBeUndefined(); // declared nowhere
  });
  it("labels, properties, methods, private names and meta properties are not variables", () => {
    const p = analyzeNames(inFn("a:for(;;){break a}x.a;({a:1,a(){}});class b{a=1;#a=2;a(){return #a in this}static a(){new.target}}"));
    expect(p.groups.map((g) => g.name)).toEqual(["b"]);
  });
  it("a named function expression sees its own name, and a class its own", () => {
    expect(same(inFn("let a;(function a(){a});a"), "a", 1)).toEqual([1, 2]);
    expect(same(inFn("function f(){return function a(){var a;a}}"), "a", 1)).toEqual([1, 2]);
    expect(same(inFn("class a{b(){return a}}new a"), "a", 0)).toEqual([0, 1, 2]);
    expect(same(inFn("let a;let c=class a extends a{};a"), "a", 1)).toEqual([1, 2]);
  });
  it("catch parameters, also with a var of the same name in the block", () => {
    expect(same(inFn("let a;try{}catch(a){a}a"), "a", 1)).toEqual([1, 2]);
    expect(same(inFn("try{}catch(a){var a=1;a}return a"), "a", 0)).toEqual([0, 1, 2, 3]);
    expect(same(inFn("let a;try{}catch{a}"), "a", 0)).toEqual([0, 1]);
  });
  it("class static blocks hold their own var", () => {
    expect(same(inFn("var a;class b{static{var a;a}}a"), "a", 1)).toEqual([1, 2]);
  });
  it("shorthand properties, computed keys and templates refer to variables", () => {
    expect(same(inFn("let a;({a,[a]:`${a}`,a:1}).a"), "a", 0)).toEqual([0, 1, 2, 3]);
    expect(same(inFn("let a;({a}=b);({a=1}=b);[a]=b;for(a of c);"), "a", 0)).toEqual([0, 1, 2, 3, 4]);
  });
});

describe("analyzeNames: names that must not change", () => {
  it("top-level names of a classic script, but not of a module or a CommonJS file", () => {
    expect(fixed("var a=1;function b(){}", "a")).toMatch(/top-level/);
    expect(fixed("let a=1;", "a")).toMatch(/top-level/);
    expect(fixed("import b from 'b';let a=1;", "a")).toBeUndefined();
    expect(analyzeNames("const a=require('x');exports.b=a").mode).toBe("commonjs");
    expect(fixed("const a=require('x');exports.b=a", "a")).toBeUndefined();
    // a UMD file also runs as a classic script
    const umd = "var a=require('x');typeof module!=='undefined'&&(module.exports=a)";
    expect(analyzeNames(umd).mode).toBe("script"); expect(fixed(umd, "a")).toMatch(/top-level/);
    expect(analyzeNames("var require=function(){};var a=require('x')").mode).toBe("script");
  });
  it("names declared by an export; names listed in one may change inside the file", () => {
    for (const code of ["export const a=1", "export function a(){}", "export class a{}", "export const {b:a,c:[d]}=x"]) expect(fixed(code, "a"), code).toMatch(/exported/);
    expect(fixed("export const {b:a,c:[d]}=x", "d")).toMatch(/exported/);
    expect(fixed("const a=1;export{a}", "a")).toBeUndefined();
    expect(analyzeNames("export {a} from 'x'").groups).toEqual([]);
  });
  it("everything a direct eval or a with can see", () => {
    const code = inFn("let a;function f(b){let c;eval(b);return d=>d}function g(e){return e}");
    for (const n of ["a", "f", "b", "c", "g"]) expect(fixed(code, n), n).toMatch(/eval/);
    for (const n of ["d", "e"]) expect(fixed(code, n), n).toBeUndefined();
    expect(fixed(inFn("let a;(0,eval)('a')"), "a")).toBeUndefined(); // indirect eval sees only global names
    expect(fixed(inFn("var a;with(b){a}"), "a")).toMatch(/with/);
  });
  it("arguments and eval as names", () => {
    expect(fixed(inFn("var arguments=1,a"), "arguments")).toMatch(/meaning of its own/);
    expect(fixed(inFn("var arguments=1,a"), "a")).toBeUndefined();
  });
  it("a function in a block of sloppy code whose name is used outside the block", () => {
    expect(fixed(inFn("{function a(){}}a()"), "a")).toMatch(/block/);
    expect(fixed(inFn("{function a(){}a()}"), "a")).toBeUndefined();
    expect(fixed(inFn("'use strict';let a;{function a(){}a()}a"), "a", 1)).toBeUndefined();
    expect(same(inFn("'use strict';let a;{function a(){}a()}a"), "a", 1)).toEqual([1, 2]);
    // the outer a may or may not be what the last a means, so it stays too
    const outer = inFn("var a;function f(){{function a(){}}return a}");
    expect(fixed(outer, "a", 0)).toMatch(/block/);
    expect(fixed(inFn("let a;{function a(){}}"), "a", 0)).toMatch(/block/);
    expect(fixed(inFn("if(b)function a(){}else{}return a"), "a")).toMatch(/block/);
  });
});

describe("analyzeNames: hostile and unusual input", () => {
  const code = (f: () => unknown) => { try { f(); } catch (e) { return e instanceof NamesError ? e.code : `other: ${e}`; } return "none"; };
  it("says why a file cannot be analysed", () => {
    expect(code(() => analyzeNames("var a = = 1"))).toBe("syntax");
    expect(code(() => analyzeNames(`"${"x".repeat(NAMES_LIMITS.chars)}"`))).toBe("too-large");
    expect(code(() => analyzeNames("function f(){import a from 'b'}"))).toBe("unsupported");
  });
  it("deep nesting ends in an answer or a reason, never an overflow", () => {
    expect(code(() => analyzeNames(`${"{".repeat(2_000)}${"}".repeat(2_000)}`))).toBe("too-complex");
    expect(code(() => analyzeNames(`${"(".repeat(200_000)}1${")".repeat(200_000)}`))).toBe("too-complex");
    expect(code(() => analyzeNames(`x=${"a+".repeat(1_000)}a`))).toBe("none");
  });
  it("many names under many scopes stop at a limit instead of filling the memory", () => {
    const names = Array.from({ length: 20_000 }, (_, i) => `q${i.toString(36)}`).join(";");
    expect(code(() => analyzeNames(inFn(`${"{".repeat(400)}${names}${"}".repeat(400)}`)))).toBe("too-complex");
    expect(code(() => analyzeNames(inFn(names)))).toBe("none");
  });
  it("names such as __proto__ and constructor are only names", () => {
    const p = analyzeNames(inFn("let constructor=1,__proto__=2,toString;constructor;hasOwnProperty"));
    expect(p.groups.map((g) => [g.name, !!g.fixed])).toEqual([["constructor", false], ["__proto__", true], ["toString", false]]);
  });
});
