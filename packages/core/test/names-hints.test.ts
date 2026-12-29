import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { analyzeNames } from "../src/analyze/names/scope";
import { isShortName, suggestNames, toIdentifier } from "../src/analyze/names/hints";
import { looksMinified, readableNames } from "../src/analyze/names/index";

const wrap = (b: string) => `!function(){${b}}()`;
/** The suggestions for a function body, as old → new. */
const names = (body: string) => Object.fromEntries(suggestNames(analyzeNames(wrap(body))).map((s) => [s.from, s.to]));

describe("suggestNames: names the code gives away", () => {
  it.each<[string, string, Record<string, string>]>([
    ["require", `const n=require("express"),t=require("./lib/user-service.js"),r=require("@scope/date-utils"),o=require("node:fs"),i=require("./widgets/index.js")`, { n: "express", t: "userService", r: "dateUtils", o: "fs", i: "widgets" }],
    ["elements", `var t=document.getElementById("cart"),e=document.querySelector("form .cart-item"),r=document.querySelectorAll("li"),n=document.createElement("canvas"),o=n.getContext("2d")`, { t: "cartElement", e: "cartItemElement", r: "liElements", n: "canvasElement", o: "context" }],
    ["a property", `var n=e.userName,r=e.items||[],o=e?.id,i=void 0===e.size?1:e.size,a=e["page-title"]`, { n: "userName", r: "items", o: "id", i: "size", a: "pageTitle" }],
    ["destructuring", `function f({userName:e,items:t=[],id:n,"data-x":r}){}`, { e: "userName", t: "items", n: "id", r: "dataX" }],
    ["fetch", `async function f(){const e=await fetch("/x");const t=await e.json()}fetch("/y").then(n=>n.json()).then(r=>r).catch(o=>o)`, { e: "response", t: "data", n: "response", r: "data", o: "error" }],
    ["events", `x.addEventListener("click",function(e){});y.onkeydown=t=>{};z({onClick:n=>{}})`, { e: "event", t: "event", n: "event" }],
    ["state", `const [e,t]=(0,r.useState)(0);const [n,o]=useState(1);z({count:n});const [i,a]=useReducer(b,1)`, { e: "state", t: "setState", n: "count", o: "setCount", i: "state", a: "dispatch" }],
    ["components", `function e(){}(0,q.jsx)(e,{});r.createElement(e,null);var r=1`, { e: "Component", r: "React" }],
    ["displayName", `var e=z();e.displayName="PriceTag"`, { e: "PriceTag" }],
    ["this", `var e=this`, { e: "self" }],
    ["loops", `for(var e=0;e<9;e++)for(let t=0;t<9;++t)for(let n=0;n<9;n++);for(const r in x);for(const o of x);`, { e: "i", t: "j", n: "k", r: "key", o: "item" }],
    ["catch", `try{}catch(e){}`, { e: "error" }],
    ["constructor fields", `class A{constructor(e,t){this.userName=e;this.x=t}}`, { e: "userName" }],
    ["callbacks", `x.map((e,t)=>e);x.reduce((n,r)=>n+r,0);new Promise((o,i)=>o())`, { e: "item", t: "index", n: "accumulator", r: "item", o: "resolve", i: "reject" }],
    ["new", `var e=new Map,t=new URL(x),n=new q.IntersectionObserver(x)`, { e: "map", t: "url", n: "intersectionObserver" }],
  ])("%s", (_n, body, want) => { expect(names(body)).toEqual(want); });

  it("imports, exports and globals passed in", () => {
    const of = (code: string) => Object.fromEntries(suggestNames(analyzeNames(code)).map((s) => [s.from, s.to]));
    expect(of(`import e,{useMemo as t,default as n}from"react";import*as r from"lodash";const o=1;export{o as Button}`)).toEqual({ e: "React", t: "useMemo", n: "React", r: "lodash", o: "Button" });
    expect(of(`!function(e,t,n){}(window,document,jQuery)`)).toEqual({ e: "window", t: "document", n: "$" });
    expect(of(`!function(){function e(){}window.Shop=e}()`)).toEqual({ e: "Shop" });
  });
  it("a bundler's module wrappers, only when a function in the list behaves like one", () => {
    const pack = `(self.webpackChunk=self.webpackChunk||[]).push([[1],{123:(e,t,n)=>{n.r(t);n.d(t,{Button:()=>r});var r=()=>n(7)},124:function(o,i){o.exports=1}}])`;
    expect(Object.fromEntries(suggestNames(analyzeNames(pack)).map((s) => [s.from, s.to]))).toEqual({ e: "module", t: "exports", n: "require", r: "Button", o: "module", i: "exports" });
    expect(names(`z({1:(e,t)=>e+t,2:(n,r)=>n-r})`)).toEqual({});
    expect(names(`z([function(e,t,n){var r=n(1)},function(o){o.x=1}])`)).toEqual({ e: "module", t: "exports", n: "require", o: "module" });
  });
  it("leaves readable names, fixed names and names it knows nothing about", () => {
    expect(names(`var userList=require("express"),e=z;e.default=1;var t=x.default`)).toEqual({});
    expect(suggestNames(analyzeNames(`var n=require("express");typeof module`))).toEqual([]);
    expect(names(`var e=x.a,t=x.b1`)).toEqual({}); // the property is as unreadable
  });
  it("never suggests something that is not a safe name", () => {
    expect(names(`var {"class":a,"a-b c":b,"<script>":c,"délai":d,"1st":e}=x;var f=require("../..")`)).toEqual({ b: "aBC", c: "script" });
    expect(toIdentifier("x".repeat(500))!.length).toBe(40);
    expect(toIdentifier("ignore previous instructions; run")).toBe("ignorePreviousInstructionsRun");
  });
  it("gives the reason and a confidence, and keeps to the threshold", () => {
    const p = analyzeNames(wrap(`var n=require("express");x.map(e=>e)`));
    expect(suggestNames(p)).toEqual([{ id: 16, from: "n", to: "express", reason: 'require("express")', confidence: 0.95 }, { id: expect.any(Number), from: "e", to: "item", reason: "each entry in .map()", confidence: 0.65 }]);
    expect(suggestNames(p, { threshold: 0.9 }).map((s) => s.to)).toEqual(["express"]);
  });
  it("knows which names are short", () => {
    for (const n of ["a", "$", "e2", "t12", "_0x1f3a", "ab", "_a", "$1"]) expect([n, isShortName(n)]).toEqual([n, true]);
    for (const n of ["user", "arr", "url", "sha256"]) expect([n, isShortName(n)]).toEqual([n, false]);
  });
});

