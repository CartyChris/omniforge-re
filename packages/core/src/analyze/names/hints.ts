/**
 * Names the code itself gives away, with no model: `const n = require("express")` is `express`, `t` in `{userName: t}` is
 * `userName`. Every suggestion says what it was read from and how sure that is. They are guesses at what the author meant
 * (evidence: inferred), but the rename that uses them is checked, so a wrong guess can only mislead a reader, not the program.
 */
import { isSafeIdentifier } from "./rename.js";
import { eachChild, moduleName, type AstNode, type NameGroup, type NameProgram } from "./scope.js";

export interface NameSuggestion { id: number; from: string; to: string; reason: string; confidence: number }

/** A name chosen by a rule or a model, for the variable first declared at offset `id` of the original file. */
export interface ChosenName { id: number; to: string; reason: string; confidence: number; source: "rule" | "model" }

export const HINT_THRESHOLD = 0.6;

/** One or two characters, or the numbered and hex names that minifiers and obfuscators make. */
export const isShortName = (n: string): boolean => n.length <= 2 || /^(?:_0x[0-9a-f]+|[a-z]{1,2}\d{1,4}|[A-Za-z]\$\d{0,4}|_{1,2}[A-Za-z]\d{0,3})$/i.test(n);

/** Two-letter names people do write. */
const WORDS = new Set(["id", "to", "el", "fn", "db", "fs", "os", "ip", "ui", "ok", "ms", "vm"]);
const readable = (n: string) => !isShortName(n) || WORDS.has(n) || /^[ijk$]$/.test(n);

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const low = (s: string) => (/^[A-Z][A-Z0-9]+$/.test(s) ? s.toLowerCase() : s.replace(/^[A-Z]+(?=[A-Z][a-z])|^[A-Z]/, (m) => m.toLowerCase()));
/** `cart-item 2` → `cartItem2`; undefined when nothing readable is left. */
export function toIdentifier(text: string): string | undefined {
  if (/^\W*\d|[^\x00-\x7f]/.test(text.slice(0, 200))) return undefined; // cutting letters out would make another word
  const parts = text.slice(0, 200).split(/[^A-Za-z0-9_$]+/).filter(Boolean); if (!parts.length) return undefined;
  const id = parts.map((w, i) => (i ? cap(w) : w)).join("").slice(0, 40);
  return id.length > 1 && /[A-Za-z]{2}/.test(id) && isSafeIdentifier(id) ? id : undefined;
}
const camel = (text: string) => { const id = toIdentifier(text); return id && toIdentifier(low(id)); };

