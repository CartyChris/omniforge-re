import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Download, FileUp, HardDrive, Play, Plus, Search, Smartphone, Square, Trash2, TriangleAlert, X } from "lucide-react";
import {
  GGUF_CATALOGUE, createProvider, ggufFit, hfRepoUrl, hfSearchUrl, isHFRepoId, llamaCppCommand, ollamaCommand, parseHFRepoFiles, parseHFSearch, pickGGUFFile,
  type GGUFCatalogEntry, type GGUFFile, type GGUFFit, type GGUFInstalled, type GGUFSupport, type GGUFTag, type HFModelHit, type HFRepoFiles,
} from "@omniforge/core";
import { useApp } from "@/lib/store";
import { newProviderConfig, refreshModels } from "@/lib/ai";
import { ggufClient, recordOutcome, useGGUF } from "@/lib/gguf";
import { fmtBytes } from "@/lib/utils";
import { Badge, Button, Card, CardHeader, CardTitle, CopyButton, Input, Progress } from "@/components/ui/primitives";

const FIT_TONE = { runs: "ok", "may-run": "warn", webgpu: "info", native: "bad" } as const;
const FIT_LABEL = { runs: "runs here", "may-run": "may run", webgpu: "needs WebGPU", native: "run natively" } as const;
type Filter = "all" | "device" | GGUFTag;
const FILTERS: [Filter, string][] = [["device", "Fits this device"], ["all", "All"], ["uncensored", "Uncensored"], ["coder", "App & game code"], ["gamedev", "Game dev / 3D"], ["official", "Official"]];

/** Is the error the user cancelling (abort) rather than a failure? */
const isAbort = (e: unknown) => (e as Error)?.name === "AbortError" || /abort|cancel/i.test((e as Error)?.message ?? "");

/** The running upload or download. It outlives this page, so Cancel still works after leaving and coming back. */
let job: AbortController | null = null;

