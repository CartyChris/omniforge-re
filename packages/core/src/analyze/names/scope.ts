/**
 * Scope analysis for the rename engine: which identifier in a script refers to which declaration.
 *
 * Works on the ESTree Program `parseProgram` returns, from acorn or from oxc (for JavaScript both use the same node types; oxc
 * adds fields such as `hashbang`, `phase` and `decorators`, which are ignored or walked). Every walk uses its own stack, so a
 * deeply nested script cannot overflow it. When the analysis is not certain, the name is left alone ("fixed"), with the reason:
 *  - two bindings that share a name and may be the same variable are linked and always renamed together, which is safe either way;
 *  - syntax this file does not know (JSX, TypeScript) stops the analysis instead of being guessed at.
 */
import { parseProgram, type ParserName } from "../parse-program.js";

export const NAMES_LIMITS = { chars: 1_500_000, depth: 500, work: 6_000_000, /** The renamed copy, which is read again to check it: longer names make it larger than the original. */ checked: 4_500_000 } as const;

export class NamesError extends Error {
  constructor(readonly code: "too-large" | "syntax" | "unsupported" | "too-complex", message: string) { super(message); this.name = "NamesError"; }
}

/** `commonjs`: a script whose top level uses require/module.exports, so its top-level names are private to the file. */
export type SourceMode = "module" | "commonjs" | "script";
export type BindingKind = "var" | "let" | "const" | "function" | "class" | "param" | "catch" | "import";
export interface AstNode { type: string; start: number; end: number; [k: string]: any }
type ScopeKind = "root" | "name" | "params" | "body" | "block" | "catch" | "class" | "with";

export class Scope {
  readonly bindings = new Map<string, Binding>();
  /** Names used in or below this scope that are declared above it (null: declared nowhere in the file). */
  readonly through = new Map<string, Binding | null>();
  readonly varScope: Scope;
  readonly depth: number;
  /** A function's parameters and its body cannot declare the same name separately, though they are two scopes. */
  partner?: Scope;
  /** Reachable by direct eval() or with, which look names up while the program runs. */
  dynamic = false;
  constructor(readonly index: number, readonly kind: ScopeKind, readonly parent: Scope | null, readonly strict: boolean, readonly node: AstNode) {
    this.varScope = kind === "root" || kind === "body" ? this : parent!.varScope;
    this.depth = parent ? parent.depth + 1 : 0;
  }
}

export interface Binding { index: number; name: string; kind: BindingKind; scope: Scope; fixed?: string; link: Binding | null; /** Scopes between a function's block and the outer variable it also sets: another declaration of the name there would stop that. */ crosses?: Scope[] }

/** `{a}`, `{key: a}`, `import {x as a}`, `export {a as x}`: the name next to the identifier, which a rename must not change. */
export interface SiteForm { kind: "property" | "import" | "export"; short: boolean; other?: string; from: number; to: number }
export interface Site { start: number; end: number; name: string; scope: Scope; binding: Binding | null; declares: boolean; form?: SiteForm }

/** One renameable thing: a binding, or several that must keep sharing a name. `id` is where it is first declared in the source. */
export interface NameGroup { id: number; name: string; kind: BindingKind; members: Binding[]; sites: Site[]; /** Why it is never renamed. */ fixed?: string }

export interface NameProgram {
  code: string; mode: SourceMode; parser: ParserName; ast: AstNode;
  scopes: Scope[]; bindings: Binding[];
  /** In walk order: the same for two programs with the same shape. */
  sites: Site[];
  /** The identifiers that belong to a declaration in this file, in source order. */
  ordered: Site[];
  groups: NameGroup[];
  byId: Map<number, NameGroup>;
  groupOf(b: Binding): NameGroup;
  /** The group an identifier belongs to, by where the identifier starts. */
  at(start: number): NameGroup | undefined;
}

const FIXED = {
  special: "has a meaning of its own in JavaScript",
  script: "a script's top-level name, which other scripts and the page can use",
  exported: "exported under this name",
  dynamic: "eval() or with can look it up by name",
  blockFunction: "a function declared in a block, which older and newer engines treat differently",
} as const;

