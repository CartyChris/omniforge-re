/**
 * Renames bindings by editing the source text at the identifiers' own positions. No code is printed again, so formatting,
 * comments and everything that is not a renamed identifier stay byte for byte as they were.
 *
 * `renameBindings` refuses a name that would change which declaration any identifier refers to, then `verifySameProgram`
 * parses the result again and compares it with the original. If that check fails, nothing is applied.
 */
import { analyzeNames, moduleName, NAMES_LIMITS, NamesError, type AstNode, type Binding, type NameGroup, type NameProgram, type Scope, type Site } from "./scope.js";

const RESERVED = new Set(("break case catch class const continue debugger default delete do else enum export extends false finally for function if import in instanceof new null return super switch this throw true try typeof var void while with " +
  "let static yield await implements interface package private protected public " + // reserved in strict code or modules
  "async of get set using accessor " + // mean something else in some positions
  "arguments eval undefined NaN Infinity __proto__ constructor prototype").split(" ")); // legal in places, never a good idea

/** A name that is safe for a variable anywhere: plain ASCII, not reserved, not a value or property JavaScript treats specially. */
export const isSafeIdentifier = (s: string): boolean => /^[A-Za-z_$][\w$]{0,63}$/.test(s) && !RESERVED.has(s);

export interface AppliedRename { id: number; from: string; to: string; line: number; refs: number }
export interface RefusedRename { id: number; from: string; wanted: string; why: string }
export interface RenameResult { code: string; ok: boolean; applied: AppliedRename[]; refused: RefusedRename[]; /** Why nothing was applied, when the check failed. */ error?: string }

/** Line numbers for offsets given in any order. */
export function lineCounter(code: string): (offset: number) => number {
  const starts = [0]; for (let i = code.indexOf("\n"); i >= 0; i = code.indexOf("\n", i + 1)) starts.push(i + 1);
  return (offset) => { let lo = 0, hi = starts.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid]! <= offset) lo = mid; else hi = mid - 1; } return lo + 1; };
}

/** The source between `from` and `to` with each identifier that `name` answers for replaced. */
export function renderNames(p: NameProgram, name: (g: NameGroup) => string | undefined, from = 0, to = p.code.length): string {
  const { code, ordered } = p; const out: string[] = []; let at = from;
  let lo = 0, hi = ordered.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (ordered[mid]!.start < from) lo = mid + 1; else hi = mid; }
  for (let i = lo; i < ordered.length && ordered[i]!.end <= to; i++) {
    const s = ordered[i]!; const next = name(p.groupOf(s.binding!)); if (next === undefined) continue;
    let e = edit(code, s, next); if (e.from < at || e.to > to) e = { from: s.start, to: s.end, text: next }; // the other half lies outside the part shown
    out.push(code.slice(at, e.from), e.text); at = e.to;
  }
  out.push(code.slice(at, to));
  return out.join("");
}

function edit(code: string, s: Site, next: string): { from: number; to: number; text: string } {
  const f = s.form; const plain = { from: s.start, to: s.end, text: next };
  if (!f) return plain;
  const old = code.slice(s.start, s.end);
  if (f.short) return { ...plain, text: f.kind === "property" ? `${old}: ${next}` : f.kind === "import" ? `${old} as ${next}` : `${next} as ${old}` };
  // `{userName: t}` with t → userName reads better as `{userName}`; __proto__ is the one key where the two differ
  if (f.other !== next || code.slice(f.from, f.to) !== next) return plain;
  const [a, b] = f.from < s.start ? [f.to, s.start] : [s.end, f.from];
  if (!(f.kind === "property" ? /^\s{0,200}:\s{0,200}$/ : /^\s{1,200}as\s{1,200}$/).test(code.slice(a, b))) return plain; // a comment in between
  return { from: Math.min(f.from, s.start), to: Math.max(f.to, s.end), text: next };
}

/** Give each group (by `id`) the wanted name, or that name with a number after it when the name itself is taken there. */
export function renameBindings(source: string | NameProgram, wanted: Iterable<readonly [id: number, name: string]>): RenameResult {
  const p = typeof source === "string" ? analyzeNames(source) : source;
  const chosen = new Map<NameGroup, string>(); const refused: RefusedRename[] = [];
  const newDecl = new Map<Scope, Map<string, NameGroup>>(); const newUse = new Map<Scope, Map<string, NameGroup>>();
  /** Who holds `name` in the scope once the renames so far are made. */
  const holder = (base: Binding | null | undefined, added: NameGroup | undefined): NameGroup | "global" | undefined => {
    if (base === null) return "global";
    if (base) { const g = p.groupOf(base); if (!chosen.has(g)) return g; }
    return added;
  };
  const declared = (s: Scope, name: string) => holder(s.bindings.get(name), newDecl.get(s)?.get(name));
  const used = (s: Scope, name: string) => holder(s.through.get(name), newUse.get(s)?.get(name));
  const add = (m: Map<Scope, Map<string, NameGroup>>, s: Scope, name: string, g: NameGroup) => { let x = m.get(s); if (!x) m.set(s, (x = new Map())); x.set(name, g); };

  for (const [id, want] of [...wanted].sort((a, b) => a[0] - b[0])) {
    const g = p.byId.get(id);
    if (!g) { refused.push({ id, from: "", wanted: want, why: "there is no such name in this file" }); continue; }
    const refuse = (why: string) => refused.push({ id, from: g.name, wanted: want, why });
    if (g.fixed) { refuse(g.fixed); continue; }
    if (chosen.has(g) || want === g.name) continue;
    if (!isSafeIdentifier(want)) { refuse("not a safe variable name"); continue; }
    // the scopes each reference passes on its way up to the declaration
    const path = new Set<Scope>(g.members.flatMap((m) => m.crosses ?? [])); const home = new Set<Scope>(g.members.map((m) => m.scope));
    for (const s of g.sites) for (let x = s.scope; x !== s.binding!.scope; x = x.parent!) path.add(x);
    const taken = (name: string) => {
      const other = (h: NameGroup | "global" | undefined) => h !== undefined && h !== g;
      for (const s of home) if (other(declared(s, name)) || other(used(s, name)) || (s.partner && other(declared(s.partner, name)))) return true;
      for (const s of path) if (other(declared(s, name))) return true;
      return false;
    };
    let name = want; for (let n = 2; name !== g.name && taken(name) && n <= 200; n++) name = `${want}${n}`;
    if (name === g.name) continue;
    if (!isSafeIdentifier(name) || taken(name)) { refuse("the name is already used there"); continue; }
    chosen.set(g, name);
    for (const s of home) add(newDecl, s, name, g);
    for (const s of path) add(newUse, s, name, g);
  }

  if (!chosen.size) return { code: p.code, ok: true, applied: [], refused };
  const code = renderNames(p, (g) => chosen.get(g));
  const check = verifySameProgram(p, code);
  if (!check.ok) return { code: p.code, ok: false, applied: [], refused, error: `The result did not pass the check that only names changed (${check.why}), so nothing was renamed.` };
  const line = lineCounter(p.code);
  return { code, ok: true, refused, applied: [...chosen].map(([g, to]) => ({ id: g.id, from: g.name, to, line: line(g.id), refs: g.sites.length - 1 })) };
}

