import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import { Binary, Bot, Download, FileUp, FolderInput, Search, Server, Sparkles, Square } from "lucide-react";
import { hex, permString, type AiKind, type AiNote, type DeepResult } from "@omniforge/core";
import { useApp } from "@/lib/store";
import { ask } from "@/lib/ai";
import { binreStatus, deepAnalyse, openLab, takePendingBinary, type BinreTool, type LabFile } from "@/lib/binary";
import { HEX_ROWS, type LabSummary, type Page } from "@/lib/binaryEngine";
import type { Lab as Engine } from "@/lib/binaryRpc";
import { cn } from "@/lib/utils";
import { Badge, Button, Card, CardBody, CopyButton, EmptyState, Input, SectionTitle, Spinner, Stat } from "@/components/ui/primitives";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/overlay";
import { FlowGraph } from "@/components/binary/FlowGraph";

const MAX_FILE = 256 * 1024 * 1024;

function download(name: string, data: string, type: string) {
  const url = URL.createObjectURL(new Blob([data], { type })); const a = document.createElement("a"); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const fmtBytes = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(2)} MB`);

/** Ask the engine something and keep the last answer on screen until the next one is there. */
interface Asked<T> { data?: T; error?: string; busy: boolean }
function useAsk<T>(ask: () => Promise<T>, deps: unknown[]): Asked<T> {
  const [s, setS] = useState<Asked<T>>({ busy: true });
  useEffect(() => {
    let on = true; setS((p) => ({ data: p.data, busy: true }));
    ask().then((data) => { if (on) setS({ data, busy: false }); }, (e: Error) => { if (on) setS(e.name === "AbortError" ? { busy: false } : { error: e.message, busy: false }); });
    return () => { on = false; };
  }, deps);
  return s;
}
const Failed = ({ error }: { error: string }) => <div role="alert" className="break-words rounded-xl border border-bad/30 bg-bad/10 p-3 text-sm text-bad">{error}</div>;
/** What to show in place of an answer that isn't there: the error, or that it is being worked out. */
const Waiting = ({ s }: { s: Asked<unknown> }) => (s.error ? <Failed error={s.error} /> : s.busy && !s.data ? <div role="status" className="flex items-center gap-2 text-sm text-muted"><Spinner /> Working…</div> : null);
const PAGE = 1000;
function Pager({ what, page, at, go }: { what: string; page: Page<unknown>; at: number; go: (at: number) => void }) {
  if (page.matched <= PAGE) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
      <Button size="xs" aria-label={`Previous ${what}`} disabled={at === 0} onClick={() => go(Math.max(0, at - PAGE))}>Previous</Button>
      <span>{(at + 1).toLocaleString("en")} to {(at + page.items.length).toLocaleString("en")}</span>
      <Button size="xs" aria-label={`Next ${what}`} disabled={at + PAGE >= page.matched} onClick={() => go(at + PAGE)}>Next</Button>
    </div>
  );
}

interface Opened { name: string; size: number; source?: string }
export default function BinaryLab() {
  const [file, setFile] = useState<Opened | null>(null);
  const [lab, setLab] = useState<Engine | null>(null);
  const [a, setA] = useState<LabSummary | null>(null);
  const [step, setStep] = useState<string | null>(null); // what is being done while a file is read or analysed
  const [error, setError] = useState<string | null>(null);
  const [slice, setSlice] = useState(0);
  const [tab, setTab] = useState("overview");
  const [ai, setAi] = useState<AiNote[]>([]);
  const [deep, setDeep] = useState<DeepResult | undefined>();
  const inputRef = useRef<HTMLInputElement>(null);
  const busy = step !== null;

  const seq = useRef(0); // a newer file wins over one still being read or analysed
  const running = useRef<{ stop: AbortController; lab?: Engine } | null>(null);
  /** End the engine of the file before, whatever it is doing. Returns the turn of what comes next. */
  const halt = useCallback(() => { running.current?.stop.abort(); running.current?.lab?.close(); running.current = null; return ++seq.current; }, []);
  const load = useCallback(async (f: LabFile) => {
    const id = halt(); const mine: { stop: AbortController; lab?: Engine } = { stop: new AbortController() }; running.current = mine;
    setStep("Starting…"); setError(null); setA(null); setLab(null); setAi([]); setDeep(undefined); setSlice(0); setFile({ name: f.name, size: f.bytes.length, source: f.source });
    try {
      const { lab: next, summary } = await openLab(f, { signal: mine.stop.signal, onProgress: (m) => { if (running.current === mine) setStep((was) => (was === null ? null : m)); } });
      if (id !== seq.current) { next.close(); return; }
      mine.lab = next; setLab(next); setA(summary); setTab("overview");
    } catch (e) { if (id === seq.current) setError((e as Error).message); }
    finally { if (id === seq.current) setStep(null); }
  }, [halt]);
  const pickSlice = async (i: number) => {
    if (!lab) return; const id = ++seq.current; setStep("Starting…"); setError(null); setA(null); setAi([]); setDeep(undefined); setSlice(i);
    try { const summary = await lab.api.open(i); if (id === seq.current) { setA(summary); setTab("overview"); } }
    catch (e) { if (id === seq.current) setError((e as Error).message); }
    finally { if (id === seq.current) setStep(null); }
  };
  const stop = () => { halt(); setStep(null); setA(null); setLab(null); setFile(null); toast.info("Analysis stopped. Open the file again to start over."); };
  const shown = useRef(false);
  useEffect(() => {
    shown.current = true; const p = takePendingBinary(); if (p) void load(p);
    // checked a moment later: in development React leaves and shows a page once more right away
    return () => { shown.current = false; setTimeout(() => { if (!shown.current) halt(); }, 0); };
  }, [load, halt]);

  const onFiles = async (files: FileList | null) => {
    const f = files?.[0]; if (!f) return;
    if (f.size > MAX_FILE) { setError(`${f.name} is ${fmtBytes(f.size)}; the in-browser lab handles up to ${fmtBytes(MAX_FILE)}.`); return; }
    const id = halt(); setStep(`Reading ${f.name}…`); setError(null); setA(null); setLab(null); setFile(null);
    try { const bytes = new Uint8Array(await f.arrayBuffer()); if (id === seq.current) await load({ name: f.name, bytes }); }
    catch (e) { if (id === seq.current) { setStep(null); setError(`${f.name} could not be read: ${(e as Error).message}`); } }
  };

  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-4 p-4 sm:p-6">
      <SectionTitle title="Binary Lab" sub="ELF, PE, Mach-O (incl. universal) and WebAssembly — parsed and disassembled entirely in your browser. Files never leave this device." />
      <div
        className="flex flex-wrap items-center gap-3 rounded-xl border border-dashed border-line-strong bg-surface p-4"
        onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); void onFiles(e.dataTransfer.files); }}
      >
        <FileUp className="size-5 text-muted" />
        <div className="min-w-0 flex-1 text-sm">{file ? <><span className="font-medium">{file.name}</span> <span className="text-muted">· {fmtBytes(file.size)}{file.source ? ` · from ${file.source}` : ""}</span></> : <span className="text-muted">Drop an executable, library or .wasm here</span>}</div>
        <input ref={inputRef} type="file" className="hidden" data-testid="binary-file" onChange={(e) => { void onFiles(e.target.files); e.target.value = ""; }} />
        <Button variant="primary" icon={<FolderInput className="size-4" />} onClick={() => inputRef.current?.click()}>Open file</Button>
      </div>
      {error && <Failed error={error} />}
      {busy && <div className="flex flex-wrap items-center gap-2 text-sm text-muted"><Spinner /><span role="status" className="min-w-0 break-words" data-testid="binary-progress">{step}</span><Button size="sm" icon={<Square className="size-3.5" />} onClick={stop}>Stop</Button></div>}
      {lab?.mode === "page" && <p className="text-xs text-muted">This browser could not start a background worker, so the page can pause during long steps.</p>}
      {!file && !busy && !error && <EmptyState icon={<Binary className="size-6" />} title="No binary loaded" body="Open a file to see headers, sections, imports, strings, entropy, a hex view, disassembly with control-flow graphs, and WebAssembly text. You can also open WebAssembly modules and downloads found by a website analysis (Investigation → Binaries)." />}
      {file && lab && a && (
        <Lab name={file.name} lab={lab} a={a} tab={tab} setTab={setTab} ai={ai} setAi={setAi} deep={deep} setDeep={setDeep} slice={slice} onSlice={(i) => void pickSlice(i)} />
      )}
    </div>
  );
}

function Lab({ name, lab, a, tab, setTab, ai, setAi, deep, setDeep, slice, onSlice }: { name: string; lab: Engine; a: LabSummary; tab: string; setTab: (t: string) => void; ai: AiNote[]; setAi: React.Dispatch<React.SetStateAction<AiNote[]>>; deep?: DeepResult; setDeep: (d: DeepResult) => void; slice: number; onSlice: (i: number) => void }) {
  const { info } = a;
  const nav = useNavigate();
  const saveInvestigation = useApp((s) => s.saveInvestigation);
  const project = useApp((s) => s.project);
  const slices = a.slices ?? [];
  const [making, setMaking] = useState(false);
  /** Reports are put together by the engine; the buttons wait for it. */
  const make = async (fn: () => Promise<void>) => { setMaking(true); try { await fn(); } catch (e) { toast.error((e as Error).message); } finally { setMaking(false); } };
  const notes = { deep, ai };
  const tabs = [
    { id: "overview", label: "Overview" }, { id: "sections", label: "Sections", count: info.sections.length }, { id: "symbols", label: "Imports & symbols", count: info.imports.length + info.exports.length + info.symbols.length },
    { id: "strings", label: "Strings" }, { id: "hex", label: "Hex" },
    ...(a.functions ? [{ id: "functions", label: "Functions", count: a.functions.count }] : []),
    ...(a.wat ? [{ id: "wasm", label: "WebAssembly", count: a.wat.functions.length }] : []),
    { id: "deep", label: "Deep analysis" }, { id: "report", label: "Report" },
  ];
  return (
    <div className="flex flex-col gap-3">
      {slices.length > 1 && <div className="flex flex-wrap items-center gap-2 text-sm"><span className="text-muted">Universal binary — slice:</span>{slices.map((s, i) => <Button key={i} size="sm" aria-pressed={i === slice} variant={i === slice ? "primary" : "secondary"} onClick={() => onSlice(i)}>{s}</Button>)}</div>}
      {a.disasmError && <div className="rounded-xl border border-warn/30 bg-warn/10 p-3 text-[13px] text-warn">{a.disasmError}</div>}
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>{tabs.map((t) => <TabsTrigger key={t.id} value={t.id}>{t.label}{t.count !== undefined && <Badge className="ml-1.5">{t.count}</Badge>}</TabsTrigger>)}</TabsList>
        <div className="pt-4">
          <TabsContent value="overview"><Overview lab={lab} a={a} /></TabsContent>
          <TabsContent value="sections"><Sections lab={lab} a={a} /></TabsContent>
          <TabsContent value="symbols"><Symbols a={a} /></TabsContent>
          <TabsContent value="strings"><Strings lab={lab} a={a} /></TabsContent>
          <TabsContent value="hex"><Hex lab={lab} /></TabsContent>
          {a.functions && <TabsContent value="functions"><Functions lab={lab} a={a} functions={a.functions} ai={ai} setAi={setAi} /></TabsContent>}
          {a.wat && <TabsContent value="wasm"><Wasm lab={lab} a={a} wat={a.wat} ai={ai} setAi={setAi} /></TabsContent>}
          <TabsContent value="deep"><Deep name={name} lab={lab} deep={deep} setDeep={setDeep} /></TabsContent>
          <TabsContent value="report">
            <Card><CardBody className="flex flex-col gap-3">
              <p className="text-sm text-muted">The report contains the parsed facts, function list, WebAssembly call graph, any desktop decompiler output and every AI note (labelled as inferred), with provenance for each.</p>
              <div className="flex flex-wrap gap-2">
                <Button icon={<Download className="size-4" />} disabled={making} onClick={() => void make(async () => download(`${name}.binary-report.json`, await lab.api.reportJson(notes), "application/json"))}>Export JSON</Button>
                <Button icon={<Download className="size-4" />} disabled={making} onClick={() => void make(async () => download(`${name}.binary-report.md`, await lab.api.reportMarkdown(notes), "text/markdown"))}>Export Markdown</Button>
                <Button variant="primary" disabled={!project || making} title={project ? undefined : "Open or create a project first"} onClick={() => void make(async () => { const inv = await lab.api.investigation(notes); saveInvestigation(inv); toast.success("Saved to investigations", { action: { label: "Open", onClick: () => nav(`/investigations/${inv.id}`) } }); })}>Save to investigation</Button>
              </div>
            </CardBody></Card>
          </TabsContent>
        </div>
      </Tabs>
    </div>
  );
}

/* ---------------- overview ---------------- */

function Overview({ lab, a }: { lab: Engine; a: LabSummary }) {
  const { info } = a;
  const hashes = useAsk(() => lab.api.hashes(), [lab, a]); const h = hashes.data;
  const ent = useAsk(() => lab.api.overview(), [lab, a]); const win = ent.data?.windows ?? [];
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card><CardBody className="flex flex-col gap-3">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Stat label="Format" value={<span data-testid="bin-kind" className="text-sm">{info.kind}</span>} />
          <Stat label="Architecture" value={<span data-testid="bin-arch">{info.arch}</span>} sub={`${info.bits}-bit ${info.endian}`} />
          <Stat label="Entry" value={<span data-testid="bin-entry" className="font-mono text-sm">{info.entry !== undefined ? hex(info.entry) : "—"}</span>} />
          <Stat label="Entropy" value={ent.data ? ent.data.entropy.toFixed(2) : "…"} sub="bits / byte" />
        </div>
        <table className="w-full text-[13px]"><tbody>
          {info.headers.map((f, i) => <tr key={i} className="border-t border-line"><td className="py-1 pr-3 text-muted">{f.label}</td><td className="break-all py-1 font-mono">{f.value}</td></tr>)}
        </tbody></table>
        {info.warnings.length > 0 && <div className="text-xs text-warn">{info.warnings.slice(0, 8).map((w, i) => <div key={i}>⚠ {w}</div>)}</div>}
      </CardBody></Card>
      <div className="flex flex-col gap-4">
        <Card><CardBody>
          <SectionTitle title="Hashes" />
          <table className="w-full text-[12px]"><tbody>
            {([["SHA-256", h?.sha256 ?? ""], ["SHA-1", h?.sha1 ?? ""], ["MD5", h?.md5 ?? ""], ...(h?.imphash ? [["Imphash", h.imphash]] : [])] as [string, string][]).map(([k, v]) => <tr key={k} className="border-t border-line"><td className="py-1 pr-3 text-muted">{k}</td><td className="break-all py-1 font-mono" data-testid={`hash-${k.toLowerCase()}`}>{v || <span className="text-faint">{hashes.busy ? "calculating…" : "not available"}</span>}</td><td className="w-8 text-right">{v && <CopyButton text={v} label="" />}</td></tr>)}
          </tbody></table>
          {hashes.error && <Failed error={hashes.error} />}
        </CardBody></Card>
        <Card><CardBody>
          <SectionTitle title="Entropy across the file" sub="High (≥ 7.2) regions are usually compressed or encrypted." />
          <Waiting s={ent} />
          <svg viewBox={`0 0 ${Math.max(1, win.length)} 40`} preserveAspectRatio="none" className="h-16 w-full" role="img" aria-label="Entropy per window">
            {win.map((w, i) => <rect key={i} x={i} y={40 - (w.entropy / 8) * 40} width={1} height={(w.entropy / 8) * 40} fill={w.entropy >= 7.2 ? "var(--bad)" : w.entropy >= 6 ? "var(--warn)" : "var(--accent)"} />)}
          </svg>
          <div className="flex justify-between text-[11px] text-faint"><span>0x0</span><span>{hex(lab.size)}</span></div>
        </CardBody></Card>
        <Card><CardBody>
          <SectionTitle title="Libraries" sub={`${info.libraries.length} linked`} />
          <div className="flex flex-wrap gap-1.5">{info.libraries.length ? info.libraries.map((l) => <Badge key={l}>{l}</Badge>) : <span className="text-xs text-muted">None (static or self-contained)</span>}</div>
        </CardBody></Card>
      </div>
    </div>
  );
}

/* ---------------- sections ---------------- */

function Sections({ lab, a }: { lab: Engine; a: LabSummary }) {
  const se = useAsk(() => lab.api.sections(), [lab, a]);
  return (
    <Card><CardBody className="overflow-x-auto">
      {se.error && <Failed error={se.error} />}
      <table className="w-full text-[12px]" data-testid="sections">
        <thead className="text-left text-muted"><tr><th className="py-1 pr-3">Name</th><th className="pr-3">Address</th><th className="pr-3">Size</th><th className="pr-3">File offset</th><th className="pr-3">Perms</th><th className="pr-3">Type</th><th>Entropy</th></tr></thead>
        <tbody>{a.info.sections.map((s, i) => { const e = se.data?.[i]; return (
          <tr key={i} className="border-t border-line font-mono" data-testid="section-row">
            <td className="py-1 pr-3">{s.name}</td><td className="pr-3">{hex(s.addr)}</td><td className="pr-3">{s.size}</td><td className="pr-3">{hex(s.offset)}</td>
            <td className={cn("pr-3", s.perms.x && "text-accent", s.perms.w && s.perms.x && "text-bad")}>{permString(s.perms)}</td><td className="pr-3 text-muted">{s.type ?? ""}</td>
            <td>{e ? <span className={cn(e.entropy >= 7.2 && "text-bad")} title={e.hint}>{e.entropy.toFixed(2)}{e.hint ? " ⚠" : ""}</span> : se.busy ? "…" : "—"}</td>
          </tr>); })}</tbody>
      </table>
      {a.info.segments.length > 0 && <>
        <SectionTitle className="mt-4" title="Segments" />
        <table className="w-full text-[12px]"><tbody>{a.info.segments.map((s, i) => <tr key={i} className="border-t border-line font-mono"><td className="py-1 pr-3">{s.name}</td><td className="pr-3">{hex(s.addr)}</td><td className="pr-3">{s.size}</td><td>{permString(s.perms)}</td></tr>)}</tbody></table>
      </>}
    </CardBody></Card>
  );
}

/* ---------------- imports / exports / symbols ---------------- */

function Symbols({ a }: { a: LabSummary }) {
  const [q, setQ] = useState("");
  const f = (s: string) => !q || s.toLowerCase().includes(q.toLowerCase());
  const { info } = a;
  return (
    <div className="flex flex-col gap-3">
      <Input placeholder="Filter names…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Filter symbols" className="max-w-sm" />
      <div className="grid gap-4 lg:grid-cols-3">
        <Card><CardBody><SectionTitle title="Imports" sub={`${info.imports.length}`} />
          <ul className="max-h-[480px] overflow-auto font-mono text-[12px]" data-testid="imports">{info.imports.filter((i) => f(i.name)).slice(0, 2000).map((i, k) => <li key={k} className="truncate border-t border-line py-0.5" title={i.detail}>{i.name}{i.library && <span className="text-faint"> · {i.library}</span>}</li>)}</ul>
        </CardBody></Card>
        <Card><CardBody><SectionTitle title="Exports" sub={`${info.exports.length}`} />
          <ul className="max-h-[480px] overflow-auto font-mono text-[12px]">{info.exports.filter((e) => f(e.name)).slice(0, 2000).map((e, k) => <li key={k} className="truncate border-t border-line py-0.5">{e.name} <span className="text-faint">{hex(e.addr)}</span></li>)}</ul>
        </CardBody></Card>
        <Card><CardBody><SectionTitle title="Symbols" sub={`${info.symbols.length}`} />
          <ul className="max-h-[480px] overflow-auto font-mono text-[12px]">{info.symbols.filter((s) => f(s.name)).slice(0, 2000).map((s, k) => <li key={k} className="truncate border-t border-line py-0.5">{s.name} <span className="text-faint">{s.kind} {hex(s.addr)}</span></li>)}</ul>
        </CardBody></Card>
      </div>
    </div>
  );
}

/* ---------------- strings ---------------- */

function Strings({ lab, a }: { lab: Engine; a: LabSummary }) {
  const [min, setMin] = useState(5); const [q, setQ] = useState(""); const [utf16, setUtf16] = useState(true);
  const [at, setAt] = useState(0); useEffect(() => setAt(0), [min, q, utf16]);
  const found = useAsk(() => lab.api.strings({ min, utf16, q, offset: at, limit: PAGE }), [lab, a, min, utf16, q, at]); const f = found.data;
  return (
    <Card><CardBody className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative max-w-sm flex-1"><Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-faint" /><Input className="pl-8" placeholder="Search strings…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search strings" data-testid="strings-search" /></div>
        <label className="flex items-center gap-2 text-sm text-muted">Min length <Input type="number" min={3} max={64} value={min} onChange={(e) => setMin(Math.max(3, Math.min(64, Number(e.target.value) || 5)))} className="w-20" aria-label="Minimum string length" /></label>
        <label className="flex items-center gap-2 text-sm text-muted"><input type="checkbox" checked={utf16} onChange={(e) => setUtf16(e.target.checked)} /> UTF-16LE</label>
        <span className="text-xs text-muted" data-testid="strings-count">{f && <>{f.matched} of {f.total}{f.total >= 50_000 ? "+" : ""}</>}</span>
      </div>
      <Waiting s={found} />
      {f && <Pager what="strings" page={f} at={at} go={setAt} />}
      <div className="max-h-[560px] overflow-auto">
        <table className="w-full text-[12px]" data-testid="strings"><tbody>
          {f?.items.map((s, i) => <tr key={i} className="border-t border-line align-top"><td className="whitespace-nowrap py-0.5 pr-3 font-mono text-faint">{hex(s.offset)}</td><td className="whitespace-nowrap pr-3 text-faint">{s.section ?? ""}</td><td className="pr-3 text-faint">{s.encoding === "utf16le" ? "U16" : ""}</td><td className="break-all font-mono">{s.text}</td></tr>)}
        </tbody></table>
      </div>
    </CardBody></Card>
  );
}

/* ---------------- hex ---------------- */

function Hex({ lab }: { lab: Engine }) {
  const [start, setStart] = useState(0); const [go, setGo] = useState("");
  const rows = useAsk(() => lab.api.hex(start), [lab, start]);
  const page = HEX_ROWS * 16; const clamp = (n: number) => Math.max(0, Math.min(Math.floor((lab.size - 1) / 16) * 16, n));
  return (
    <Card><CardBody className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={() => setStart(clamp(start - page))} disabled={start === 0}>Previous</Button>
        <Button size="sm" onClick={() => setStart(clamp(start + page))} disabled={start + page >= lab.size}>Next</Button>
        <form className="flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); const n = parseInt(go.replace(/^0x/i, ""), 16); if (Number.isFinite(n)) setStart(clamp(Math.floor(n / 16) * 16)); }}>
          <Input value={go} onChange={(e) => setGo(e.target.value)} placeholder="Go to offset (hex)" className="w-44" aria-label="Go to offset" /><Button size="sm" type="submit">Go</Button>
        </form>
      </div>
      <pre className="overflow-x-auto font-mono text-[12px] leading-5" data-testid="hex">{rows.data}</pre>
      <Waiting s={rows} />
    </CardBody></Card>
  );
}

/* ---------------- functions: listing + CFG + AI ---------------- */

function Functions({ lab, a, functions, ai, setAi }: { lab: Engine; a: LabSummary; functions: NonNullable<LabSummary["functions"]>; ai: AiNote[]; setAi: React.Dispatch<React.SetStateAction<AiNote[]>> }) {
  const [q, setQ] = useState(""); const [at, setAt] = useState(0); useEffect(() => setAt(0), [q]);
  const [sel, setSel] = useState<number | undefined>(functions.initial);
  const [view, setView] = useState<"listing" | "cfg">("listing");
  const list = useAsk(() => lab.api.functions({ q, offset: at, limit: PAGE }), [lab, a, q, at]);
  return (
    <div className="grid gap-4 lg:grid-cols-[260px_minmax(0,1fr)]">
      <Card><CardBody className="flex flex-col gap-2 p-3">
        <Input placeholder="Find function…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Find function" />
        <Waiting s={list} />
        {list.data && <Pager what="functions" page={list.data} at={at} go={setAt} />}
        <ul className="max-h-[640px] overflow-auto text-[12px]" data-testid="functions">{list.data?.items.map((f) => (
          <li key={f.addr}><button className={cn("flex w-full items-center justify-between gap-2 rounded px-2 py-1 text-left font-mono hover:bg-overlay", f.addr === sel && "bg-accent/15 text-accent")} onClick={() => setSel(f.addr)} title={`${f.source}${f.thunk ? ` → ${f.thunk}` : ""}`}>
            <span className="truncate">{f.name}</span><span className="shrink-0 text-faint">{hex(f.addr)}</span>
          </button></li>
        ))}</ul>
        <div className="text-[11px] text-faint">{functions.count} functions · disassembled in {a.ms} ms</div>
      </CardBody></Card>
      {sel !== undefined ? <FunctionView key={sel} lab={lab} addr={sel} view={view} setView={setView} onGo={setSel} ai={ai} setAi={setAi} /> : <EmptyState title="Pick a function" />}
    </div>
  );
}

function FunctionView({ lab, addr, view, setView, onGo, ai, setAi }: { lab: Engine; addr: number; view: "listing" | "cfg"; setView: (v: "listing" | "cfg") => void; onGo: (addr: number) => void; ai: AiNote[]; setAi: React.Dispatch<React.SetStateAction<AiNote[]>> }) {
  const got = useAsk(() => lab.api.fn(addr), [lab, addr]); const fn = got.data;
  if (!fn) return <Waiting s={got} />;
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <Card><CardBody className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="font-mono text-sm font-semibold" data-testid="fn-name">{fn.name}</h3><Badge>{hex(fn.addr)}</Badge><Badge>{fn.size} bytes</Badge><Badge>{fn.blocks} blocks</Badge><Badge tone="neutral">{fn.source}</Badge>
          {fn.thunk && <Badge tone="info">thunk → {fn.thunk}</Badge>}{fn.truncated && <Badge tone="warn">truncated</Badge>}
          <span className="ml-auto flex gap-1"><Button size="sm" variant={view === "listing" ? "primary" : "secondary"} onClick={() => setView("listing")}>Listing</Button><Button size="sm" variant={view === "cfg" ? "primary" : "secondary"} onClick={() => setView("cfg")}>Graph</Button></span>
        </div>
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-muted">
          <span>Called by: {fn.callers.length ? fn.callers.map((c) => <button key={c.addr} className="mr-1.5 font-mono text-accent hover:underline" onClick={() => onGo(c.addr)}>{c.name}</button>) : "—"}</span>
          <span>Calls: {fn.calls.length ? fn.calls.map((c, i) => c.to !== undefined ? <button key={i} className="mr-1.5 font-mono text-accent hover:underline" onClick={() => onGo(c.to!)}>{c.name}</button> : <span key={i} className="mr-1.5 font-mono">{c.name}</span>) : "—"}</span>
        </div>
      </CardBody></Card>
      {view === "listing"
        ? <Card><CardBody className="max-h-[600px] overflow-auto p-0"><pre className="w-max min-w-full p-3 font-mono text-[12px] leading-5" data-testid="listing">{fn.lines.map((l, i) => (
            <div key={i}>{l.label && <div className="mt-1 text-accent">{l.label}:</div>}<span className="text-faint">{l.address.toString(16).padStart(8, "0")}  </span><span className="text-faint">{l.bytes.padEnd(24).slice(0, 24)} </span><span className="font-semibold">{l.mnemonic.padEnd(7)}</span> {l.opStr}{l.comment && <span className="text-ok">    ; {l.comment}</span>}</div>
          ))}</pre></CardBody></Card>
        : <FlowGraph nodes={fn.graph.nodes} edges={fn.graph.edges} testId="cfg" />}
      <AiPanel subject={fn.name} address={hex(fn.addr)} build={(k) => lab.api.prompt(k, addr)} ai={ai} setAi={setAi} />
    </div>
  );
}

/* ---------------- WebAssembly ---------------- */

function Wasm({ lab, a, wat, ai, setAi }: { lab: Engine; a: LabSummary; wat: NonNullable<LabSummary["wat"]>; ai: AiNote[]; setAi: React.Dispatch<React.SetStateAction<AiNote[]>> }) {
  const [sel, setSel] = useState<string | undefined>(wat.initial);
  const [view, setView] = useState<"wat" | "graph">("wat");
  const text = useAsk(async () => (sel === undefined ? undefined : lab.api.wat(sel)), [lab, a, sel]); const fn = text.data?.name === sel ? text.data : undefined;
  const calls = useAsk(async () => (view === "graph" ? lab.api.callGraph() : undefined), [lab, a, view === "graph"]);
  const nodes = useMemo(() => calls.data?.nodes.map((n) => ({ ...n, selected: n.id === sel })), [calls.data, sel]);
  return (
    <div className="grid gap-4 lg:grid-cols-[260px_minmax(0,1fr)]">
      <Card><CardBody className="flex flex-col gap-2 p-3">
        <ul className="max-h-[640px] overflow-auto text-[12px]" data-testid="wasm-functions">{wat.functions.map((f) => (
          <li key={f.name}><button className={cn("flex w-full items-center justify-between gap-2 rounded px-2 py-1 text-left font-mono hover:bg-overlay", f.name === sel && "bg-accent/15 text-accent")} onClick={() => setSel(f.name)}>
            <span className="truncate">{f.name}</span><span className="shrink-0 text-faint">{f.imported ? "import" : `#${f.index}`}</span>
          </button></li>
        ))}</ul>
        <div className="text-[11px] text-faint">{a.info.imports.length} imports · {a.info.exports.length} exports</div>
      </CardBody></Card>
      <div className="flex min-w-0 flex-col gap-3">
        <div className="flex gap-1"><Button size="sm" variant={view === "wat" ? "primary" : "secondary"} onClick={() => setView("wat")}>WAT</Button><Button size="sm" variant={view === "graph" ? "primary" : "secondary"} onClick={() => setView("graph")}>Call graph</Button></div>
        {view === "wat"
          ? <Card><CardBody className="max-h-[600px] overflow-auto"><pre className="font-mono text-[12px] leading-5" data-testid="wat">{fn?.text ?? ""}</pre>{!fn && <Waiting s={text} />}{fn && <div className="mt-2 text-[12px] text-muted">Calls: {fn.calls.join(", ") || "—"}{fn.callIndirect ? ` · ${fn.callIndirect} indirect` : ""}</div>}</CardBody></Card>
          : !calls.data || !nodes ? <Waiting s={calls} /> : <FlowGraph nodes={nodes} edges={calls.data.edges} onSelect={(id) => { setSel(id); setView("wat"); }} testId="callgraph" />}
        {fn && !fn.imported && <AiPanel subject={fn.name} address={`#${fn.index}`} build={(k) => lab.api.prompt(k, fn.name)} ai={ai} setAi={setAi} />}
      </div>
    </div>
  );
}

