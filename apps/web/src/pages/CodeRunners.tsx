import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Cpu, Download, FileCode2, FolderInput, FolderOutput, Globe, MonitorSmartphone, Play, Plus, Square, Trash2, Upload, X } from "lucide-react";
import { POLYGLOT_LANGS, ansiSegments, detectRunLanguage, isRemoteLang, pathClash, polyglotLang, workspacePath, type GodboltCompiler, type RunImage } from "@omniforge/core";
import { compileToAsm, compilersFor, ConsentRequiredError, hasRemoteConsent, listRuntimes, runCode, setRemoteConsent, type RunResult } from "@/lib/runtimes";
import { examplesFor } from "@/lib/runtimes/examples";
import { useWorkspace } from "@/lib/workspace";
import { appendChunks, outputBuffer, type Chunk } from "@/components/runtimes/output";
import { ConfirmDialog, type Confirmation } from "@/components/workspace/ConfirmDialog";
import { Badge, Button, Card, Field, Input, SectionTitle, Spinner, Textarea } from "@/components/ui/primitives";
import { Checkbox, Dialog, DialogContent, Select } from "@/components/ui/overlay";
import { cn } from "@/lib/utils";

const RunnerEditor = lazy(() => import("@/components/runtimes/RunnerEditor"));
const STORE = "omniforge.runners.v1";
interface LangState { files: Record<string, string>; active: string; stdin: string; args: string; compilerId?: string }