const LEAF = new Set(["Literal", "TemplateElement", "ThisExpression", "Super", "DebuggerStatement", "EmptyStatement", "PrivateIdentifier", "MetaProperty", "BreakStatement", "ContinueStatement", "ExportAllDeclaration"]);
const GENERIC = new Set(["ExpressionStatement", "IfStatement", "ReturnStatement", "ThrowStatement", "TryStatement", "WhileStatement", "DoWhileStatement", "SequenceExpression", "ArrayExpression", "ObjectExpression", "ArrayPattern", "ObjectPattern", "AssignmentPattern", "RestElement", "SpreadElement", "UnaryExpression", "UpdateExpression", "BinaryExpression", "LogicalExpression", "AssignmentExpression", "ConditionalExpression", "CallExpression", "NewExpression", "ChainExpression", "ParenthesizedExpression", "TemplateLiteral", "TaggedTemplateExpression", "YieldExpression", "AwaitExpression", "ImportExpression", "ClassBody", "SwitchCase", "Decorator"]);
const NOT_CHILDREN = new Set(["type", "start", "end", "loc", "range", "parent"]);

export const isNode = (v: unknown): v is AstNode => !!v && typeof (v as AstNode).type === "string";

/** Calls `f` for each child node, in the order the parser lists them. */
export function eachChild(n: AstNode, f: (child: AstNode) => void): void {
  for (const k in n) {
    if (NOT_CHILDREN.has(k)) continue;
    const v = n[k];
    if (Array.isArray(v)) { for (const c of v) if (isNode(c)) f(c); } else if (isNode(v)) f(v);
  }
}

const isModuleSyntax = (n: AstNode) => /^(?:Import|Export).*Declaration$/.test(n.type);
const usesStrict = (body: AstNode[] | undefined) => {
  for (const s of body ?? []) { if (s.type !== "ExpressionStatement" || typeof s.directive !== "string") return false; if (s.directive === "use strict") return true; }
  return false;
};
/** The name in an import or export specifier, which may be an identifier or a string. */
export const moduleName = (n: AstNode | null | undefined): string | undefined => (n ? (n.type === "Identifier" ? n.name : String(n.value)) : undefined);

interface Parsed { ast: AstNode; parser: ParserName; /** It has import or export statements. */ module: boolean }
function parse(code: string): Parsed {
  let error: Error | undefined;
  const attempt = (sourceType: "module" | "script") => { try { return parseProgram(code, { sourceType }); } catch (e) { error ??= e as Error; return null; } };
  const hasModuleSyntax = (p: { ast: unknown }) => ((p.ast as AstNode).body as AstNode[]).some(isModuleSyntax);
  const script = attempt("script");
  if (script && !hasModuleSyntax(script)) return { ast: script.ast as unknown as AstNode, parser: script.parser, module: false };
  error = undefined;
  const mod = attempt("module");
  if (mod) return { ast: mod.ast as unknown as AstNode, parser: mod.parser, module: hasModuleSyntax(mod) };
  if (/call stack|stack space|too much recursion/i.test(error!.message)) throw new NamesError("too-complex", "This script is nested too deeply to analyse.");
  throw new NamesError("syntax", `This is not JavaScript that can be parsed: ${error!.message.slice(0, 160)}`);
}

interface Decl { kind: BindingKind; exported?: boolean }
interface Frame { n: AstNode; s: Scope; d?: Decl }

