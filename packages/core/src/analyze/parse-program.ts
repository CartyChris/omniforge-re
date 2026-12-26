/**
 * JavaScript parser adapter: oxc (Rust, MIT) first, acorn as automatic fallback.
 *
 * oxc is loaded lazily (native binding in Node/Bun, WASM via the package's
 * `browser` field). Until `loadOxc()` has resolved, or whenever oxc is missing,
 * throws, or reports a syntax error, acorn parses the code exactly as before.
 * Both paths return an ESTree Program that acorn-walk can traverse.
 */
import { parse as acornParse, tokenizer, tokTypes as tt, type Node, type TokenType } from "acorn";

export type ParserName = "oxc" | "acorn";
export interface ParsedProgram {
  ast: Node;
  parser: ParserName;
}

type OxcParseSync = (filename: string, code: string, opts: Record<string, unknown>) => { program: any; errors: { message: string }[] };

let oxcParseSync: OxcParseSync | null = null;
let oxcLoad: Promise<boolean> | null = null;
let forceAcorn = typeof process !== "undefined" && process.env?.OMNIFORGE_PARSER === "acorn";

/** Force the acorn path (tests, debugging). */
export function setForceAcorn(v: boolean): void {
  forceAcorn = v;
}

export function oxcAvailable(): boolean {
  return !!oxcParseSync && !forceAcorn;
}

/** Load oxc once. Resolves false (and acorn stays in use) when it cannot load. */
export function loadOxc(): Promise<boolean> {
  oxcLoad ??= (async () => {
    try {
      const spec = "oxc-parser";
      const mod: any = await import(/* @vite-ignore */ spec);
      const fn = mod.parseSync ?? mod.default?.parseSync;
      if (typeof fn !== "function") return false;
      oxcParseSync = fn;
      return true;
    } catch {
      return false;
    }
  })();
  return oxcLoad;
}

function viaOxc(code: string, sourceType: "module" | "script"): Node {
  const r = oxcParseSync!("input.js", code, { sourceType, lang: "js", preserveParens: false });
  if (r.errors?.length) throw new Error(r.errors[0]!.message);
  return r.program as Node;
}

function viaAcorn(code: string, sourceType: "module" | "script"): Node {
  return acornParse(code, {
    ecmaVersion: "latest",
    sourceType,
    allowHashBang: true,
    allowAwaitOutsideFunction: true,
    allowReturnOutsideFunction: true,
    allowImportExportEverywhere: true,
  });
}

const OPEN = new Set<TokenType>([tt.braceL, tt.bracketL, tt.parenL, tt.dollarBraceL]);
const CLOSE = new Set<TokenType>([tt.braceR, tt.bracketR, tt.parenR]);
/** Tokens that nest without a bracket: `a=b=c`, `a?b:c?d:e`, `if(a)if(b)`, `x:y:z:`, `a=>b=>c`, `new new`, `a**b**c`. */
const NESTS = new Set<TokenType>([tt.eq, tt.arrow, tt.question, tt.colon, tt.starstar, tt._if, tt._else, tt._for, tt._while, tt._do, tt._with, tt._new]);

/**
 * oxc runs native recursive code: a few thousand nested levels overflow its stack and kill the whole process, which no
 * try/catch can stop, and scripts come from the site being analysed. Over-estimates on purpose; acorn, which fails with
 * an ordinary error, takes whatever is refused here.
 */
export function safeForOxc(code: string, limit = 500): boolean {
  const outer: number[] = [];
  let level = 0, total = 0, afterSemi = false; // level: weight since the last separator inside the current brackets
  try {
    for (const { type } of tokenizer(code, { ecmaVersion: "latest", allowHashBang: true })) {
      if (afterSemi && type !== tt._else) { total -= level; level = 0; }
      afterSemi = type === tt.semi;
      if (OPEN.has(type)) { outer.push(level); level = 0; total += 1; }
      else if (CLOSE.has(type)) { if (outer.length) { total -= level + 1; level = outer.pop()!; } }
      else if (type === tt.comma) { total -= level; level = 0; }
      else if (type !== tt.semi) { const w = NESTS.has(type) ? 1 : 0.02; level += w; total += w; }
      if (total > limit) return false;
    }
    return true;
  } catch { return false; }
}

/** Parse with oxc when available and safe, else (or on any oxc error) with acorn. Throws only if acorn also fails. */
export function parseProgram(code: string, opts: { sourceType: "module" | "script" }): ParsedProgram {
  if (oxcAvailable() && safeForOxc(code)) {
    try {
      return { ast: viaOxc(code, opts.sourceType), parser: "oxc" };
    } catch {
      /* fall through to acorn */
    }
  }
  return { ast: viaAcorn(code, opts.sourceType), parser: "acorn" };
}

// Start loading eagerly; failure is silent and leaves acorn in charge.
void loadOxc();