/* ---------------- AI assist (always labelled as inferred) ---------------- */

const AI_LABEL: Record<AiKind, string> = { explain: "Explain", decompile: "Decompile to pseudo-C", names: "Suggest names" };
function AiPanel({ subject, address, build, ai, setAi }: { subject: string; address: string; build: (k: AiKind) => Promise<{ system: string; prompt: string }>; ai: AiNote[]; setAi: React.Dispatch<React.SetStateAction<AiNote[]>> }) {
  const [running, setRunning] = useState<AiKind | null>(null); const [live, setLive] = useState(""); const ctrl = useRef<AbortController | null>(null);
  useEffect(() => () => ctrl.current?.abort(), []);
  const notes = ai.filter((n) => n.function === subject && n.address === address);
  const run = async (k: AiKind) => {
    ctrl.current?.abort(); const c = new AbortController(); ctrl.current = c; setRunning(k); setLive("");
    try {
      const { system, prompt } = await build(k); if (c.signal.aborted) return;
      const r = await ask("code", prompt, { system, signal: c.signal, json: k === "names", onText: setLive, maxTokens: 3000 });
      setAi((xs) => [...xs.filter((x) => !(x.function === subject && x.address === address && x.kind === k)), { function: subject, address, kind: k, model: `${r.model.provider}/${r.model.id}`, text: r.text, at: new Date().toISOString() }]);
    } catch (e) { if ((e as Error).name !== "AbortError") toast.error((e as Error).message); }
    finally { setRunning(null); setLive(""); }
  };
  return (
    <Card><CardBody className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Bot className="size-4 text-muted" /><span className="text-sm font-medium">AI assist</span>
        <span className="text-xs text-muted">sends this function's listing to your selected model</span>
        <span className="ml-auto flex flex-wrap gap-1">{(Object.keys(AI_LABEL) as AiKind[]).map((k) => <Button key={k} size="sm" icon={<Sparkles className="size-3.5" />} loading={running === k} disabled={!!running && running !== k} onClick={() => void run(k)}>{AI_LABEL[k]}</Button>)}</span>
      </div>
      {running && live && <AiOut kind={running} model="…" text={live} />}
      {notes.map((n) => <AiOut key={n.kind} kind={n.kind} model={n.model} text={n.text} />)}
    </CardBody></Card>
  );
}
function AiOut({ kind, model, text }: { kind: AiKind; model: string; text: string }) {
  return (
    <div className="rounded-lg border border-warn/30 bg-warn/5 p-3" data-testid={`ai-${kind}`}>
      <div className="mb-1 flex flex-wrap items-center gap-2 text-[11px]"><Badge tone="warn">AI-inferred</Badge><span className="text-muted">{AI_LABEL[kind]} · {model} · may be wrong — check it against the listing</span></div>
      <pre className="whitespace-pre-wrap font-mono text-[12px] leading-5">{text}</pre>
    </div>
  );
}