const PACKAGES: Record<string, string> = { react: "React", "react-dom": "ReactDOM", "react-dom/client": "ReactDOM", jquery: "$", vue: "Vue", three: "THREE" };
function fromModule(spec: string): string | undefined {
  if (Object.hasOwn(PACKAGES, spec)) return PACKAGES[spec];
  const last = spec.replace(/^node:/, "").replace(/[?#].*$/, "").split("/").filter((p) => p && !/^\.+$/.test(p));
  const base = (/^index(?:\.|$)/.test(last.at(-1) ?? "") ? last.at(-2) : last.at(-1)) ?? "";
  return camel(base.replace(/\.(?:[cm]?[jt]sx?|json|css)$/, ""));
}

const short = (s: string, n = 40) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
type FnNode = AstNode & { params: AstNode[]; body: AstNode };
const isFn = (n: AstNode | null | undefined): n is FnNode => !!n && (n.type === "FunctionExpression" || n.type === "ArrowFunctionExpression" || n.type === "FunctionDeclaration");
const text = (n: AstNode | null | undefined): string | undefined => (n?.type === "Literal" && typeof n.value === "string" ? n.value : n?.type === "TemplateLiteral" && n.quasis.length === 1 ? n.quasis[0].value.cooked ?? undefined : undefined);
/** Look through `await x`, `(0, x)`, `x || y` and `x ?? y` to the value that matters. */
function core(n: AstNode | null | undefined): AstNode | null {
  for (let i = 0; n && i < 20; i++) {
    if (n.type === "AwaitExpression" || n.type === "ChainExpression" || n.type === "ParenthesizedExpression") n = (n.argument ?? n.expression) as AstNode;
    else if (n.type === "SequenceExpression") n = n.expressions.at(-1) as AstNode;
    else if (n.type === "LogicalExpression" && n.operator !== "&&") n = n.left as AstNode;
    else return n;
  }
  return null;
}
/** The name of the property read or called: `getElementById` for `document.getElementById(…)`, `useState` for `(0, r.useState)(…)`. */
const member = (n: AstNode | null | undefined): string | undefined => { const c = core(n); return c?.type === "MemberExpression" ? (c.computed ? text(c.property) : c.property.type === "Identifier" ? c.property.name : undefined) : undefined; };
const callee = (n: AstNode | null | undefined): string | undefined => { const c = core(n); return c?.type !== "CallExpression" ? undefined : member(c.callee) ?? (core(c.callee)?.type === "Identifier" ? core(c.callee)!.name : undefined); };

const EACH = new Set(["map", "forEach", "filter", "find", "findIndex", "findLast", "some", "every", "flatMap"]);
const SELECT = /^(?:[a-z][\w-]*)?(?:[#.]([A-Za-z][\w-]*)|\[(?:data-)?([\w-]+)[^\]]*\])$|^([a-z][a-z0-9-]*)$/i;
const JSX_CALL = new Set(["createElement", "jsx", "jsxs", "jsxDEV"]);
const VAGUE = new Set(["default", "value", "data", "exports", "apply", "call", "bind", "toString", "valueOf", "hasOwnProperty", "then", "current", "constructor", "prototype"]);

export function suggestNames(p: NameProgram, o: { threshold?: number } = {}): NameSuggestion[] {
  const threshold = o.threshold ?? HINT_THRESHOLD;
  const found = new Map<NameGroup, Map<string, { reason: string; confidence: number; votes: number }>>();
  const group = (n: AstNode | null | undefined) => { const id = n?.type === "AssignmentPattern" ? n.left as AstNode : n; return id?.type === "Identifier" ? p.at(id.start) : undefined; };
  const hint = (n: AstNode | null | undefined, name: string | undefined, confidence: number, reason: string) => {
    const g = group(n); if (!g || g.fixed || !name || !isShortName(g.name) || !isSafeIdentifier(name) || !readable(name)) return;
    let m = found.get(g); if (!m) found.set(g, (m = new Map()));
    const had = m.get(name); if (had) { had.votes++; if (confidence > had.confidence) { had.confidence = confidence; had.reason = reason; } } else m.set(name, { reason, confidence, votes: 1 });
  };
  const pairs: { setter: NameGroup; state: NameGroup }[] = [];
  const global = (n: AstNode | null | undefined, name: string) => n?.type === "Identifier" && n.name === name && !p.at(n.start);

  /** `target` was given `value`. */
  const assigned = (target: AstNode, value: AstNode | null) => {
    const v = core(value); if (!v) return;
    if (target.type === "ArrayPattern") return pair(target, v);
    if (target.type !== "Identifier") return;
    if (v.type === "ThisExpression") return hint(target, "self", 0.9, "holds this");
    if (v.type === "ConditionalExpression") { const a = member(v.consequent) ?? member(v.alternate); if (a && !VAGUE.has(a)) hint(target, toIdentifier(a), 0.7, `read from .${short(a)}`); return; }
    if (v.type === "MemberExpression") { const m = member(v); if (m && !VAGUE.has(m)) hint(target, toIdentifier(m), 0.8, `read from .${short(m)}`); return; }
    if (v.type === "ClassExpression" || isFn(v)) { if (v.id) hint(target, toIdentifier(v.id.name), 0.8, "the function's own name"); return; }
    if (v.type === "NewExpression") { const c = v.callee.type === "Identifier" && !isShortName(v.callee.name) ? v.callee.name : member(v.callee); if (c) hint(target, camel(c), 0.75, `a new ${short(c)}`); return; }
    if (v.type !== "CallExpression") return;
    const f = callee(v); const arg = text(v.arguments[0]); const on = core(v.callee)?.type === "MemberExpression" ? core(core(v.callee)!.object) : null;
    if (f === "require" && arg !== undefined && !on) return hint(target, fromModule(arg), 0.95, `require("${short(arg)}")`);
    if (f === "fetch") return hint(target, "response", 0.9, "the result of fetch()");
    if (!f) return;
    if (f === "getElementById" && arg) { const id = camel(arg); return hint(target, id && `${id}Element`, 0.9, `getElementById("${short(arg)}")`); }
    if ((f === "querySelector" || f === "querySelectorAll") && arg) {
      const m = SELECT.exec(arg.trim().split(/[\s>]+/).at(-1) ?? ""); const id = m && camel(m[1] ?? m[2] ?? m[3] ?? "");
      return hint(target, id ? `${id}Element${f.endsWith("All") ? "s" : ""}` : undefined, 0.85, `${f}("${short(arg)}")`);
    }
    if (f === "createElement" && global(on, "document") && arg) { const id = camel(arg); return hint(target, id && `${id}Element`, 0.85, `createElement("${short(arg)}")`); }
    if (f === "getContext" && arg) return hint(target, "context", 0.85, `getContext("${short(arg)}")`);
    if (f === "parse" && global(on, "JSON")) return hint(target, "data", 0.65, "the result of JSON.parse()");
    if (f === "json" && !v.arguments.length) return hint(target, "data", 0.7, "the body read with .json()");
    if ((f === "keys" || f === "entries" || f === "values") && global(on, "Object")) return hint(target, f, 0.75, `the result of Object.${f}()`);
    if (f === "useRef") return hint(target, "ref", 0.7, "React's useRef()");
    const get = /^(?:use|get|create|fetch|load|find|build|make|read)([A-Z]\w+)$/.exec(f);
    if (get && !/^(?:Memo|Callback|State|Reducer|Effect|Item|Attribute)$/.test(get[1]!)) return hint(target, camel(get[1]!), f.startsWith("use") ? 0.75 : 0.7, `the result of ${short(f)}()`);
  };
  const pair = (target: AstNode, v: AstNode) => {
    const f = callee(v); const [a, b] = target.elements as (AstNode | null)[];
    if (f === "useState") { hint(a, "state", 0.62, "the value from React's useState()"); hint(b, "setState", 0.62, "the setter from React's useState()"); const s = group(a), t = group(b); if (s && t) pairs.push({ state: s, setter: t }); }
    if (f === "useReducer") { hint(a, "state", 0.7, "the state from React's useReducer()"); hint(b, "dispatch", 0.9, "the dispatch function from React's useReducer()"); }
  };
  const params = (f: AstNode | null | undefined, names: string[], confidence: number, reason: string) => { if (isFn(f)) names.forEach((n, i) => hint(f.params[i], n, confidence, reason)); };

  const call = (n: AstNode) => {
    const c = core(n.callee); const f = callee(n); const args = n.arguments as AstNode[];
    if (isFn(c)) args.forEach((a, i) => { if (a.type === "Identifier" && !p.at(a.start) && !isShortName(a.name)) hint(c.params[i], a.name === "jQuery" ? "$" : toIdentifier(a.name), 0.85, `called with ${short(a.name)}`); }); // (function(e, t) {…})(window, document)
    if (!f) return;
    if (f === "addEventListener" || f === "removeEventListener") params(args[1], ["event"], 0.9, `handles the ${short(text(args[0]) ?? "")} event`.replace("  ", " "));
    else if (f === "then") {
      const before = callee(core(c)?.object); const inner = core(core(c)?.object);
      const body = isFn(args[0]) && args[0].body.type !== "BlockStatement" ? args[0].body as AstNode : null;
      if (before === "fetch") params(args[0], ["response"], 0.9, "the result of fetch()");
      else if (callee(body) === "json") params(args[0], ["response"], 0.8, "its body is read with .json()");
      else if (before === "json" || (before === "then" && callee(core((inner?.arguments as AstNode[] | undefined)?.[0]?.body)) === "json")) params(args[0], ["data"], 0.75, "the body read with .json()");
      params(args[1], ["error"], 0.85, "handles a failed promise");
    } else if (f === "catch") params(args[0], ["error"], 0.9, "handles a failed promise");
    else if (EACH.has(f)) params(args[0], ["item", "index"], 0.65, `each entry in .${f}()`);
    else if (f === "reduce" || f === "reduceRight") params(args[0], ["accumulator", "item", "index"], 0.75, `the arguments of .${f}()`);
    else if (JSX_CALL.has(f) && !(f === "createElement" && global(core(core(c)?.object), "document"))) {
      if (args[0]?.type === "Identifier") { const g = group(args[0]); if (g && (g.kind !== "param")) hint(args[0], "Component", 0.62, "used as a React component"); }
      if (f === "createElement" && args.length > 1 && c?.type === "MemberExpression") hint(c.object, "React", 0.8, "its createElement() makes the page's elements");
    }
  };

  const webpack = (fns: AstNode[]) => {
    // the wrapper of a bundled module: function(module, exports, require), seen by what one of the functions does with them
    const own = fns.filter((f) => f.params.length <= 3 && (f.params as AstNode[]).every((x) => x.type === "Identifier"));
    if (!own.length || own.length !== fns.length) return;
    const uses = own.some((f) => {
      const [m, x, r] = (f.params as AstNode[]).map((q) => group(q)); let yes = false;
      const stack: AstNode[] = [f.body]; let left = 2_000; // the evidence is near the top of a module
      while (stack.length && !yes && left-- > 0) {
        const n = stack.pop()!;
        if (n.type === "CallExpression" && r) {
          const c = core(n.callee); const key = n.arguments[0]?.type === "Literal";
          if (c?.type === "Identifier" && p.at(c.start) === r && key && n.arguments.length === 1) yes = true;
          if (c?.type === "MemberExpression" && /^[drno]$/.test(member(c) ?? "") && c.object.type === "Identifier" && p.at(c.object.start) === r && n.arguments[0]?.type === "Identifier" && p.at(n.arguments[0].start) === x) yes = true;
        }
        if (n.type === "AssignmentExpression" && n.left.type === "MemberExpression" && member(n.left) === "exports" && n.left.object.type === "Identifier" && m && p.at(n.left.object.start) === m) yes = true;
        const kids: AstNode[] = []; eachChild(n, (k) => kids.push(k)); for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]!);
      }
      return yes;
    });
    if (uses) for (const f of own) params(f, ["module", "exports", "require"], 0.95, "a bundler's module wrapper");
  };

  /** `{key: value}` in an object. */
  const entry = (key: string | undefined, v: AstNode) => {
    if (!key) return;
    const name = toIdentifier(key);
    if (isFn(v)) {
      if (/^on[A-Z]/.test(key)) params(v, ["event"], 0.8, `handles ${short(key)}`);
      // the getters bundlers use for exports: {Button: () => e}
      const body = v.params.length ? null : v.body.type === "BlockStatement" ? (v.body.body.length === 1 && v.body.body[0].type === "ReturnStatement" ? v.body.body[0].argument as AstNode : null) : v.body as AstNode;
      if (body?.type === "Identifier" && key !== "default") hint(body, name, 0.9, `exported as ${short(key)}`);
    } else if (v.type === "Identifier" && !VAGUE.has(key)) hint(v, name, 0.65, `given as ${short(key)}`);
  };

  const loops: { g: NameGroup; start: number; end: number }[] = [];
  const visit = (n: AstNode) => {
    switch (n.type) {
      case "VariableDeclarator": if (n.init) assigned(n.id, n.init); return;
      case "ImportDeclaration": { const from = String(n.source.value);
        for (const s of n.specifiers as AstNode[]) { const m = s.type === "ImportSpecifier" ? moduleName(s.imported) : undefined; if (m && m !== "default") hint(s.local, toIdentifier(m), 0.97, `imported as ${short(m)}`); else hint(s.local, fromModule(from), 0.95, `imported from "${short(from)}"`); }
        return; }
      case "ExportNamedDeclaration": if (!n.source) for (const s of n.specifiers as AstNode[]) { const m = moduleName(s.exported)!; if (m !== "default") hint(s.local, toIdentifier(m), 0.97, `exported as ${short(m)}`); } return;
      case "AssignmentExpression": {
        if (n.operator !== "=") return;
        const right = n.right as AstNode; const m = n.left.type === "MemberExpression" ? member(n.left) : undefined;
        if (!m) { assigned(n.left, right); return; }
        if (isFn(right) && /^on[a-z]+$/.test(m)) params(right, ["event"], 0.85, `handles ${short(m)}`);
        const owner = n.left.object as AstNode; const outer = global(owner, "exports") || (owner.type === "MemberExpression" && member(owner) === "exports");
        if (m === "displayName") { const name = text(right); if (name) hint(owner, toIdentifier(name), 0.95, `its displayName is "${short(name)}"`); return; }
        if (right.type !== "Identifier" || VAGUE.has(m)) return;
        if (outer) hint(right, toIdentifier(m), 0.9, `exported as ${short(m)}`);
        else if (["window", "globalThis", "self", "global"].some((w) => global(owner, w))) hint(right, toIdentifier(m), 0.8, `published as ${short(m)}`);
        else hint(right, toIdentifier(m), 0.7, `stored in .${short(m)}`);
        return;
      }
      case "ObjectPattern": for (const q of n.properties as AstNode[]) if (q.type === "Property" && !q.computed && !q.shorthand) { const k = q.key.type === "Identifier" ? q.key.name : text(q.key); if (k && k !== "default") hint(q.value, toIdentifier(k), 0.95, `taken from the property ${short(k)}`); } return;
      case "ObjectExpression": {
        const fns: AstNode[] = []; let ids = true;
        for (const q of n.properties as AstNode[]) { if (q.type !== "Property") { ids = false; continue; } if (!q.computed && !q.shorthand) entry(q.key.type === "Identifier" ? q.key.name : text(q.key), q.value); if (isFn(q.value) && !q.computed) { fns.push(q.value); } else ids = false; if (q.kind !== "init") ids = false; }
        if (ids) webpack(fns); return;
      }
      case "ArrayExpression": { const fns = (n.elements as (AstNode | null)[]).filter((x) => x && !(x.type === "UnaryExpression")) as AstNode[]; if (fns.length && fns.every(isFn)) webpack(fns); return; }
      case "CallExpression": return call(n);
      case "NewExpression":
        if (global(n.callee, "Promise") && isFn(n.arguments[0])) { hint(n.arguments[0].params[0], "resolve", 0.95, "the first argument of new Promise()"); hint(n.arguments[0].params[1], "reject", 0.95, "the second argument of new Promise()"); }
        return;
      case "CatchClause": hint(n.param, "error", 0.95, "the error a catch block receives"); return;
      case "ForStatement": { // for (let e = 0; e < n; e++)
        const d = n.init?.type === "VariableDeclaration" ? n.init.declarations[0] as AstNode : null; const u = n.update as AstNode | null;
        if (d && u?.type === "UpdateExpression" && group(d.id) && group(d.id) === group(u.argument)) { hint(d.id, "i", 0.8, "counts a loop"); loops.push({ g: group(d.id)!, start: n.start, end: n.end }); }
        return;
      }
      case "ForOfStatement": case "ForInStatement": { const id = n.left.type === "VariableDeclaration" ? n.left.declarations[0].id as AstNode : null; if (id) n.type === "ForInStatement" ? hint(id, "key", 0.8, "each key in a for…in loop") : hint(id, "item", 0.65, "each entry in a for…of loop"); return; }
    }
  };
  const stack: AstNode[] = [p.ast];
  while (stack.length) { const n = stack.pop()!; visit(n); const kids: AstNode[] = []; eachChild(n, (c) => kids.push(c)); for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]!); }

  const best = new Map<NameGroup, NameSuggestion>();
  for (const [g, m] of found) {
    let top: NameSuggestion | null = null;
    for (const [to, h] of m) { const c = Math.min(0.99, h.confidence + 0.02 * Math.min(5, h.votes - 1) - 0.04 * (m.size - 1)); // a variable reused for several things fits no one name well
      if (!top || c > top.confidence) top = { id: g.id, from: g.name, to, reason: h.reason, confidence: c }; }
    if (top && top.confidence >= threshold && top.to !== g.name) best.set(g, top);
  }
  // loops inside loops count with j and k (the walk lists outer loops first)
  const open: typeof loops = []; const seen = new Set<NameGroup>();
  for (const l of loops) {
    while (open.length && open.at(-1)!.end < l.end) open.pop();
    const s = best.get(l.g); if (s?.to === "i" && !seen.has(l.g)) { seen.add(l.g); const depth = new Set(open.map((x) => x.g)).size; if (depth && depth < 3) best.set(l.g, { ...s, to: "ijk"[depth]!, reason: "counts a loop inside a loop" }); }
    open.push(l);
  }
  // a state variable that got a real name gives its setter one: count → setCount
  for (const { state, setter } of pairs) {
    const name = best.get(state)?.to ?? (isShortName(state.name) ? undefined : state.name); const s = best.get(setter);
    if (name && name !== "state" && s?.to === "setState") best.set(setter, { ...s, to: `set${cap(name)}`, reason: `the setter for ${name}` });
  }
  return [...best.values()].sort((a, b) => a.id - b.id);
}