/** `parsed` is for a tree that was already made from exactly this code. */
export function analyzeNames(code: string, parsed?: Parsed, chars: number = NAMES_LIMITS.chars): NameProgram {
  if (code.length > chars) throw new NamesError("too-large", `This file has ${code.length.toLocaleString("en")} characters. The limit for renaming is ${chars.toLocaleString("en")}.`);
  const { ast, parser, module } = parsed ?? parse(code);
  const scopes: Scope[] = []; const bindings: Binding[] = []; const sites: Site[] = [];
  const hoisted: { name: string; block: Scope; binding: Binding }[] = []; // functions declared in a block of sloppy code
  let commonjs = false, guarded = false;

  const scope = (kind: ScopeKind, parent: Scope | null, strict: boolean, node: AstNode) => {
    const s = new Scope(scopes.length, kind, parent, strict, node);
    if (s.depth > NAMES_LIMITS.depth) throw new NamesError("too-complex", "This script is nested too deeply to analyse.");
    scopes.push(s); return s;
  };
  const root = scope("root", null, module || usesStrict(ast.body), ast);
  const find = (b: Binding): Binding => { let r = b; while (r.link) r = r.link; for (let x = b; x.link; ) { const next: Binding = x.link; if (next !== r) x.link = r; x = next; } return r; };
  const link = (a: Binding, b: Binding) => { const x = find(a), y = find(b); if (x !== y) (x.index < y.index ? y : x).link = x.index < y.index ? x : y; };
  const declare = (name: string, kind: BindingKind, s: Scope): Binding => {
    const have = s.bindings.get(name) ?? (s.kind === "body" && (kind === "var" || kind === "function") ? s.partner?.bindings.get(name) : undefined); // `var a` in the body is the parameter a
    if (have) return have;
    const b: Binding = { index: bindings.length, name, kind, scope: s, link: null };
    if (name === "arguments" || name === "eval" || name === "__proto__") b.fixed = FIXED.special;
    s.bindings.set(name, b); bindings.push(b); return b;
  };
  const site = (n: AstNode, s: Scope, binding: Binding | null, form?: SiteForm) => {
    const text = code.slice(n.start, n.end);
    if (text !== n.name && !text.includes("\\")) throw new NamesError("unsupported", "The parser's positions do not match the source text.");
    sites.push({ start: n.start, end: n.end, name: n.name, scope: s, binding, declares: !!binding, ...(form ? { form } : {}) });
  };
  const forms = new Map<AstNode, SiteForm>(); // set by the parent just before the identifier itself is visited
  const dynamic = (s: Scope) => { for (let x: Scope | null = s; x && !x.dynamic; x = x.parent) x.dynamic = true; };

  const stack: Frame[] = [];
  const push = (n: AstNode | null | undefined, s: Scope, d?: Decl) => { if (n) stack.push({ n, s, d }); };
  const pushAll = (ns: (AstNode | null)[] | undefined, s: Scope, d?: Decl) => { if (ns) for (let i = ns.length - 1; i >= 0; i--) push(ns[i], s, d); };

  const property = (p: AstNode, s: Scope, d?: Decl) => {
    const v = p.value as AstNode; const id = v.type === "Identifier" ? v : v.type === "AssignmentPattern" && v.left.type === "Identifier" ? v.left as AstNode : null;
    if (id && !p.computed && p.key.type === "Identifier") forms.set(id, { kind: "property", short: !!p.shorthand, other: p.key.name, from: p.key.start, to: p.key.end });
    push(v, s, d);
    if (p.computed) push(p.key, s);
  };
  const fn = (n: AstNode, s: Scope) => {
    const block = n.body.type === "BlockStatement"; const strict = s.strict || (block && usesStrict(n.body.body));
    if (n.type === "FunctionExpression" && n.id) { s = scope("name", s, strict, n); site(n.id, s, declare(n.id.name, "function", s)); }
    const params = scope("params", s, strict, n); const body = scope("body", params, strict, n);
    params.partner = body; body.partner = params;
    if (block) pushAll(n.body.body, body); else push(n.body, body);
    // parameters first: a `var` in the body with a parameter's name is that parameter
    pushAll(n.params, params, { kind: "param" });
  };
  const declareAt = (n: AstNode, s: Scope, d: Decl) => {
    const b = declare(n.name, d.kind, d.kind === "var" ? s.varScope : s);
    if (d.exported) b.fixed ??= FIXED.exported;
    site(n, s, b, forms.get(n));
  };

  const visit = ({ n, s, d }: Frame) => {
    if (d) { // a declared pattern
      switch (n.type) {
        case "Identifier": return declareAt(n, s, d);
        case "ObjectPattern": return pushAll(n.properties, s, d);
        case "Property": return property(n, s, d);
        case "ArrayPattern": return pushAll(n.elements, s, d);
        case "RestElement": return push(n.argument, s, d);
        case "AssignmentPattern": push(n.right, s); return push(n.left, s, d);
        case "FunctionDeclaration": case "ClassDeclaration": case "VariableDeclaration": break; // `export` in front of a declaration
        default: throw new NamesError("unsupported", `This file uses syntax that cannot be renamed safely (${n.type}).`);
      }
    }
    switch (n.type) {
      case "Identifier": return site(n, s, null, forms.get(n));
      case "VariableDeclaration": {
        const kind = n.kind === "var" || n.kind === "let" ? n.kind : "const";
        for (let i = n.declarations.length - 1; i >= 0; i--) { const v = n.declarations[i]; push(v.init, s); push(v.id, s, { kind, exported: d?.exported }); }
        return;
      }
      case "FunctionDeclaration": {
        if (n.id) {
          const block = s.kind !== "root" && s.kind !== "body";
          const b = declare(n.id.name, "function", s);
          if (d?.exported) b.fixed ??= FIXED.exported;
          site(n.id, s, b);
          if (block && !s.strict && !n.async && !n.generator) hoisted.push({ name: n.id.name, block: s, binding: b });
        }
        return fn(n, s);
      }
      case "FunctionExpression": case "ArrowFunctionExpression": return fn(n, s);
      case "ClassDeclaration": case "ClassExpression": {
        const inner = scope("class", s, true, n);
        if (n.id) {
          const own = declare(n.id.name, "class", inner);
          if (n.type === "ClassDeclaration") { const b = declare(n.id.name, "class", s); if (d?.exported) b.fixed ??= FIXED.exported; link(b, own); site(n.id, s, b); } else site(n.id, inner, own);
        }
        push(n.body, inner); push(n.superClass, inner); pushAll(n.decorators, s); return;
      }
      case "MethodDefinition": case "PropertyDefinition": case "AccessorProperty":
        push(n.value, s); if (n.computed) push(n.key, s); return pushAll(n.decorators, s);
      case "StaticBlock": return pushAll(n.body, scope("body", s, true, n));
      case "BlockStatement": return pushAll(n.body, scope("block", s, s.strict, n));
      case "ForStatement": { const f = scope("block", s, s.strict, n); push(n.body, f); push(n.update, f); push(n.test, f); return push(n.init, f); }
      case "ForInStatement": case "ForOfStatement": { const f = scope("block", s, s.strict, n); push(n.body, f); push(n.right, f); return push(n.left, f); }
      case "SwitchStatement": pushAll(n.cases, scope("block", s, s.strict, n)); return push(n.discriminant, s);
      // one scope for the parameter and the block: the block cannot declare the parameter's name again
      case "CatchClause": { const c = scope("catch", s, s.strict, n); pushAll(n.body.body, c); return push(n.param, c, { kind: "catch" }); }
      case "WithStatement": { const w = scope("with", s, s.strict, n); dynamic(w); push(n.body, w); return push(n.object, s); }
      case "IfStatement": // `if (x) function f(){}` counts as a block around the function
        for (const b of [n.alternate, n.consequent] as (AstNode | null)[]) push(b, b?.type === "FunctionDeclaration" ? scope("block", s, s.strict, b) : s);
        return push(n.test, s);
      case "MemberExpression": if (n.computed) push(n.property, s); return push(n.object, s);
      case "Property": return property(n, s);
      case "LabeledStatement": return push(n.body, s);
      case "ImportDeclaration":
        if (s !== root) break;
        for (const x of n.specifiers as AstNode[]) {
          const imported = x.type === "ImportSpecifier" ? x.imported as AstNode : null;
          site(x.local, s, declare(x.local.name, "import", s), imported ? { kind: "import", short: imported.start === x.local.start, other: moduleName(imported), from: imported.start, to: imported.end } : undefined);
        }
        return;
      case "ExportNamedDeclaration":
        if (s !== root) break;
        push(n.declaration, s, { kind: "const", exported: true });
        if (!n.source) for (const x of n.specifiers as AstNode[]) site(x.local, s, null, { kind: "export", short: x.exported.start === x.local.start, other: moduleName(x.exported), from: x.exported.start, to: x.exported.end });
        return;
      case "ExportDefaultDeclaration": if (s !== root) break; return push(n.declaration, s);
      case "CallExpression":
        if (n.callee.type === "Identifier") {
          if (n.callee.name === "eval") dynamic(s);
          if (n.callee.name === "require" && s.varScope === root && n.arguments.length === 1 && typeof n.arguments[0].value === "string") commonjs = true;
        }
        break;
      case "AssignmentExpression": {
        const left = n.left as AstNode;
        if (s.varScope === root && left.type === "MemberExpression" && left.object.type === "Identifier" && !left.computed && (left.object.name === "exports" || (left.object.name === "module" && left.property.name === "exports"))) commonjs = true;
        break;
      }
      case "UnaryExpression": if (n.operator === "typeof" && n.argument.type === "Identifier" && /^(?:module|exports|require|define)$/.test(n.argument.name)) guarded = true; break;
    }
    if (LEAF.has(n.type)) return;
    if (!GENERIC.has(n.type)) throw new NamesError("unsupported", `This file uses syntax that cannot be renamed safely (${n.type}).`);
    const kids: AstNode[] = []; eachChild(n, (c) => kids.push(c)); pushAll(kids, s);
  };
  pushAll(ast.body, root);
  while (stack.length) visit(stack.pop()!);

  // A function in a block of sloppy code also sets a variable of the function around it (unless a name in between forbids it).
  const implicit = new Set<Binding>(); const doubtful: { name: string; block: Scope }[] = [];
  for (const h of hoisted) {
    const target = h.block.varScope; let clash = false;
    for (let x: Scope | null = h.block.parent; x; x = x.parent) { const b = x.bindings.get(h.name); if (b && (x !== target || (b.kind !== "var" && b.kind !== "function"))) clash = true; if (x === target) break; }
    if (clash) { doubtful.push(h); continue; }
    const had = bindings.length; const b = declare(h.name, "var", target); link(b, h.binding);
    h.binding.crosses ??= [];
    for (let x = h.block.parent!; x !== target; x = x.parent!) { x.through.set(h.name, b); h.binding.crosses.push(x); }
    if (b.index >= had) implicit.add(b); // a variable the source declares nowhere itself
  }

  // Resolve every identifier. `through` doubles as the cache, so the work is bounded by scopes × names, and capped.
  let work = 0;
  const resolve = (name: string, from: Scope): Binding | null => {
    let hit: Binding | null = null; const walked: Scope[] = [];
    for (let s: Scope | null = from; s; s = s.parent) {
      const b = s.bindings.get(name) ?? s.through.get(name);
      if (b !== undefined) { hit = b; break; }
      walked.push(s);
    }
    for (const s of walked) s.through.set(name, hit);
    if ((work += walked.length + 1) > NAMES_LIMITS.work) throw new NamesError("too-complex", "This script has too many nested names to analyse.");
    return hit;
  };
  for (const x of sites) {
    const hit = resolve(x.name, x.scope);
    if (!x.binding) x.binding = hit;
    else if (hit && hit !== x.binding) link(hit, x.binding); // `catch (e) { var e = 1 }` assigns to the caught e
    if (hit && implicit.has(hit)) doubtful.push({ name: x.name, block: x.scope });
  }
  // Whether such a name reaches the outer variable depends on how the file is loaded (script or module): leave all of them alone, and
  // give the name to nothing else on the way up.
  for (const h of doubtful) for (let s: Scope | null = h.block; s; s = s.parent) { const b = s.bindings.get(h.name); if (b) b.fixed ??= FIXED.blockFunction; else s.through.set(h.name, null); }

  const mode: SourceMode = module ? "module" : commonjs && !guarded && !["require", "module", "exports"].some((n) => root.bindings.has(n)) ? "commonjs" : "script";
  if (mode === "commonjs") for (const n of ["require", "module", "exports", "__filename", "__dirname"]) root.through.set(n, null); // the names Node wraps the file in

  const groups: NameGroup[] = []; const of = new Map<Binding, NameGroup>();
  for (const b of bindings) {
    if (b.scope.dynamic) b.fixed ??= FIXED.dynamic;
    if (b.scope === root && mode === "script") b.fixed ??= FIXED.script;
    const r = find(b); let g = of.get(r);
    if (!g) { g = { id: Infinity, name: b.name, kind: b.kind, members: [], sites: [] }; of.set(r, g); groups.push(g); }
    of.set(b, g); g.members.push(b); g.fixed ??= b.fixed;
  }
  const starts = new Map<number, NameGroup>();
  for (const x of sites) if (x.binding) { const g = of.get(x.binding)!; g.sites.push(x); starts.set(x.start, g); if (x.declares) g.id = Math.min(g.id, x.start); }
  groups.sort((a, b) => a.id - b.id);
  return { code, mode, parser, ast, scopes, bindings, sites, ordered: sites.filter((x) => x.binding).sort((a, b) => a.start - b.start), groups, byId: new Map(groups.map((g) => [g.id, g])), groupOf: (b) => of.get(b)!, at: (start) => starts.get(start) };
}
