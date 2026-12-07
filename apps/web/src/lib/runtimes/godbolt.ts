/**
 * Compiled languages through the Compiler Explorer public API (https://godbolt.org, CORS-enabled). The source code IS sent to
 * godbolt.org, so a run needs the user's opt-in first (remembered in this browser). Request/response mapping lives in core.
 */
import { GODBOLT_ORIGIN, adaptSourceForGodbolt, godboltAsm, godboltHttpError, godboltRequest, godboltResult, pickCompiler, polyglotLang, type GodboltCompiler, type PolyglotResult } from "@omniforge/core";

const CONSENT_KEY = "omniforge.runtimes.godbolt-consent";
export const hasRemoteConsent = () => { try { return localStorage.getItem(CONSENT_KEY) === "1"; } catch { return false; } };
export const setRemoteConsent = (on: boolean) => { try { if (on) localStorage.setItem(CONSENT_KEY, "1"); else localStorage.removeItem(CONSENT_KEY); } catch { /* storage blocked */ } };

export class ConsentRequiredError extends Error {
  code = "CONSENT_REQUIRED" as const;
  constructor(lang: string) { super(`${polyglotLang(lang)?.label ?? lang} runs on Compiler Explorer: your code would be sent to godbolt.org. Allow it first (Code Runners page, or setRemoteConsent(true)).`); }
}

const json = { accept: "application/json" };
const lists = new Map<string, Promise<{ compilers: GodboltCompiler[]; defaultId?: string }>>();
let languages: Promise<Record<string, string>> | null = null;

async function getJson(path: string, signal?: AbortSignal) {
  const r = await fetch(`${GODBOLT_ORIGIN}${path}`, { headers: json, signal });
  if (!r.ok) throw new Error(godboltHttpError(r.status, r.headers.get("retry-after")));
  return r.json();
}

/** Compilers for a language that can execute, plus Compiler Explorer's default for it. Cached per page load. */
export function compilersFor(lang: string, signal?: AbortSignal) {
  const gb = polyglotLang(lang)?.godbolt; if (!gb) return Promise.reject(new Error(`${lang} is not a Compiler Explorer language`));
  let p = lists.get(gb);
  if (!p) {
    p = (async () => {
      languages ??= getJson("/api/languages?fields=id,defaultCompiler", signal).then((l: { id: string; defaultCompiler?: string }[]) => Object.fromEntries(l.map((x) => [x.id, x.defaultCompiler ?? ""]))).catch((e) => { languages = null; throw e; });
      const [all, defs] = await Promise.all([getJson(`/api/compilers/${encodeURIComponent(gb)}?fields=id,name,lang,supportsExecute,semver,instructionSet`, signal) as Promise<GodboltCompiler[]>, languages]);
      return { compilers: all.filter((c) => c.supportsExecute), defaultId: defs[gb] };
    })().catch((e) => { lists.delete(gb); throw e; });
    lists.set(gb, p);
  }
  return p;
}

export interface GodboltOpts { entry: string; stdin?: string; args?: string[]; compilerId?: string; compilerArgs?: string; signal?: AbortSignal; timeoutMs?: number }

async function post(compiler: string, body: unknown, o: GodboltOpts) {
  const ctl = new AbortController(); const timeout = o.timeoutMs ?? 90_000;
  const t = setTimeout(() => ctl.abort(new DOMException("timeout", "TimeoutError")), timeout);
  const onAbort = () => ctl.abort(o.signal?.reason); o.signal?.addEventListener("abort", onAbort);
  try {
    const r = await fetch(`${GODBOLT_ORIGIN}/api/compiler/${encodeURIComponent(compiler)}/compile`, { method: "POST", headers: { ...json, "content-type": "application/json" }, body: JSON.stringify(body), signal: ctl.signal });
    if (!r.ok) throw new Error(godboltHttpError(r.status, r.headers.get("retry-after")));
    return await r.json();
  } catch (e) {
    if (o.signal?.aborted) throw new Error("Stopped.");
    if (ctl.signal.aborted) throw new Error(`godbolt.org did not answer within ${Math.round(timeout / 1000)} s — it may be busy; try again.`);
    if (e instanceof TypeError) throw new Error(`Couldn't reach godbolt.org (${e.message}) — are you offline?`);
    throw e;
  } finally { clearTimeout(t); o.signal?.removeEventListener("abort", onAbort); }
}

async function prepare(lang: string, files: Record<string, string>, o: GodboltOpts) {
  if (!hasRemoteConsent()) throw new ConsentRequiredError(lang);
  const { compilers, defaultId } = await compilersFor(lang, o.signal);
  const compiler = (o.compilerId && compilers.find((c) => c.id === o.compilerId)) || pickCompiler(compilers, defaultId);
  if (!compiler) throw new Error(`Compiler Explorer has no compiler that can run ${polyglotLang(lang)?.label ?? lang} right now.`);
  const { source, notes } = adaptSourceForGodbolt(lang, files[o.entry] ?? "");
  const extra = Object.fromEntries(Object.entries(files).filter(([p]) => p !== o.entry));
  return { compiler, source, notes, extra };
}

export async function runOnGodbolt(lang: string, files: Record<string, string>, o: GodboltOpts): Promise<PolyglotResult> {
  const t0 = performance.now();
  const { compiler, source, notes, extra } = await prepare(lang, files, o);
  const res = await post(compiler.id, godboltRequest(lang, source, extra, { args: o.args, stdin: o.stdin, compilerArgs: o.compilerArgs }), o);
  const r = godboltResult(res, compiler.name, Math.round(performance.now() - t0));
  return notes.length ? { ...r, notes } : r;
}

export async function asmOnGodbolt(lang: string, files: Record<string, string>, o: GodboltOpts): Promise<{ asm: string; ok: boolean; compiler: string }> {
  const { compiler, source, extra } = await prepare(lang, files, o);
  const res = await post(compiler.id, godboltRequest(lang, source, extra, { asm: true, compilerArgs: o.compilerArgs }), o);
  return { ...godboltAsm(res), compiler: compiler.name };
}