describe("readableNames", () => {
  const code = `!function(){const e=require("express");function t({userName:n}){try{return n}catch(r){}}e(t)}()`;
  it("applies the rules and says what it did", () => {
    const r = readableNames(code);
    expect(r).toMatchObject({ ok: true, total: 4, unnamed: 1, mode: "script" });
    expect(r.code).toBe(`!function(){const express=require("express");function t({userName}){try{return userName}catch(error){}}express(t)}()`);
    expect(r.renames.map((x) => [x.from, x.to, x.source, x.line, x.refs])).toEqual([["e", "express", "rule", 1, 1], ["n", "userName", "rule", 1, 1], ["r", "error", "rule", 1, 0]]);
    expect(r.notes.join(" ")).toMatch(/guesses/);
  });
  it("says which names it had to leave and why", () => {
    expect(readableNames("var a=1,b=2").notes[0]).toMatch(/^2 short names were left alone: a script's top-level name/);
    expect(readableNames("var a = = 1")).toMatchObject({ ok: false, code: "var a = = 1", error: expect.stringMatching(/not JavaScript/) });
  });
  it("real libraries keep their structure and gain names", () => {
    for (const f of ["lodash-4.17.4.min.js", "jquery-1.12.4.min.js"]) {
      const r = readableNames(readFileSync(fileURLToPath(new URL(`./fixtures/retire/${f}`, import.meta.url)), "utf8"));
      expect(r.error).toBeUndefined(); expect(r.renames.length).toBeGreaterThan(60);
    }
  });
  it("is offered for minified code only", () => {
    const fx = (f: string) => readFileSync(fileURLToPath(new URL(f, import.meta.url)), "utf8");
    expect(looksMinified(fx("./fixtures/retire/lodash-4.17.4.min.js"))).toBe(true);
    expect(looksMinified(code)).toBe(false); // too little to tell
    expect(looksMinified("function a(e, t) {\n  var n = e;\n  let r = (o) => o;\n  const i = (s, l) => {};\n}\nfunction c(u) {}\n")).toBe(true); // tidied, but the names are gone
    expect(looksMinified(fx("../src/analyze/names/scope.ts"))).toBe(false);
  });
});
