import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import { Binary, Bot, Download, FileUp, FolderInput, Search, Server, Sparkles } from "lucide-react";
import {
  binaryHashesAsync, binaryReportMarkdown, binaryToInvestigation, buildBinaryReport, buildFunctionPrompt, entropy, entropyWindows, extractStrings, functionListing, hex, permString, sectionEntropy,
  wasmCallGraph, type AiKind, type AiNote, type BinaryHashes, type DeepResult, type DiscoveredFunction, type WatFunction,
} from "@omniforge/core";
import { useApp } from "@/lib/store";
import { ask } from "@/lib/ai";
import { analyse, binreStatus, deepAnalyse, takePendingBinary, type Analysis, type BinreTool, type LabFile } from "@/lib/binary";
import { cn } from "@/lib/utils";
import { Badge, Button, Card, CardBody, CopyButton, EmptyState, Input, SectionTitle, Spinner, Stat } from "@/components/ui/primitives";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/overlay";
import { FlowGraph, type FlowEdge, type FlowNode } from "@/components/binary/FlowGraph";

const MAX_FILE = 256 * 1024 * 1024;

function download(name: string, data: string, type: string) {
  const url = URL.createObjectURL(new Blob([data], { type })); const a = document.createElement("a"); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const fmtBytes = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(2)} MB`);

export default function BinaryLab() {
  const [file, setFile] = useState<LabFile | null>(null);
  const [a, setA] = useState<Analysis | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [slice, setSlice] = useState(0);
  const [tab, setTab] = useState("overview");
  const [ai, setAi] = useState<AiNote[]>([]);
  const [deep, setDeep] = useState<DeepResult | undefined>();
  const inputRef = useRef<HTMLInputElement>(null);

  const seq = useRef(0); // a newer file wins over one still being read or analysed
  const load = useCallback(async (f: LabFile, sl = 0) => {
    const id = ++seq.current; setBusy(true); setError(null); setA(null); setFile(f); setAi([]); setDeep(undefined); setSlice(sl);
    try { await new Promise((r) => setTimeout(r, 30)); const next = await analyse(f, sl); if (id === seq.current) { setA(next); setTab("overview"); } } // the pause lets "Analysing…" paint first
    catch (e) { if (id === seq.current) setError((e as Error).message); }
    finally { if (id === seq.current) setBusy(false); }
  }, []);
  useEffect(() => { const p = takePendingBinary(); if (p) void load(p); }, [load]);

  const onFiles = async (files: FileList | null) => {
    const f = files?.[0]; if (!f) return;
    if (f.size > MAX_FILE) { setError(`${f.name} is ${fmtBytes(f.size)}; the in-browser lab handles up to ${fmtBytes(MAX_FILE)}.`); return; }
    const id = ++seq.current; setBusy(true); setError(null);
    try { const bytes = new Uint8Array(await f.arrayBuffer()); if (id === seq.current) await load({ name: f.name, bytes }); }
    catch (e) { if (id === seq.current) { setBusy(false); setError(`${f.name} could not be read: ${(e as Error).message}`); } }
  };

  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-4 p-4 sm:p-6">
      <SectionTitle title="Binary Lab" sub="ELF, PE, Mach-O (incl. universal) and WebAssembly — parsed and disassembled entirely in your browser. Files never leave this device." />
      <div
        className={cn("flex flex-wrap items-center gap-3 rounded-xl border border-dashed border-line-strong bg-surface p-4", busy && "opacity-70")}
        onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); void onFiles(e.dataTransfer.files); }}
      >
        <FileUp className="size-5 text-muted" />
        <div className="min-w-0 flex-1 text-sm">{file ? <><span className="font-medium">{file.name}</span> <span className="text-muted">· {fmtBytes(file.bytes.length)}{file.source ? ` · from ${file.source}` : ""}</span></> : <span className="text-muted">Drop an executable, library or .wasm here</span>}</div>
        <input ref={inputRef} type="file" className="hidden" data-testid="binary-file" onChange={(e) => { void onFiles(e.target.files); e.target.value = ""; }} />
        <Button variant="primary" icon={<FolderInput className="size-4" />} onClick={() => inputRef.current?.click()} loading={busy}>Open file</Button>
      </div>
      {error && <div role="alert" className="rounded-xl border border-bad/30 bg-bad/10 p-3 text-sm text-bad">{error}</div>}
      {busy && <div className="flex items-center gap-2 text-sm text-muted"><Spinner /> Analysing…</div>}
      {!file && !busy && <EmptyState icon={<Binary className="size-6" />} title="No binary loaded" body="Open a file to see headers, sections, imports, strings, entropy, a hex view, disassembly with control-flow graphs, and WebAssembly text. You can also open WebAssembly modules and downloads found by a website analysis (Investigation → Binaries)." />}
      {file && a && (
        <Lab file={file} a={a} tab={tab} setTab={setTab} ai={ai} setAi={setAi} deep={deep} setDeep={setDeep} slice={slice} onSlice={(i) => void load(file, i)} />
      )}
    </div>
  );
}

function Lab({ file, a, tab, setTab, ai, setAi, deep, setDeep, slice, onSlice }: { file: LabFile; a: Analysis; tab: string; setTab: (t: string) => void; ai: AiNote[]; setAi: React.Dispatch<React.SetStateAction<AiNote[]>>; deep?: DeepResult; setDeep: (d: DeepResult) => void; slice: number; onSlice: (i: number) => void }) {
  const { info } = a;
  const nav = useNavigate();
  const saveInvestigation = useApp((s) => s.saveInvestigation);
  const project = useApp((s) => s.project);
  const slices = a.slices ?? [];
  const report = () => buildBinaryReport({ name: file.name, bytes: file.bytes, info, program: a.program, wat: a.wat, deep, ai });
  const tabs = [
    { id: "overview", label: "Overview" }, { id: "sections", label: "Sections", count: info.sections.length }, { id: "symbols", label: "Imports & symbols", count: info.imports.length + info.exports.length + info.symbols.length },
    { id: "strings", label: "Strings" }, { id: "hex", label: "Hex" },
    ...(a.program ? [{ id: "functions", label: "Functions", count: a.program.functions.length }] : []),
    ...(a.wat ? [{ id: "wasm", label: "WebAssembly", count: a.wat.length }] : []),
    { id: "deep", label: "Deep analysis" }, { id: "report", label: "Report" },
  ];
  return (
    <div className="flex flex-col gap-3">
      {slices.length > 1 && <div className="flex flex-wrap items-center gap-2 text-sm"><span className="text-muted">Universal binary — slice:</span>{slices.map((s, i) => <Button key={i} size="sm" aria-pressed={i === slice} variant={i === slice ? "primary" : "secondary"} onClick={() => onSlice(i)}>{s}</Button>)}</div>}
      {a.disasmError && <div className="rounded-xl border border-warn/30 bg-warn/10 p-3 text-[13px] text-warn">{a.disasmError}</div>}
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>{tabs.map((t) => <TabsTrigger key={t.id} value={t.id}>{t.label}{t.count !== undefined && <Badge className="ml-1.5">{t.count}</Badge>}</TabsTrigger>)}</TabsList>
        <div className="pt-4">
          <TabsContent value="overview"><Overview file={file} a={a} /></TabsContent>
          <TabsContent value="sections"><Sections file={file} a={a} /></TabsContent>
          <TabsContent value="symbols"><Symbols a={a} /></TabsContent>
          <TabsContent value="strings"><Strings file={file} a={a} /></TabsContent>
          <TabsContent value="hex"><Hex bytes={file.bytes} /></TabsContent>
          {a.program && <TabsContent value="functions"><Functions file={file} a={a} ai={ai} setAi={setAi} /></TabsContent>}
          {a.wat && <TabsContent value="wasm"><Wasm file={file} a={a} ai={ai} setAi={setAi} /></TabsContent>}
          <TabsContent value="deep"><Deep file={file} deep={deep} setDeep={setDeep} /></TabsContent>
          <TabsContent value="report">
            <Card><CardBody className="flex flex-col gap-3">
              <p className="text-sm text-muted">The report contains the parsed facts, function list, WebAssembly call graph, any desktop decompiler output and every AI note (labelled as inferred), with provenance for each.</p>
              <div className="flex flex-wrap gap-2">
                <Button icon={<Download className="size-4" />} onClick={() => download(`${file.name}.binary-report.json`, JSON.stringify(report(), null, 2), "application/json")}>Export JSON</Button>
                <Button icon={<Download className="size-4" />} onClick={() => download(`${file.name}.binary-report.md`, binaryReportMarkdown(report()), "text/markdown")}>Export Markdown</Button>
                <Button variant="primary" disabled={!project} title={project ? undefined : "Open or create a project first"} onClick={() => { const inv = binaryToInvestigation(report()); saveInvestigation(inv); toast.success("Saved to investigations", { action: { label: "Open", onClick: () => nav(`/investigations/${inv.id}`) } }); }}>Save to investigation</Button>
              </div>
            </CardBody></Card>
          </TabsContent>
        </div>
      </Tabs>
    </div>
  );
}

/* ---------------- overview ---------------- */

function Overview({ file, a }: { file: LabFile; a: Analysis }) {
  const { info } = a;
  const [h, setH] = useState<BinaryHashes | null>(null);
  useEffect(() => { const c = new AbortController(); setH(null); void binaryHashesAsync(file.bytes, info, { signal: c.signal }).then((r) => { if (r && !c.signal.aborted) setH(r); }); return () => c.abort(); }, [file, info]);
  const ent = useMemo(() => entropy(file.bytes), [file]);
  const win = useMemo(() => entropyWindows(file.bytes, Math.max(256, Math.ceil(file.bytes.length / 160))), [file]);
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card><CardBody className="flex flex-col gap-3">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Stat label="Format" value={<span data-testid="bin-kind" className="text-sm">{info.kind}</span>} />
          <Stat label="Architecture" value={<span data-testid="bin-arch">{info.arch}</span>} sub={`${info.bits}-bit ${info.endian}`} />
          <Stat label="Entry" value={<span data-testid="bin-entry" className="font-mono text-sm">{info.entry !== undefined ? hex(info.entry) : "—"}</span>} />
          <Stat label="Entropy" value={ent.toFixed(2)} sub="bits / byte" />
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
            {([["SHA-256", h?.sha256 ?? ""], ["SHA-1", h?.sha1 ?? ""], ["MD5", h?.md5 ?? ""], ...(h?.imphash ? [["Imphash", h.imphash]] : [])] as [string, string][]).map(([k, v]) => <tr key={k} className="border-t border-line"><td className="py-1 pr-3 text-muted">{k}</td><td className="break-all py-1 font-mono" data-testid={`hash-${k.toLowerCase()}`}>{v || <span className="text-faint">calculating…</span>}</td><td className="w-8 text-right">{v && <CopyButton text={v} label="" />}</td></tr>)}
          </tbody></table>
        </CardBody></Card>
        <Card><CardBody>
          <SectionTitle title="Entropy across the file" sub="High (≥ 7.2) regions are usually compressed or encrypted." />
          <svg viewBox={`0 0 ${win.length} 40`} preserveAspectRatio="none" className="h-16 w-full" role="img" aria-label="Entropy per window">
            {win.map((w, i) => <rect key={i} x={i} y={40 - (w.entropy / 8) * 40} width={1} height={(w.entropy / 8) * 40} fill={w.entropy >= 7.2 ? "var(--bad)" : w.entropy >= 6 ? "var(--warn)" : "var(--accent)"} />)}
          </svg>
          <div className="flex justify-between text-[11px] text-faint"><span>0x0</span><span>{hex(file.bytes.length)}</span></div>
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

function Sections({ file, a }: { file: LabFile; a: Analysis }) {
  // sectionEntropy keeps the order of the sections that have file bytes; match by position, since names can repeat
  const se = useMemo(() => { const e = sectionEntropy(file.bytes, a.info); let k = 0; return a.info.sections.map((s) => (s.fileSize > 0 ? e[k++] : undefined)); }, [file, a]);
  return (
    <Card><CardBody className="overflow-x-auto">
      <table className="w-full text-[12px]" data-testid="sections">
        <thead className="text-left text-muted"><tr><th className="py-1 pr-3">Name</th><th className="pr-3">Address</th><th className="pr-3">Size</th><th className="pr-3">File offset</th><th className="pr-3">Perms</th><th className="pr-3">Type</th><th>Entropy</th></tr></thead>
        <tbody>{a.info.sections.map((s, i) => { const e = se[i]; return (
          <tr key={i} className="border-t border-line font-mono" data-testid="section-row">
            <td className="py-1 pr-3">{s.name}</td><td className="pr-3">{hex(s.addr)}</td><td className="pr-3">{s.size}</td><td className="pr-3">{hex(s.offset)}</td>
            <td className={cn("pr-3", s.perms.x && "text-accent", s.perms.w && s.perms.x && "text-bad")}>{permString(s.perms)}</td><td className="pr-3 text-muted">{s.type ?? ""}</td>
            <td>{e ? <span className={cn(e.entropy >= 7.2 && "text-bad")} title={e.hint}>{e.entropy.toFixed(2)}{e.hint ? " ⚠" : ""}</span> : "—"}</td>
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

function Symbols({ a }: { a: Analysis }) {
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

function Strings({ file, a }: { file: LabFile; a: Analysis }) {
  const [min, setMin] = useState(5); const [q, setQ] = useState(""); const [utf16, setUtf16] = useState(true);
  const all = useMemo(() => extractStrings(file.bytes, { min, limit: 50_000, info: a.info, encodings: utf16 ? ["ascii", "utf16le"] : ["ascii"] }), [file, a, min, utf16]);
  const shown = useMemo(() => { const s = q.toLowerCase(); return (s ? all.filter((x) => x.text.toLowerCase().includes(s)) : all).slice(0, 1000); }, [all, q]);
  return (
    <Card><CardBody className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative max-w-sm flex-1"><Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-faint" /><Input className="pl-8" placeholder="Search strings…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search strings" data-testid="strings-search" /></div>
        <label className="flex items-center gap-2 text-sm text-muted">Min length <Input type="number" min={3} max={64} value={min} onChange={(e) => setMin(Math.max(3, Math.min(64, Number(e.target.value) || 5)))} className="w-20" aria-label="Minimum string length" /></label>
        <label className="flex items-center gap-2 text-sm text-muted"><input type="checkbox" checked={utf16} onChange={(e) => setUtf16(e.target.checked)} /> UTF-16LE</label>
        <span className="text-xs text-muted" data-testid="strings-count">{shown.length} of {all.length}{all.length >= 50_000 ? "+" : ""}</span>
      </div>
      <div className="max-h-[560px] overflow-auto">
        <table className="w-full text-[12px]" data-testid="strings"><tbody>
          {shown.map((s, i) => <tr key={i} className="border-t border-line align-top"><td className="whitespace-nowrap py-0.5 pr-3 font-mono text-faint">{hex(s.offset)}</td><td className="whitespace-nowrap pr-3 text-faint">{s.section ?? ""}</td><td className="pr-3 text-faint">{s.encoding === "utf16le" ? "U16" : ""}</td><td className="break-all font-mono">{s.text}</td></tr>)}
        </tbody></table>
      </div>
    </CardBody></Card>
  );
}

/* ---------------- hex ---------------- */

function Hex({ bytes }: { bytes: Uint8Array }) {
  const ROWS = 32; const [start, setStart] = useState(0); const [go, setGo] = useState("");
  const rows = useMemo(() => {
    const out: { off: number; hex: string; ascii: string }[] = [];
    for (let r = 0; r < ROWS; r++) {
      const off = start + r * 16; if (off >= bytes.length) break; const sl = bytes.subarray(off, off + 16);
      out.push({ off, hex: [...sl].map((b) => b.toString(16).padStart(2, "0")).join(" "), ascii: [...sl].map((b) => (b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : ".")).join("") });
    }
    return out;
  }, [bytes, start]);
  const page = ROWS * 16; const clamp = (n: number) => Math.max(0, Math.min(Math.floor((bytes.length - 1) / 16) * 16, n));
  return (
    <Card><CardBody className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={() => setStart(clamp(start - page))} disabled={start === 0}>Previous</Button>
        <Button size="sm" onClick={() => setStart(clamp(start + page))} disabled={start + page >= bytes.length}>Next</Button>
        <form className="flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); const n = parseInt(go.replace(/^0x/i, ""), 16); if (Number.isFinite(n)) setStart(clamp(Math.floor(n / 16) * 16)); }}>
          <Input value={go} onChange={(e) => setGo(e.target.value)} placeholder="Go to offset (hex)" className="w-44" aria-label="Go to offset" /><Button size="sm" type="submit">Go</Button>
        </form>
      </div>
      <pre className="overflow-x-auto font-mono text-[12px] leading-5" data-testid="hex">{rows.map((r) => `${r.off.toString(16).padStart(8, "0")}  ${r.hex.padEnd(47)}  ${r.ascii}`).join("\n")}</pre>
    </CardBody></Card>
  );
}

/* ---------------- functions: listing + CFG + AI ---------------- */

function Functions({ file, a, ai, setAi }: { file: LabFile; a: Analysis; ai: AiNote[]; setAi: React.Dispatch<React.SetStateAction<AiNote[]>> }) {
  const prog = a.program!;
  const [q, setQ] = useState("");
  const initial = prog.functions.find((f) => /^(_?main)$/.test(f.name)) ?? prog.byAddr.get(a.info.entry ?? -1) ?? prog.functions[0];
  const [sel, setSel] = useState<number | undefined>(initial?.addr);
  const [view, setView] = useState<"listing" | "cfg">("listing");
  const fn = sel !== undefined ? prog.byAddr.get(sel) : undefined;
  const list = useMemo(() => prog.functions.filter((f) => !q || f.name.toLowerCase().includes(q.toLowerCase()) || hex(f.addr).includes(q.toLowerCase())), [prog, q]);
  return (
    <div className="grid gap-4 lg:grid-cols-[260px_minmax(0,1fr)]">
      <Card><CardBody className="flex flex-col gap-2 p-3">
        <Input placeholder="Find function…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Find function" />
        <ul className="max-h-[640px] overflow-auto text-[12px]" data-testid="functions">{list.slice(0, 3000).map((f) => (
          <li key={f.addr}><button className={cn("flex w-full items-center justify-between gap-2 rounded px-2 py-1 text-left font-mono hover:bg-overlay", f.addr === sel && "bg-accent/15 text-accent")} onClick={() => setSel(f.addr)} title={`${f.source}${f.thunk ? ` → ${f.thunk}` : ""}`}>
            <span className="truncate">{f.name}</span><span className="shrink-0 text-faint">{hex(f.addr)}</span>
          </button></li>
        ))}</ul>
        <div className="text-[11px] text-faint">{prog.functions.length} functions · disassembled in {a.ms} ms</div>
      </CardBody></Card>
      {fn ? <FunctionView key={fn.addr} file={file} a={a} fn={fn} view={view} setView={setView} onGo={setSel} ai={ai} setAi={setAi} /> : <EmptyState title="Pick a function" />}
    </div>
  );
}

function FunctionView({ file, a, fn, view, setView, onGo, ai, setAi }: { file: LabFile; a: Analysis; fn: DiscoveredFunction; view: "listing" | "cfg"; setView: (v: "listing" | "cfg") => void; onGo: (addr: number) => void; ai: AiNote[]; setAi: React.Dispatch<React.SetStateAction<AiNote[]>> }) {
  const prog = a.program!;
  const lines = useMemo(() => functionListing(fn, prog), [fn, prog]);
  const cfg = useMemo(() => {
    const nodes: FlowNode[] = fn.blocks.map((b) => ({ id: String(b.start), title: b.start === fn.addr ? `${fn.name} · ${hex(b.start)}` : `loc_${b.start.toString(16)}`, lines: b.insns.slice(0, 40).map((i) => `${i.mnemonic.padEnd(6)} ${i.opStr}`).concat(b.insns.length > 40 ? [`… ${b.insns.length - 40} more`] : []), tone: b.start === fn.addr ? "entry" : b.exit ? "exit" : "normal" }));
    const edges: FlowEdge[] = fn.blocks.flatMap((b) => b.succ.map((s) => ({ from: String(b.start), to: String(s.to), kind: s.kind })));
    return { nodes, edges };
  }, [fn]);
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <Card><CardBody className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="font-mono text-sm font-semibold" data-testid="fn-name">{fn.name}</h3><Badge>{hex(fn.addr)}</Badge><Badge>{fn.size} bytes</Badge><Badge>{fn.blocks.length} blocks</Badge><Badge tone="neutral">{fn.source}</Badge>
          {fn.thunk && <Badge tone="info">thunk → {fn.thunk}</Badge>}{fn.truncated && <Badge tone="warn">truncated</Badge>}
          <span className="ml-auto flex gap-1"><Button size="sm" variant={view === "listing" ? "primary" : "secondary"} onClick={() => setView("listing")}>Listing</Button><Button size="sm" variant={view === "cfg" ? "primary" : "secondary"} onClick={() => setView("cfg")}>Graph</Button></span>
        </div>
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-muted">
          <span>Called by: {fn.callers.length ? fn.callers.map((c) => <button key={c} className="mr-1.5 font-mono text-accent hover:underline" onClick={() => onGo(c)}>{prog.byAddr.get(c)?.name ?? hex(c)}</button>) : "—"}</span>
          <span>Calls: {fn.calls.length ? [...new Map(fn.calls.map((c) => [c.name, c])).values()].map((c, i) => c.to !== undefined && prog.byAddr.has(c.to) ? <button key={i} className="mr-1.5 font-mono text-accent hover:underline" onClick={() => onGo(c.to!)}>{c.name}</button> : <span key={i} className="mr-1.5 font-mono">{c.name}</span>) : "—"}</span>
        </div>
      </CardBody></Card>
      {view === "listing"
        ? <Card><CardBody className="max-h-[600px] overflow-auto p-0"><pre className="w-max min-w-full p-3 font-mono text-[12px] leading-5" data-testid="listing">{lines.map((l, i) => (
            <div key={i}>{l.label && <div className="mt-1 text-accent">{l.label}:</div>}<span className="text-faint">{l.address.toString(16).padStart(8, "0")}  </span><span className="text-faint">{l.bytes.padEnd(24).slice(0, 24)} </span><span className="font-semibold">{l.mnemonic.padEnd(7)}</span> {l.opStr}{l.comment && <span className="text-ok">    ; {l.comment}</span>}</div>
          ))}</pre></CardBody></Card>
        : <FlowGraph nodes={cfg.nodes} edges={cfg.edges} testId="cfg" />}
      <AiPanel subject={fn.name} address={hex(fn.addr)} build={(k) => buildFunctionPrompt(k, { info: a.info, fn, program: prog, fileName: file.name })} ai={ai} setAi={setAi} />
    </div>
  );
}

/* ---------------- WebAssembly ---------------- */

function Wasm({ file, a, ai, setAi }: { file: LabFile; a: Analysis; ai: AiNote[]; setAi: React.Dispatch<React.SetStateAction<AiNote[]>> }) {
  const fns = a.wat!;
  const exported = useMemo(() => a.info.exports.map((e) => `$${e.name}`).concat(a.info.exports.map((e) => e.name)), [a]);
  const [sel, setSel] = useState<string | undefined>((fns.find((f) => !f.imported) ?? fns[0])?.name);
  const [view, setView] = useState<"wat" | "graph">("wat");
  const fn: WatFunction | undefined = fns.find((f) => f.name === sel);
  const graph = useMemo(() => { const g = wasmCallGraph(fns, exported); return { nodes: g.nodes.map((n): FlowNode => ({ id: n.id, title: n.id, tone: n.imported ? "import" : n.exported ? "export" : "normal", selected: n.id === sel })), edges: g.edges.map((e): FlowEdge => ({ from: e.from, to: e.to, kind: "call" })) }; }, [fns, exported, sel]);
  return (
    <div className="grid gap-4 lg:grid-cols-[260px_minmax(0,1fr)]">
      <Card><CardBody className="flex flex-col gap-2 p-3">
        <ul className="max-h-[640px] overflow-auto text-[12px]" data-testid="wasm-functions">{fns.map((f) => (
          <li key={f.name}><button className={cn("flex w-full items-center justify-between gap-2 rounded px-2 py-1 text-left font-mono hover:bg-overlay", f.name === sel && "bg-accent/15 text-accent")} onClick={() => setSel(f.name)}>
            <span className="truncate">{f.name}</span><span className="shrink-0 text-faint">{f.imported ? "import" : `#${f.index}`}</span>
          </button></li>
        ))}</ul>
        <div className="text-[11px] text-faint">{a.info.imports.length} imports · {a.info.exports.length} exports</div>
      </CardBody></Card>
      <div className="flex min-w-0 flex-col gap-3">
        <div className="flex gap-1"><Button size="sm" variant={view === "wat" ? "primary" : "secondary"} onClick={() => setView("wat")}>WAT</Button><Button size="sm" variant={view === "graph" ? "primary" : "secondary"} onClick={() => setView("graph")}>Call graph</Button></div>
        {view === "wat"
          ? <Card><CardBody className="max-h-[600px] overflow-auto"><pre className="font-mono text-[12px] leading-5" data-testid="wat">{fn?.text ?? ""}</pre>{fn && <div className="mt-2 text-[12px] text-muted">Calls: {fn.calls.join(", ") || "—"}{fn.callIndirect ? ` · ${fn.callIndirect} indirect` : ""}</div>}</CardBody></Card>
          : <FlowGraph nodes={graph.nodes} edges={graph.edges} onSelect={(id) => { setSel(id); setView("wat"); }} testId="callgraph" />}
        {fn && !fn.imported && <AiPanel subject={fn.name} address={`#${fn.index}`} build={(k) => buildFunctionPrompt(k, { info: a.info, wat: fn, fileName: file.name })} ai={ai} setAi={setAi} />}
      </div>
    </div>
  );
}