const load = (): { lang: string; per: Record<string, LangState> } => { try { const v = JSON.parse(localStorage.getItem(STORE) ?? ""); if (v && typeof v.lang === "string" && v.per) return v; } catch { /* first visit / blocked */ } return { lang: "python", per: {} }; };
const save = (v: { lang: string; per: Record<string, LangState> }) => { try { localStorage.setItem(STORE, JSON.stringify(v)); } catch { /* quota / blocked */ } };
const fresh = (lang: string, i = 0): LangState => { const ex = examplesFor(lang)[i]; const L = polyglotLang(lang)!; const files = ex?.files ?? { [L.entry]: "" }; return { files: { ...files }, active: ex?.entry ?? Object.keys(files)[0]!, stdin: ex?.stdin ?? "", args: ex?.args ?? "" }; };
const splitArgs = (s: string) => (s.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map((a) => a.replace(/^(["'])(.*)\1$/, "$2"));
const FG: Record<string, string> = { red: "#e5534b", "bright-red": "#ff6b6b", green: "#57ab5a", "bright-green": "#6bd968", yellow: "#c69026", "bright-yellow": "#e3b341", blue: "#539bf5", "bright-blue": "#6cb6ff", magenta: "#b083f0", "bright-magenta": "#dcbdfb", cyan: "#39c5cf", "bright-cyan": "#56d4dd", white: "#d7dce5", "bright-white": "#ffffff", black: "#768390", "bright-black": "#909dab" };

export default function CodeRunners() {
  const init = useMemo(load, []);
  const [lang, setLang] = useState(init.lang);
  const [per, setPer] = useState<Record<string, LangState>>(init.per);
  const st = per[lang] ?? fresh(lang);
  const L = polyglotLang(lang)!;
  const remote = isRemoteLang(lang);
  const update = useCallback((patch: Partial<LangState>) => setPer((p) => ({ ...p, [lang]: { ...(p[lang] ?? fresh(lang)), ...patch } })), [lang]);
  useEffect(() => { save({ lang, per }); }, [lang, per]);

  const [running, setRunning] = useState(false); const [status, setStatus] = useState("");
  const [chunks, setChunks] = useState<Chunk[]>([]); const [result, setResult] = useState<RunResult | null>(null);
  const [asm, setAsm] = useState<string | null>(null);
  const [consentOpen, setConsentOpen] = useState(false); const [remember, setRemember] = useState(true);
  const [importOpen, setImportOpen] = useState(false); const [adding, setAdding] = useState(false); const [confirming, setConfirming] = useState<Confirmation | null>(null);
  const [compilers, setCompilers] = useState<{ list: GodboltCompiler[]; def?: string } | null>(null); const [compilerErr, setCompilerErr] = useState<string>();
  const abort = useRef<AbortController | null>(null); const preview = useRef<HTMLDivElement>(null); const fileIn = useRef<HTMLInputElement>(null);
  const ws = useWorkspace({ kind: "browser" });
  const info = listRuntimes().find((r) => r.id === lang)!;

  // Compiler list: only fetched after the user allowed godbolt.org (listing compilers sends no code, but stays quiet until then)
  useEffect(() => {
    setCompilers(null); setCompilerErr(undefined);
    if (!remote || !hasRemoteConsent()) return;
    let alive = true;
    compilersFor(lang).then((c) => alive && setCompilers({ list: c.compilers, def: c.defaultId })).catch((e) => alive && setCompilerErr((e as Error).message));
    return () => { alive = false; };
  }, [lang, remote, consentOpen]);

  const run = useCallback(async (opts: { asmOnly?: boolean; skipConsent?: boolean } = {}) => {
    if (running) return;
    if (remote && !hasRemoteConsent() && !opts.skipConsent) { setConsentOpen(true); return; }
    const ctrl = new AbortController(); abort.current = ctrl; const current = () => abort.current === ctrl; // false once the language changed or the page closed
    setRunning(true); setChunks([]); setResult(null); setStatus(""); if (!opts.asmOnly) setAsm(null);
    const buffer = outputBuffer();
    const flushOut = () => { const next = buffer.take(); if (next.length && current()) setChunks((p) => appendChunks(p, next)); };
    const painter = setInterval(flushOut, 80);
    try {
      if (opts.asmOnly) { const a = await compileToAsm(lang, st.files, { entry: st.active, compilerId: st.compilerId, signal: ctrl.signal }); if (current()) setAsm(a.ok ? a.asm : `Compilation failed:\n${a.asm}`); return; }
      const r = await runCode(lang, st.files, {
        entry: L.engine === "sqljs" ? st.active : undefined, stdin: st.stdin, args: splitArgs(st.args), signal: ctrl.signal, compilerId: st.compilerId,
        mount: lang === "jsx" ? preview.current : undefined,
        onOutput: buffer.push, onStatus: (t) => { if (current()) setStatus(t); },
      });
      if (!current()) return;
      if (r.build?.stderr && r.build.code === 0) setChunks((p) => [{ stream: "info", text: `Compiler warnings:\n${r.build!.stderr}` }, ...p]);
      setResult(r);
    } catch (e) {
      flushOut(); if (!current()) return;
      if (e instanceof ConsentRequiredError) setConsentOpen(true);
      else setChunks((p) => [...p, { stream: "stderr", text: `${(e as Error).message}\n` }]);
      setResult(null);
    } finally { clearInterval(painter); flushOut(); if (current()) { setRunning(false); setStatus(""); abort.current = null; } }
  }, [running, remote, lang, st, L.engine]);

  // Changing language or leaving the page has no Stop button left to press, so an endless loop is ended here.
  useEffect(() => () => { abort.current?.abort(); abort.current = null; setRunning(false); setStatus(""); }, [lang]);

  useEffect(() => {
    const k = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); void run(); } };
    window.addEventListener("keydown", k); return () => window.removeEventListener("keydown", k);
  }, [run]);

  const allow = () => { setRemoteConsent(true); if (!remember) setTimeout(() => setRemoteConsent(false), 0); setConsentOpen(false); void run({ skipConsent: true }); };

  /** Adds an empty file, or says why it can't. */
  const addFile = (typed: string): string | null => {
    let name: string; try { name = workspacePath(typed); } catch (e) { return (e as Error).message; }
    const clash = pathClash(Object.keys(st.files), name); if (clash) return clash;
    update({ files: { ...st.files, [name]: "" }, active: name }); return null;
  };
  // Examples, opened files and closed tabs replace typed code, so each offers a way back.
  const offerUndo = (what: string, id: string, before: LangState | undefined) => {
    if (!before || examplesFor(id).some((_, i) => JSON.stringify(fresh(id, i).files) === JSON.stringify(before.files))) return;
    toast(what, { action: { label: "Undo", onClick: () => setPer((p) => ({ ...p, [id]: before })) } });
  };
  const removeFile = (p: string) => { if (Object.keys(st.files).length < 2) return; const files = { ...st.files }; delete files[p]; update({ files, active: p === st.active ? Object.keys(files)[0]! : st.active }); offerUndo(`Removed ${p}`, lang, st); };
  const openFiles = async (list: FileList | null) => {
    if (!list?.length) return;
    const files: Record<string, string> = {};
    for (const f of Array.from(list)) {
      if (f.size > 2_000_000) { toast.error(`${f.name} is over 2 MB`); continue; }
      const text = await f.text(); if (text.includes("\0")) { toast.error(`${f.name} is not a text file`); continue; }
      files[f.name] = text;
    }
    if (fileIn.current) fileIn.current.value = "";
    if (Object.keys(files).length) loadFiles(files);
  };
  const loadFiles = (files: Record<string, string>) => {
    const detected = detectRunLanguage(files);
    if (!detected) { toast.error("Couldn't tell which language these files are — use a known extension"); return; }
    offerUndo("Opened files replaced your code", detected, per[detected]);
    setLang(detected);
    setPer((p) => ({ ...p, [detected]: { ...(p[detected] ?? fresh(detected)), files, active: Object.keys(files)[0]! } }));
    setChunks([]); setResult(null); setAsm(null);
    if (fileIn.current) fileIn.current.value = "";
  };
  const saveToWorkspace = () => {
    for (const p of Object.keys(st.files)) { const clash = ws.get(p) === undefined ? pathClash(ws.paths, p) : null; if (clash) { toast.error(clash); return; } }
    const over = Object.entries(st.files).filter(([p, c]) => { const old = ws.get(p); return old !== undefined && old !== c; }).map(([p]) => p);
    const write = () => { for (const [p, c] of Object.entries(st.files)) ws.set(p, c); toast.success(`${Object.keys(st.files).length} file(s) saved to the workspace`); };
    if (!over.length) { write(); return; }
    setConfirming({ title: `Replace ${over.length > 1 ? `${over.length} files` : over[0]}?`, body: `The workspace already has different contents for ${over.join(", ")}.`, action: "Replace", run: write });
  };
  const download = () => { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([st.files[st.active] ?? ""], { type: "text/plain" })); a.download = st.active.split("/").pop()!; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); };

  const where = remote ? <><Globe className="size-3.5" aria-hidden /> sends code to <strong>godbolt.org</strong> (Compiler Explorer)</> : <><MonitorSmartphone className="size-3.5" aria-hidden /> runs on this device{!info.offline && (lang === "jsx" ? " (React itself loads from esm.sh)" : " (the Ruby runtime downloads once from cdn.jsdelivr.net)")}</>;
  const compilerName = compilers?.list.find((c) => c.id === (st.compilerId ?? compilers.def))?.name;
  const langOptions = POLYGLOT_LANGS.map((l) => ({ value: l.id, label: l.label, hint: l.engine === "godbolt" ? "godbolt.org" : "on device" }));

  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-4 p-4 sm:p-6">
      <SectionTitle title="Code Runners" sub={<>Run Python, JavaScript/TypeScript, React, SQL, Lua and Ruby right here in your browser — free, no account. Compiled languages (Rust, Go, C/C++, Zig, Java, C#, Kotlin, Swift, Haskell …) run on the free <a className="underline" href="https://godbolt.org" target="_blank" rel="noreferrer">Compiler Explorer</a> after you allow it.</>} />

      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center gap-2 border-b border-line p-2" role="toolbar" aria-label="Code runner">
          <div className="w-48"><Select label="Language" value={lang} onValueChange={(v) => { setLang(v); setChunks([]); setResult(null); setAsm(null); }} options={langOptions} /></div>
          <div className="w-44"><Select label="Example" placeholder="Examples…" value="" onValueChange={(v) => { offerUndo("Example loaded in place of your code", lang, per[lang]); update(fresh(lang, Number(v))); setChunks([]); setResult(null); setAsm(null); }} options={examplesFor(lang).map((e, i) => ({ value: String(i), label: e.name }))} /></div>
          {remote && compilers && <div className="w-56"><Select label="Compiler" value={st.compilerId ?? compilers.def ?? ""} onValueChange={(v) => update({ compilerId: v })} options={compilers.list.map((c) => ({ value: c.id, label: c.name }))} /></div>}
          {running
            ? <Button variant="danger" icon={<Square className="size-4" />} onClick={() => abort.current?.abort()}>Stop</Button>
            : <Button variant="primary" icon={<Play className="size-4" />} onClick={() => void run()} data-testid="runner-run" title="Run (Ctrl/Cmd+Enter)">Run</Button>}
          {remote && <Button variant="secondary" icon={<Cpu className="size-4" />} disabled={running} onClick={() => void run({ asmOnly: true })}>Assembly</Button>}
          <span className="ml-auto" />
          <Button size="sm" variant="ghost" icon={<Upload className="size-3.5" />} onClick={() => fileIn.current?.click()}>Open files</Button>
          <input ref={fileIn} type="file" multiple hidden aria-label="Open source files" data-testid="runner-open" onChange={(e) => void openFiles(e.target.files)} />
          <Button size="sm" variant="ghost" icon={<FolderInput className="size-3.5" />} onClick={() => setImportOpen(true)}>From workspace</Button>
          <Button size="sm" variant="ghost" icon={<FolderOutput className="size-3.5" />} onClick={saveToWorkspace}>Save to workspace</Button>
          <Button size="sm" variant="ghost" icon={<Download className="size-3.5" />} onClick={download} aria-label="Download file" />
        </div>

        <div className="grid min-h-[32rem] lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
          <div className="flex min-w-0 flex-col border-b border-line lg:border-b-0 lg:border-r">
            <div className="flex items-center gap-0.5 overflow-x-auto border-b border-line px-1" role="tablist" aria-label="Files">
              {Object.keys(st.files).map((p) => (
                <div key={p} className={cn("group flex shrink-0 items-center rounded-t-md", p === st.active ? "bg-overlay" : "")}>
                  <button role="tab" aria-selected={p === st.active} onClick={() => update({ active: p })} className={cn("flex items-center gap-1.5 px-2.5 py-1.5 font-mono text-xs", p === st.active ? "text-fg" : "text-muted hover:text-fg")}><FileCode2 className="size-3.5" aria-hidden />{p}</button>
                  {Object.keys(st.files).length > 1 && <button aria-label={`Close ${p}`} onClick={() => removeFile(p)} className="mr-1 rounded p-0.5 text-faint opacity-0 hover:text-fg focus-visible:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100"><X className="size-3" /></button>}
                </div>
              ))}
              <Button size="icon-sm" variant="ghost" aria-label="Add file" icon={<Plus className="size-3.5" />} onClick={() => setAdding(true)} />
            </div>
            {/* a set height in one column: with flex-1 the height came from Monaco, which takes its own from here, and each resize caused the next */}
            <div className="h-[26rem] min-h-0 flex-none lg:flex-1" data-testid="runner-editor">
              <Suspense fallback={<div className="grid h-full place-items-center"><Spinner /></div>}>
                <RunnerEditor path={`${lang}/${st.active}`} language={L.monaco} value={st.files[st.active] ?? ""} onChange={(v) => update({ files: { ...st.files, [st.active]: v } })} onRun={() => void run()} />
              </Suspense>
            </div>
            <div className="grid gap-2 border-t border-line p-2 sm:grid-cols-2">
              <label className="text-xs text-muted">stdin<Textarea value={st.stdin} onChange={(e) => update({ stdin: e.target.value })} rows={2} className="mt-1 min-h-0 font-mono text-xs" aria-label="Standard input" placeholder="Input lines for input() / gets / scanf" /></label>
              <label className="text-xs text-muted">Arguments<Input value={st.args} onChange={(e) => update({ args: e.target.value })} className="mt-1 font-mono text-xs" aria-label="Program arguments" placeholder='e.g. --verbose "two words"' /></label>
            </div>
          </div>

          <div className="flex min-w-0 flex-col">
            <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2 text-xs">
              <span className="font-medium">Output</span>
              {running && <Badge tone="info" dot>{status || "Running…"}</Badge>}
              {result && <Badge tone={result.code === 0 ? "ok" : "bad"}>exit {result.code}</Badge>}
              {result && <span className="text-faint" data-testid="runner-duration">{result.durationMs} ms</span>}
              <span className="ml-auto" />
              {(chunks.length > 0 || asm) && <Button size="xs" variant="ghost" icon={<Trash2 className="size-3" />} onClick={() => { setChunks([]); setResult(null); setAsm(null); }}>Clear</Button>}
            </div>
            {lang === "jsx" && <div ref={preview} className="h-64 border-b border-line bg-white" data-testid="runner-preview" aria-label="React preview" />}
            <pre className="min-h-40 flex-1 overflow-auto bg-[#0b0d12] p-3 font-mono text-[12.5px] leading-relaxed whitespace-pre-wrap text-[#d7dce5]" data-testid="runner-output" aria-live="polite">
              {chunks.length === 0 && !running && !result && <span className="text-[#768390]">Press Run (Ctrl/Cmd+Enter). Output appears here.</span>}
              {chunks.map((c, i) => <span key={i} className={c.stream === "stderr" ? "text-[#ff938a]" : c.stream === "info" ? "text-[#e3b341]" : undefined}>{ansiSegments(c.text).map((s, j) => <span key={j} style={{ color: s.fg ? FG[s.fg] ?? s.fg : undefined, fontWeight: s.bold ? 600 : undefined, opacity: s.dim ? 0.7 : undefined }}>{s.text}</span>)}</span>)}
              {result?.notes?.map((n, i) => <span key={`n${i}`} className="block text-[#e3b341]">note: {n}</span>)}
            </pre>
            {result?.images?.length ? <div className="flex flex-wrap gap-2 border-t border-line p-2" data-testid="runner-images">{result.images.map((im: RunImage, i) => <img key={i} alt={`Figure ${i + 1}`} className="max-h-72 rounded border border-line bg-white" src={`data:${im.mime};base64,${im.base64}`} />)}</div> : null}
            {asm !== null && <div className="border-t border-line"><div className="px-3 py-1.5 text-xs font-medium">Assembly {compilerName && <span className="text-faint">· {compilerName}</span>}</div><pre className="max-h-72 overflow-auto bg-[#0b0d12] p-3 font-mono text-xs text-[#d7dce5]" data-testid="runner-asm">{asm}</pre></div>}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line px-3 py-2 text-xs text-muted" data-testid="runner-status">
          <span className="inline-flex items-center gap-1">Engine: <strong className="text-fg">{result?.engine ?? (remote ? `Compiler Explorer${compilerName ? ` · ${compilerName}` : ""}` : info.engine)}</strong></span>
          <span className="inline-flex items-center gap-1">{where}</span>
          {remote && compilerErr && <span className="text-bad">{compilerErr}</span>}
          {remote && hasRemoteConsent() && <button className="underline" onClick={() => { setRemoteConsent(false); setCompilers(null); toast("Compiler Explorer turned off — you'll be asked again before code is sent."); }}>Stop allowing godbolt.org</button>}
          {lang.match(/^(javascript|typescript|jsx)$/) && <span>Browser JavaScript, not Node.js: no file system, processes or servers. npm imports load from esm.sh.</span>}
          {lang === "python" && <span>numpy, pandas, matplotlib and other Pyodide packages load on import; add a requirements.txt for PyPI wheels (pure Python). Network calls from Python obey browser CORS.</span>}
        </div>
      </Card>

      <Dialog open={consentOpen} onOpenChange={setConsentOpen}>
        <DialogContent title="Send this code to godbolt.org?" description={`${L.label} is compiled and run by Compiler Explorer, a free public service — not on your device.`}>
          <div className="space-y-3 text-sm">
            <p>Your source files, stdin and arguments are sent to <strong>godbolt.org</strong> over HTTPS. Don't send secrets or code you may not share. Compiler Explorer limits run time and output and may rate-limit busy periods.</p>
            <label className="flex items-center gap-2"><Checkbox checked={remember} onCheckedChange={(v) => setRemember(v === true)} aria-label="Remember my choice" /> Remember my choice in this browser</label>
            <div className="flex justify-end gap-2"><Button variant="ghost" onClick={() => setConsentOpen(false)}>Cancel</Button><Button variant="primary" onClick={allow} data-testid="runner-consent">Send to godbolt.org and run</Button></div>
          </div>
        </DialogContent>
      </Dialog>

      <AddFileDialog open={adding} onOpenChange={setAdding} suggestion={`util${L.exts[0]}`} onAdd={addFile} />
      <ConfirmDialog ask={confirming} onClose={() => setConfirming(null)} />
      <ImportDialog open={importOpen} onOpenChange={setImportOpen} paths={ws.paths} get={ws.get} onImport={(files) => { loadFiles(files); setImportOpen(false); }} />
    </div>
  );
}

/** Asks for the name in the app itself: the browser's prompt() box does not exist in the macOS app's web view. */
function AddFileDialog({ open, onOpenChange, suggestion, onAdd }: { open: boolean; onOpenChange: (v: boolean) => void; suggestion: string; onAdd: (name: string) => string | null }) {
  const [name, setName] = useState(""); const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (open) { setName(suggestion); setError(null); } }, [open, suggestion]);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Add a file" description="It is run together with your other files." className="max-w-md">
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); const problem = onAdd(name); setError(problem); if (!problem) onOpenChange(false); }}>
          <Field label="File name"><Input autoFocus value={name} onChange={(e) => { setName(e.target.value); setError(null); }} onFocus={(e) => e.target.select()} spellCheck={false} autoCapitalize="off" className="font-mono" /></Field>
          {error && <p role="alert" className="text-sm text-bad">{error}</p>}
          <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button><Button type="submit" variant="primary" disabled={!name.trim()}>Create file</Button></div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ImportDialog({ open, onOpenChange, paths, get, onImport }: { open: boolean; onOpenChange: (v: boolean) => void; paths: string[]; get: (p: string) => string | undefined; onImport: (files: Record<string, string>) => void }) {
  const runnable = paths.filter((p) => detectRunLanguage({ [p]: (get(p) ?? "").slice(0, 200) }));
  const [sel, setSel] = useState<Set<string>>(new Set());
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Import from the workspace" description="Pick source files from your project workspace to run.">
        {runnable.length === 0 ? <p className="text-sm text-muted">No runnable source files in the workspace yet.</p> : (
          <div className="space-y-2">
            <ul className="max-h-72 space-y-1 overflow-auto">{runnable.map((p) => <li key={p}><label className="flex items-center gap-2 font-mono text-xs"><Checkbox checked={sel.has(p)} onCheckedChange={(v) => setSel((s) => { const n = new Set(s); if (v === true) n.add(p); else n.delete(p); return n; })} aria-label={p} />{p}</label></li>)}</ul>
            <div className="flex justify-end"><Button variant="primary" disabled={!sel.size} onClick={() => onImport(Object.fromEntries([...sel].map((p) => [p, get(p) ?? ""])))}>Import {sel.size || ""}</Button></div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