/* ---------------- desktop deep analysis ---------------- */

function Deep({ name, lab, deep, setDeep }: { name: string; lab: Engine; deep?: DeepResult; setDeep: (d: DeepResult) => void }) {
  const bridge = useApp((s) => s.bridge);
  const [tools, setTools] = useState<BinreTool[] | null | undefined>(undefined); const [err, setErr] = useState<string | null>(null); const [running, setRunning] = useState<string | null>(null);
  useEffect(() => { let on = true; setErr(null); binreStatus().then((t) => on && setTools(t)).catch((e) => on && (setTools(null), setErr((e as Error).message))); return () => { on = false; }; }, [bridge]);
  const [open, setOpen] = useState<number | null>(null);
  return (
    <div className="flex flex-col gap-4">
      <Card><CardBody className="flex flex-col gap-3">
        <div className="flex items-center gap-2"><Server className="size-4 text-muted" /><span className="text-sm font-medium">Real decompilers on your computer</span></div>
        <p className="text-[13px] text-muted">Ghidra (headless) and radare2/rizin run on the desktop engine. The file is sent only to your own machine. Results are produced by those tools, not by AI.</p>
        {!bridge && <div className="rounded-lg border border-line bg-overlay p-3 text-[13px]" data-testid="deep-unavailable">Not connected: deep analysis needs the OmniForge desktop app or companion (Settings → Desktop companion). Everything else on this page works without it.</div>}
        {err && <div className="text-[13px] text-bad">{err}</div>}
        {bridge && tools === undefined && <Spinner />}
        {tools && <div className="grid gap-2 sm:grid-cols-3">{tools.map((t) => (
          <div key={t.id} className="flex flex-col gap-1 rounded-lg border border-line p-3 text-[13px]" data-testid={`tool-${t.id}`}>
            <div className="flex items-center gap-2"><span className="font-medium">{t.name}</span>{t.status === "available" ? <Badge tone="ok">{t.version ?? "installed"}</Badge> : <Badge tone="warn">not installed</Badge>}</div>
            {t.status === "available" ? <><span className="text-xs text-muted">{t.decompiler}</span><Button size="sm" loading={running === t.id} disabled={!!running} onClick={async () => { setRunning(t.id); try { setDeep(await deepAnalyse(t.id, { name, base64: () => lab.api.base64() })); } catch (e) { toast.error((e as Error).message); } finally { setRunning(null); } }}>Run {t.name}</Button></> : <span className="text-xs text-muted">{t.install}</span>}
          </div>
        ))}</div>}
      </CardBody></Card>
      {deep && <Card><CardBody className="flex flex-col gap-2">
        <SectionTitle title={`${deep.tool}${deep.version ? ` ${deep.version}` : ""} — ${deep.functions.length} functions`} sub={deep.decompiler} />
        {deep.warnings.map((w, i) => <div key={i} className="text-xs text-warn">⚠ {w}</div>)}
        <ul className="text-[12px]">{deep.functions.map((f, i) => <li key={i} className="border-t border-line">
          <button className="flex w-full justify-between py-1 font-mono hover:text-accent" onClick={() => setOpen(open === i ? null : i)}><span>{f.name}</span><span className="text-faint">{hex(f.address)}{f.size ? ` · ${f.size} B` : ""}</span></button>
          {open === i && f.decompiled && <pre className="overflow-x-auto rounded bg-overlay p-2 font-mono text-[12px]">{f.decompiled}</pre>}
        </li>)}</ul>
      </CardBody></Card>}
    </div>
  );
}