/* ---------------- AI assist (always labelled as inferred) ---------------- */

const AI_LABEL: Record<AiKind, string> = { explain: "Explain", decompile: "Decompile to pseudo-C", names: "Suggest names" };
function AiPanel({ subject, address, build, ai, setAi }: { subject: string; address: string; build: (k: AiKind) => { system: string; prompt: string }; ai: AiNote[]; setAi: React.Dispatch<React.SetStateAction<AiNote[]>> }) {
  const [running, setRunning] = useState<AiKind | null>(null); const [live, setLive] = useState(""); const ctrl = useRef<AbortController | null>(null);
  useEffect(() => () => ctrl.current?.abort(), []);
  const notes = ai.filter((n) => n.function === subject && n.address === address);
  const run = async (k: AiKind) => {
    ctrl.current?.abort(); const c = new AbortController(); ctrl.current = c; setRunning(k); setLive("");
    try {
      const { system, prompt } = build(k);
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

function Deep({ file, deep, setDeep }: { file: LabFile; deep?: DeepResult; setDeep: (d: DeepResult) => void }) {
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
            {t.status === "available" ? <><span className="text-xs text-muted">{t.decompiler}</span><Button size="sm" loading={running === t.id} disabled={!!running} onClick={async () => { setRunning(t.id); try { setDeep(await deepAnalyse(t.id, file)); } catch (e) { toast.error((e as Error).message); } finally { setRunning(null); } }}>Run {t.name}</Button></> : <span className="text-xs text-muted">{t.install}</span>}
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