export interface SameProgram { ok: boolean; why?: string }

const NOT_COMPARED = new Set(["start", "end", "loc", "range", "parent", "shorthand"]);

/**
 * True when `after` is `before` with different variable names and nothing else: the same syntax tree, the same property names,
 * labels, strings and exported names, and every identifier refers to the same declaration as before. Function names count as
 * variable names, so what a program reads from `fn.name`, `fn.toString()` or a stack trace is outside this check.
 */
export function verifySameProgram(before: string | NameProgram, after: string): SameProgram {
  let a: NameProgram, b: NameProgram;
  try { a = typeof before === "string" ? analyzeNames(before) : before; b = analyzeNames(after, undefined, NAMES_LIMITS.checked); } catch (e) { if (e instanceof NamesError) return { ok: false, why: e.message }; throw e; }
  const no = (why: string): SameProgram => ({ ok: false, why });
  if (a.parser !== b.parser || a.mode !== b.mode) return no("the two were parsed differently");

  const stack: [any, any, string][] = [[a.ast, b.ast, "Program"]];
  while (stack.length) {
    const [x, y, where] = stack.pop()!;
    if (x === y || (x !== x && y !== y)) continue;
    if (typeof x !== "object" || typeof y !== "object" || !x || !y) return no(`${where} differs`);
    if (x instanceof RegExp || y instanceof RegExp) { if (String(x) !== String(y)) return no(`${where} differs`); continue; }
    if (Array.isArray(x) !== Array.isArray(y) || (Array.isArray(x) && x.length !== y.length)) return no(`${where} differs`);
    if (x.type !== y.type) return no(`${where} differs`);
    if (x.type === "Identifier" && x.name !== y.name && !(a.at(x.start) && b.at(y.start))) return no(`the name ${String(x.name).slice(0, 40)} is not a variable that can be renamed`);
    // names next to a variable (a property's key, an import's or export's outer name) can share its position or even its node
    const outer = x.type === "ImportSpecifier" ? "imported" : x.type === "ExportSpecifier" ? "exported" : x.key && !x.computed ? "key" : "";
    if (outer && !sameName(x[outer], y[outer])) return no(`the ${outer === "key" ? "property" : outer} name changed`);
    if (x.type === "Property" && x.shorthand !== y.shorthand && moduleName(x.key) === "__proto__") return no("a __proto__ property changed its meaning");
    let count = 0;
    for (const k in x) { count++; if (NOT_COMPARED.has(k) || k === outer || (k === "name" && x.type === "Identifier")) continue; stack.push([x[k], y[k], typeof x.type === "string" ? `${x.type}.${k}` : where]); }
    for (const _ in y) count--;
    if (count !== 0) return no(`${where} differs`);
  }

  // The two walks visit the same shape in the same order, so identifier number i is the same one in both.
  if (a.sites.length !== b.sites.length || a.bindings.length !== b.bindings.length || a.scopes.length !== b.scopes.length) return no("the variables differ");
  const forth = new Map<Binding, Binding>(); const back = new Map<Binding, Binding>();
  for (let i = 0; i < a.sites.length; i++) {
    const s = a.sites[i]!, t = b.sites[i]!; const u = s.binding, v = t.binding;
    if (!u || !v) { if (u !== v) return no(`${s.name.slice(0, 40)} refers to something else`); continue; }
    if ((forth.get(u) ?? v) !== v || (back.get(v) ?? u) !== u || u.kind !== v.kind || u.scope.index !== v.scope.index || s.scope.index !== t.scope.index) return no(`${s.name.slice(0, 40)} refers to another declaration`);
    if (s.name !== t.name && (a.groupOf(u).fixed || b.groupOf(v).fixed)) return no(`${s.name.slice(0, 40)} must keep its name`);
    forth.set(u, v); back.set(v, u);
  }
  return { ok: true };
}

const sameName = (x: AstNode, y: AstNode) => x.type === y.type && (x.type === "Identifier" || x.type === "PrivateIdentifier" ? x.name === y.name : x.value === y.value && x.raw === y.raw);