/** Any GGUF model, in the browser, on any device: upload from the device, the curated list, or anything on Hugging Face. */
export function GGUFModels() {
  const { providers, setProviders } = useApp();
  const [sup, setSup] = useState<GGUFSupport | null>(null);
  const [installed, setInstalled] = useState<GGUFInstalled[]>([]);
  const [store, setStore] = useState<{ usage?: number; quota?: number; persisted?: boolean }>({});
  const [filter, setFilter] = useState<Filter>("device");
  const [confirm, setConfirm] = useState<{ repo: string; file: GGUFFile; fit: GGUFFit } | null>(null);
  const [tryKey, setTry] = useState<string | null>(null);
  const { busy, progress, error, outcomes } = useGGUF();
  const fileInput = useRef<HTMLInputElement>(null);
  const hasProvider = providers.some((p) => p.kind === "gguf");

  const refresh = async () => { try { setInstalled(await ggufClient.installed()); setStore(await ggufClient.storage()); } catch (e) { useGGUF.setState({ error: (e as Error).message }); } };
  useEffect(() => { void ggufClient.support().then(setSup); }, []);
  useEffect(() => { if (sup?.ok && !busy) void refresh(); }, [sup?.ok, busy]);
  const env = useMemo(() => ({ webgpu: !!sup?.webgpu, phone: !!sup?.phone }), [sup]);

  const afterChange = async () => { await refresh(); if (hasProvider) await refreshModels(); };
  const ensureProvider = async () => { if (!useApp.getState().providers.some((p) => p.kind === "gguf")) { setProviders([...useApp.getState().providers, newProviderConfig("gguf")]); } await refreshModels(); };

  const runJob = async (label: string, work: (signal: AbortSignal) => Promise<GGUFInstalled>) => {
    const c = job = new AbortController();
    useGGUF.setState({ busy: label, progress: { loaded: 0, total: 0, text: "Starting…" }, error: null });
    try {
      const m = await work(c.signal);
      await ensureProvider(); await afterChange();
      toast.success(`${m.name} is on this device. Try it below or pick it in Chat.`);
    } catch (e) {
      if (isAbort(e)) toast.info("Cancelled"); else { useGGUF.setState({ error: (e as Error).message }); toast.error((e as Error).message); }
      await refresh();
    } finally { job = null; useGGUF.setState({ busy: null }); }
  };

  const onFile = (f: File | undefined) => { if (f) void runJob(`Uploading ${f.name}`, (signal) => ggufClient.upload(f, (p) => useGGUF.setState({ progress: p }), signal)); };
  const download = (repo: string, file: GGUFFile) => { setConfirm(null); void runJob(`Downloading ${file.file.split("/").pop()}`, (signal) => ggufClient.downloadHF(repo, file.parts ?? [file.file], (p) => useGGUF.setState({ progress: p }), signal, file.bytes)); };
  const askDownload = (repo: string, file: GGUFFile) => setConfirm({ repo, file, fit: ggufFit(file.bytes, env) });
  const remove = async (m: GGUFInstalled) => { try { await ggufClient.remove(m.key); toast.success(`${m.name} removed`); await afterChange(); } catch (e) { toast.error((e as Error).message); } };

  const shown = useMemo(() => GGUF_CATALOGUE.filter((e) => filter === "all" ? true : filter === "device" ? ggufFit(pickGGUFFile(e, env).bytes, env).tier !== "native" : e.tags.includes(filter)), [filter, env]);
  const have = (repo: string, file: string) => installed.some((m) => m.repo === repo && m.file === file);

  return (
    <Card data-testid="gguf-card">
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><HardDrive className="size-4" />Any GGUF model, in this browser</CardTitle>
        <div className="flex flex-wrap items-center justify-end gap-2">
          {sup && <Badge tone="neutral" title={sup.phone ? "Phone/tablet limits apply" : undefined}>{sup.phone ? "phone / tablet" : "computer"}</Badge>}
          {sup && <Badge tone={sup.webgpu ? "ok" : "neutral"} title={sup.compat ? "Safari / no JSPI: using llama.cpp's compat build" : undefined}>{sup.webgpu ? "WebGPU" : "CPU only"}{sup.compat ? " · compat" : ""}</Badge>}
          {!hasProvider && sup?.ok && <Button size="xs" variant="soft" icon={<Plus className="size-3.5" />} onClick={async () => { await ensureProvider(); toast.success("In-browser GGUF provider added"); }}>Add as provider</Button>}
        </div>
      </CardHeader>
      <div className="space-y-4 p-4">
        <p className="text-[13px] text-muted">llama.cpp compiled to WebAssembly (wllama) runs GGUF models on this device — Mac, PC, iPhone, iPad or Android — on the GPU through WebGPU when it can, otherwise on the CPU. Models stay in this browser's private storage{store.quota ? ` (${fmtBytes(store.usage ?? 0)} used of ${fmtBytes(store.quota)} allowed${store.persisted ? ", kept persistently" : ""})` : ""}; nothing you type leaves the device.</p>
        {sup && !sup.ok && <div role="alert" className="flex gap-2 rounded-lg border border-bad/30 bg-bad/10 p-3 text-[13px] text-bad"><TriangleAlert className="mt-0.5 size-4 shrink-0" /><p>GGUF models can't run here: {sup.reason}.</p></div>}
        {sup?.phone && <div className="flex gap-2 rounded-lg border border-info/30 bg-info/10 p-3 text-[13px] text-info" data-testid="gguf-phone-tip"><Smartphone className="mt-0.5 size-4 shrink-0" /><div className="space-y-1"><p>On a phone, pick models of about 2 GB or less (LFM3 1.7B, MiniCPM5 2B and their uncensored/coder versions). 2–3 GB models (Nanbeige4.3 3B) may run on 12 GB phones such as the iPhone Air, but iOS can close the tab if memory runs out; 8–9B models are too big for a phone browser.</p><p>iPhone: in Safari tap Share → Add to Home Screen to use OmniForge as an app. The home-screen app has its own storage, so upload or download models from inside it.</p></div></div>}

        {/* upload */}
        <div className="flex flex-wrap items-center gap-2">
          {/* no `accept`: iOS greys out files whose extension it has no type for (.gguf); the header is checked instead */}
          <input ref={fileInput} type="file" className="hidden" data-testid="gguf-file-input" onChange={(e) => { onFile(e.target.files?.[0]); e.target.value = ""; }} />
          <Button variant="primary" icon={<FileUp className="size-4" />} disabled={!sup?.ok || !!busy} onClick={() => fileInput.current?.click()}>Upload a .gguf from this device</Button>
          <span className="text-xs text-faint">From Files / iCloud Drive on iPhone & iPad, Finder on Mac. The file is checked, then copied into this browser.</span>
        </div>

        {busy && <div className="space-y-1.5 rounded-lg border border-line bg-bg p-3" data-testid="gguf-progress">
          <div className="flex items-center justify-between gap-2 text-xs"><span className="truncate font-medium">{busy}</span><span className="shrink-0 tabular-nums text-muted">{progress?.total ? `${fmtBytes(progress.loaded)} of ${fmtBytes(progress.total)}` : ""}</span><Button size="xs" variant="ghost" icon={<X className="size-3.5" />} onClick={() => job?.abort()}>Cancel</Button></div>
          <Progress value={progress?.total ? progress.loaded / progress.total : 0} /><p className="text-[11px] text-faint">{progress?.text} Keep this page open{sup?.phone ? " and the screen on" : ""}.</p>
        </div>}
        {error && !busy && <p role="alert" className="text-[13px] text-bad" data-testid="gguf-error">{error}</p>}

        {/* installed */}
        <div className="space-y-2">
          <h4 className="text-xs font-semibold uppercase tracking-wider text-faint">On this device · {installed.length}</h4>
          {installed.length === 0 ? <p className="text-[13px] text-muted">No GGUF model yet. Upload one, or download from the list below.</p>
            : <ul className="divide-y divide-line rounded-lg border border-line" data-testid="gguf-installed">{installed.map((m) => { const o = outcomes[m.key]; const fit = ggufFit(m.bytes, env); return (
              <li key={m.key} data-key={m.key} className="flex flex-wrap items-center gap-2 px-3 py-2 text-[13px]">
                <div className="min-w-0 flex-1"><div className="truncate font-medium">{m.name}</div><div className="flex flex-wrap gap-x-2 text-[11px] text-faint"><span>{fmtBytes(m.bytes)}</span><span>{m.source === "upload" ? "uploaded" : m.repo}</span></div></div>
                {o ? <Badge tone={o.ok ? "ok" : "bad"} title={o.detail}>{o.ok ? `ran here${o.tokensPerSec ? ` · ${o.tokensPerSec.toFixed(1)} tok/s` : ""}` : "failed here"}</Badge> : <Badge tone={FIT_TONE[fit.tier]} title={fit.reason}>{FIT_LABEL[fit.tier]}</Badge>}
                <Button size="xs" variant="ghost" icon={<Play className="size-3.5" />} disabled={!!busy} onClick={() => setTry(m.key)}>Try</Button>
                <Button size="icon-sm" variant="ghost" aria-label={`Delete ${m.name}`} disabled={!!busy} onClick={() => remove(m)}><Trash2 className="size-3.5" /></Button>
              </li>); })}</ul>}
        </div>
        {tryKey && <TryGGUF key={tryKey} modelKey={tryKey} name={installed.find((m) => m.key === tryKey)?.name ?? tryKey} onClose={() => setTry(null)} />}

        {confirm && <div className="space-y-2 rounded-lg border border-accent/40 bg-accent/5 p-3 text-[13px]" data-testid="gguf-confirm">
          <p><b>{confirm.file.file.split("/").pop()}</b> from {confirm.repo} · {fmtBytes(confirm.file.bytes)}{confirm.file.parts ? ` in ${confirm.file.parts.length} parts` : ""}.</p>
          <p className={confirm.fit.tier === "runs" ? "text-muted" : "text-warn"}>{confirm.fit.reason}</p>
          <div className="flex gap-2"><Button size="xs" variant="primary" onClick={() => download(confirm.repo, confirm.file)}>{confirm.fit.tier === "native" ? "Download anyway" : "Download"}</Button><Button size="xs" variant="ghost" onClick={() => setConfirm(null)}>Cancel</Button></div>
        </div>}

        {/* curated */}
        <div className="space-y-2">
          <h4 className="text-xs font-semibold uppercase tracking-wider text-faint">Recommended GGUF models</h4>
          <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Filter recommended models">{FILTERS.map(([k, l]) => <button key={k} role="tab" aria-selected={filter === k} onClick={() => setFilter(k)} className={`rounded-full border px-2.5 py-1 text-xs ${filter === k ? "border-accent bg-accent/15 text-accent" : "border-line text-muted hover:text-fg"}`}>{l}</button>)}</div>
          <ul className="divide-y divide-line rounded-lg border border-line" data-testid="gguf-catalogue">{shown.map((e) => <CatalogueRow key={e.id} e={e} env={env} have={have} busy={!!busy} onDownload={askDownload} />)}</ul>
          {shown.length === 0 && <p className="text-[13px] text-muted">None of the recommended models fits this device; see “All”.</p>}
        </div>

        <HFSearch env={env} busy={!!busy} have={have} onDownload={askDownload} />
      </div>
    </Card>
  );
}

function CatalogueRow({ e, env, have, busy, onDownload }: { e: GGUFCatalogEntry; env: { webgpu: boolean; phone: boolean }; have: (r: string, f: string) => boolean; busy: boolean; onDownload: (repo: string, f: GGUFFile) => void }) {
  const file = pickGGUFFile(e, env); const fit = ggufFit(file.bytes, env); const got = have(e.repo, file.file);
  return (
    <li className="flex flex-wrap items-center gap-2 px-3 py-2 text-[13px]" data-model={e.id}>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5"><span className="font-medium">{e.name}</span>{e.tags.map((t) => <span key={t} className="rounded bg-elevated px-1 text-[10px] uppercase tracking-wide text-faint">{t}</span>)}</div>
        <div className="text-[11px] text-faint">{e.about} {e.by ? `· by ${e.by}` : ""} · {e.licence}</div>
        <div className="text-[11px] text-faint"><a className="hover:underline" href={`https://huggingface.co/${e.repo}`} target="_blank" rel="noopener noreferrer">{e.repo}</a> · {file.quant} · {fmtBytes(file.bytes)}</div>
        {fit.tier === "native" && <div className="mt-1 flex items-center gap-1"><code className="min-w-0 truncate rounded bg-bg px-1.5 py-0.5 text-[11px] text-muted">{ollamaCommand(e.repo, file.quant)}</code><CopyButton text={ollamaCommand(e.repo, file.quant)} label="" /><CopyButton text={llamaCppCommand(e.repo, file.quant)} label="llama.cpp" /></div>}
      </div>
      <Badge tone={FIT_TONE[fit.tier]} title={fit.reason}>{FIT_LABEL[fit.tier]}</Badge>
      {got ? <Badge tone="ok">on this device</Badge> : <Button size="xs" variant={fit.tier === "native" ? "ghost" : "secondary"} icon={<Download className="size-3.5" />} disabled={busy} aria-label={`Download ${e.name}`} onClick={() => onDownload(e.repo, file)}>Download</Button>}
    </li>
  );
}

/** Search Hugging Face for any GGUF repo (or paste owner/name or a huggingface.co link), then pick a file. */
function HFSearch({ env, busy, have, onDownload }: { env: { webgpu: boolean; phone: boolean }; busy: boolean; have: (r: string, f: string) => boolean; onDownload: (repo: string, f: GGUFFile) => void }) {
  const [q, setQ] = useState(""); const [hits, setHits] = useState<HFModelHit[] | null>(null); const [repo, setRepo] = useState<HFRepoFiles | null>(null);
  const [loading, setLoading] = useState(false); const [err, setErr] = useState<string | null>(null);
  const openRepo = async (id: string) => {
    setLoading(true); setErr(null);
    try { const r = await fetch(hfRepoUrl(id)); if (!r.ok) throw new Error(r.status === 404 || r.status === 401 ? `${id} was not found (or is private)` : `Hugging Face answered ${r.status}`); setRepo(parseHFRepoFiles(await r.json())); }
    catch (e) { setErr((e as Error).message); } finally { setLoading(false); }
  };
  const search = async () => {
    const raw = q.trim(); if (!raw) return;
    const asRepo = raw.replace(/^https?:\/\/huggingface\.co\//, "").replace(/\/(tree|blob|resolve)\/.*$/, "").replace(/\/$/, "");
    setRepo(null);
    if (isHFRepoId(asRepo) && (raw.includes("huggingface.co") || /^[\w.-]+\/[\w.-]+$/.test(raw))) return openRepo(asRepo);
    setLoading(true); setErr(null);
    try { const r = await fetch(hfSearchUrl(raw)); if (!r.ok) throw new Error(`Hugging Face search answered ${r.status}`); setHits(parseHFSearch(await r.json())); }
    catch (e) { setErr(`Search failed: ${(e as Error).message}`); } finally { setLoading(false); }
  };
  return (
    <div className="space-y-2" data-testid="gguf-hf">
      <h4 className="text-xs font-semibold uppercase tracking-wider text-faint">Any model from Hugging Face</h4>
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void search(); }}>
        <Input aria-label="Search Hugging Face GGUF models" placeholder="Search GGUF models, or paste owner/name or a huggingface.co link" value={q} onChange={(e) => setQ(e.target.value)} />
        <Button type="submit" variant="secondary" loading={loading} icon={<Search className="size-4" />}>Search</Button>
      </form>
      <p className="text-[11px] text-faint">Big models will not fit a browser — each file shows where it can run before you download. Gated repos (that need a Hugging Face login) can't be downloaded here.</p>
      {err && <p role="alert" className="text-[13px] text-bad">{err}</p>}
      {repo ? <div className="space-y-1">
        <div className="flex items-center justify-between text-[13px]"><span className="font-medium">{repo.repo}{repo.licence ? ` · ${repo.licence}` : ""}{repo.gated ? " · gated" : ""}</span><Button size="xs" variant="ghost" onClick={() => setRepo(null)}>Back</Button></div>
        {repo.files.length === 0 ? <p className="text-[13px] text-muted">This repo has no complete .gguf file.</p>
          : <ul className="max-h-80 divide-y divide-line overflow-auto rounded-lg border border-line" data-testid="gguf-hf-files">{repo.files.map((x) => { const fit = ggufFit(x.bytes, env); return (
            <li key={x.file} className="flex flex-wrap items-center gap-2 px-3 py-1.5 text-[13px]">
              <div className="min-w-0 flex-1"><div className="truncate font-mono text-xs">{x.file}</div><div className="text-[11px] text-faint">{x.quant || "?"} · {fmtBytes(x.bytes)}{x.parts ? ` · ${x.parts.length} parts` : ""}</div></div>
              <Badge tone={FIT_TONE[fit.tier]} title={fit.reason}>{FIT_LABEL[fit.tier]}</Badge>
              {have(repo.repo, x.file) ? <Badge tone="ok">on this device</Badge> : <Button size="xs" variant="secondary" disabled={busy || repo.gated} icon={<Download className="size-3.5" />} aria-label={`Download ${x.file}`} onClick={() => onDownload(repo.repo, x)}>Download</Button>}
            </li>); })}</ul>}
      </div> : hits && (hits.length === 0 ? <p className="text-[13px] text-muted">No GGUF repos match.</p>
        : <ul className="max-h-80 divide-y divide-line overflow-auto rounded-lg border border-line" data-testid="gguf-hf-hits">{hits.map((h) => <li key={h.id}><button className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13px] hover:bg-elevated" onClick={() => openRepo(h.id)}><span className="min-w-0 flex-1 truncate">{h.id}</span><span className="shrink-0 text-[11px] tabular-nums text-faint">{h.downloads.toLocaleString()} downloads · {h.likes} likes{h.gated ? " · gated" : ""}</span></button></li>)}</ul>)}
    </div>
  );
}

/** Load the model and stream a reply through the same Provider the router uses; records what happened on this device. */
function TryGGUF({ modelKey, name, onClose }: { modelKey: string; name: string; onClose: () => void }) {
  const [prompt, setPrompt] = useState("Write a tiny Three.js scene with a spinning cube.");
  const [out, setOut] = useState(""); const [stat, setStat] = useState<string | null>(null);
  const [ctrl, setCtrl] = useState<AbortController | null>(null);
  const run = async () => {
    const c = new AbortController(); setCtrl(c); setOut("");
    const t0 = performance.now(); let first = 0; let text = ""; let toks = 0; let loaded = false;
    try {
      setStat("Loading the model…");
      await ggufClient.load(modelKey, (p) => setStat(p.text));
      const loadS = (performance.now() - t0) / 1000; loaded = true;
      setStat("Generating…");
      const p = createProvider(newProviderConfig("gguf", { id: "gguf-try" }));
      const t1 = performance.now();
      for await (const e of p.chat({ model: modelKey, messages: [{ role: "user", content: prompt }], maxTokens: 160, temperature: 0.7, signal: c.signal })) {
        if (e.type === "text") { if (!first) first = performance.now(); text += e.text; setOut(text); }
        if (e.type === "usage") toks = e.output;
      }
      const genS = (performance.now() - (first || t1)) / 1000; const tps = toks && genS > 0 ? toks / genS : undefined;
      const msg = `Done · ${toks || "?"} tokens${tps ? ` · ${tps.toFixed(1)} tokens/s` : ""} · loaded in ${loadS.toFixed(1)} s on the ${ggufClient.usingGpu() ? "GPU" : "CPU"}`;
      setStat(msg); recordOutcome(modelKey, { ok: true, at: Date.now(), detail: msg, tokensPerSec: tps, gpu: ggufClient.usingGpu() });
    } catch (e) {
      if (isAbort(e)) setStat("Stopped");
      else {
        const m = (e as Error).message; setStat(`Failed: ${m}`);
        // only a model that could not be loaded is marked "failed here"; an error mid-answer says nothing about whether it fits
        if (!loaded) recordOutcome(modelKey, { ok: false, at: Date.now(), detail: m });
      }
    } finally { setCtrl(null); }
  };
  return (
    <div className="space-y-2 rounded-lg border border-line bg-bg p-3" data-testid="gguf-try">
      <div className="flex items-center justify-between gap-2 text-xs"><span className="truncate font-medium">Try {name}</span><Button size="xs" variant="ghost" onClick={() => { ctrl?.abort(); onClose(); }}>Close</Button></div>
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (!ctrl) void run(); }}>
        <Input aria-label="Prompt for the GGUF model" value={prompt} onChange={(e) => setPrompt(e.target.value)} />
        {ctrl ? <Button type="button" variant="secondary" icon={<Square className="size-3.5" />} onClick={() => ctrl.abort()}>Stop</Button> : <Button type="submit" variant="primary">Run</Button>}
      </form>
      {out && <p className="whitespace-pre-wrap break-words text-[13px]" data-testid="gguf-output">{out}</p>}
      {stat && <p className="text-[11px] text-faint" data-testid="gguf-stat">{stat}</p>}
    </div>
  );
}
