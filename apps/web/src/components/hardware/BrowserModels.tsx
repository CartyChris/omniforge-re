import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Download, Gpu, Play, Plus, Square, Trash2, TriangleAlert } from "lucide-react";
import { browserBudget, browserModelAdvice, createProvider, webLLMIncompatibility, type WebLLMCatalogEntry } from "@omniforge/core";
import { useApp } from "@/lib/store";
import { newProviderConfig, refreshModels } from "@/lib/ai";
import { webllmClient, useWebLLM } from "@/lib/webllm";
import { gpuSupport, type GpuDetails } from "@/lib/webgpu";
import { fmtBytes } from "@/lib/utils";
import { Badge, Button, Card, CardHeader, CardTitle, Input, Progress } from "@/components/ui/primitives";

const TONE = { fits: "ok", tight: "warn", "too-large": "bad", unsupported: "bad", unknown: "neutral" } as const;

/** In-browser GPU models (WebLLM): WebGPU status, the prebuilt catalogue with VRAM needs, explicit downloads with sizes and progress. */
export function BrowserModels({ deviceMemoryGB }: { deviceMemoryGB?: number }) {
  const { providers, setProviders } = useApp();
  const [gpu, setGpu] = useState<GpuDetails | null>(null);
  const [cat, setCat] = useState<WebLLMCatalogEntry[] | null>(null);
  const [cached, setCached] = useState<Record<string, boolean>>({});
  const [catErr, setCatErr] = useState<string | null>(null);
  const [loadingCat, setLoadingCat] = useState(false);
  const [q, setQ] = useState("");
  const [confirm, setConfirm] = useState<{ id: string; bytes?: number } | null>(null);
  const [sizes, setSizes] = useState<Record<string, number | undefined>>({});
  const { busy, progress, error } = useWebLLM();
  const [tryId, setTry] = useState<string | null>(null);

  useEffect(() => { void gpuSupport().then(setGpu); }, []);
  const loadCatalogue = async () => {
    setLoadingCat(true); setCatErr(null);
    try { const c = (await webllmClient.catalogue()).filter((m) => m.type === "LLM"); setCat(c); setCached(await webllmClient.cached(c.map((m) => m.id))); }
    catch (e) { setCatErr((e as Error).message); } finally { setLoadingCat(false); }
  };
  useEffect(() => { if (gpu?.webgpu) void loadCatalogue(); }, [gpu?.webgpu]);

  const budget = useMemo(() => browserBudget(null, { webgpu: !!gpu?.webgpu, deviceMemoryGB }), [gpu, deviceMemoryGB]);
  const advice = useMemo(() => new Map((cat ? browserModelAdvice(cat, budget, { f16: gpu?.f16 }) : []).map((r) => [r.label, r])), [cat, budget, gpu]);
  const shown = useMemo(() => (cat ?? []).filter((m) => m.id.toLowerCase().includes(q.trim().toLowerCase())).sort((a, b) => Number(!!cached[b.id]) - Number(!!cached[a.id]) || (a.vramMB ?? 0) - (b.vramMB ?? 0)), [cat, q, cached]);
  const hasProvider = providers.some((p) => p.kind === "webllm");
  const downloaded = Object.values(cached).filter(Boolean).length;

  const askDownload = async (m: WebLLMCatalogEntry) => {
    const bytes = sizes[m.id] ?? (await webllmClient.weightBytes(m));
    setSizes((s) => ({ ...s, [m.id]: bytes })); setConfirm({ id: m.id, bytes });
  };
  const download = async (id: string) => {
    setConfirm(null); useWebLLM.setState({ busy: id, progress: { progress: 0, text: "Starting…" }, error: null });
    try {
      await webllmClient.download(id, (p) => useWebLLM.setState({ progress: p }));
      setCached((c) => ({ ...c, [id]: true })); toast.success(`${id} is downloaded and ready on your GPU`);
      if (hasProvider) await refreshModels();
    } catch (e) { useWebLLM.setState({ error: (e as Error).message }); toast.error(`Download failed: ${(e as Error).message}`); }
    finally { useWebLLM.setState({ busy: null }); }
  };
  const remove = async (id: string) => {
    try { await webllmClient.remove(id); setCached((c) => ({ ...c, [id]: false })); toast.success(`${id} removed from the browser cache`); if (hasProvider) await refreshModels(); }
    catch (e) { toast.error((e as Error).message); }
  };
  const addProvider = async () => { setProviders([...providers, newProviderConfig("webllm")]); await refreshModels(); toast.success("In-browser GPU provider added"); };

  return (
    <Card data-testid="webllm-card">
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><Gpu className="size-4" />In-browser GPU models (WebLLM)</CardTitle>
        <div className="flex flex-wrap items-center justify-end gap-2">
          {gpu === null ? <Badge>checking WebGPU…</Badge> : gpu.webgpu ? <Badge tone="ok" title={gpu.adapter}>WebGPU · {gpu.adapter}{gpu.f16 ? " · f16" : ""}</Badge> : <Badge tone="bad">WebGPU unavailable</Badge>}
          {!hasProvider && <Button size="xs" variant="soft" icon={<Plus className="size-3.5" />} onClick={addProvider} disabled={!gpu?.webgpu} title={gpu?.webgpu ? undefined : "Needs WebGPU"}>Add as provider</Button>}
        </div>
      </CardHeader>
      <div className="space-y-3 p-4">
        <p className="text-[13px] text-muted">Open models run on this device's GPU inside the browser — private and offline once downloaded. Weights come once from huggingface.co (the model library from GitHub) and stay in the browser cache. Nothing is downloaded until you click Download; {downloaded} downloaded.</p>
        {gpu && !gpu.webgpu && <div role="alert" data-testid="webllm-unsupported" className="flex gap-2 rounded-lg border border-bad/30 bg-bad/10 p-3 text-[13px] text-bad"><TriangleAlert className="mt-0.5 size-4 shrink-0" /><p>In-browser models can't run here: {gpu.reason}. Use Ollama or another local runtime above, or open OmniForge in a browser with WebGPU.</p></div>}
        {gpu?.fallback && <p className="text-xs text-warn">This is a software (fallback) GPU adapter: models will be extremely slow.</p>}
        {!cat && <Button size="sm" variant="secondary" loading={loadingCat} onClick={loadCatalogue}>Browse the model catalogue</Button>}
        {catErr && <p role="alert" className="text-[13px] text-bad">Could not load the WebLLM catalogue: {catErr}</p>}
        {busy && <div className="space-y-1.5 rounded-lg border border-line bg-bg p-3" data-testid="webllm-progress"><div className="flex justify-between text-xs"><span className="font-medium">Downloading {busy}</span><span className="tabular-nums text-muted">{Math.round((progress?.progress ?? 0) * 100)}%{sizes[busy] ? ` · ≈${fmtBytes((progress?.progress ?? 0) * sizes[busy]!)} of ${fmtBytes(sizes[busy])}` : ""}</span></div><Progress value={progress?.progress ?? 0} /><p className="truncate text-[11px] text-faint">{progress?.text}</p></div>}
        {error && !busy && <p role="alert" className="text-[13px] text-bad">{error}</p>}
        {tryId && <TryModel id={tryId} onClose={() => setTry(null)} />}
        {cat && <>
          <Input aria-label="Filter in-browser models" placeholder={`Filter ${cat.length} models…`} value={q} onChange={(e) => setQ(e.target.value)} className="max-w-xs" />
          <p className="text-xs text-faint">Fit uses {budget.note}</p>
          <div className="max-h-[28rem] overflow-auto rounded-lg border border-line">
            <table className="w-full text-[13px]" data-testid="webllm-catalogue"><thead className="sticky top-0 bg-surface text-left text-xs text-faint"><tr><th className="px-3 py-2 font-medium">Model</th><th className="px-2 py-2 font-medium">GPU memory</th><th className="hidden px-2 py-2 font-medium sm:table-cell">Fit</th><th className="px-2 py-2 text-right font-medium">Status</th></tr></thead>
              <tbody className="divide-y divide-line">{shown.map((m) => {
                const why = gpu ? webLLMIncompatibility(m, gpu) : undefined; const a = advice.get(m.id); const have = cached[m.id];
                return <tr key={m.id} data-model={m.id}>
                  <td className="max-w-[16rem] px-3 py-1.5"><div className="truncate font-medium">{m.id}</div><div className="flex flex-wrap gap-1 text-[11px] text-faint">{m.requiredFeatures?.includes("shader-f16") && <span>needs f16</span>}{m.lowResource && <span>low-resource</span>}{m.contextWindow && <span>{Math.round(m.contextWindow / 1024)}k ctx</span>}{sizes[m.id] && <span>download {fmtBytes(sizes[m.id])}</span>}</div></td>
                  <td className="px-2 py-1.5 tabular-nums text-muted">{m.vramMB ? `${(m.vramMB / 1024).toFixed(1)} GB` : "—"}</td>
                  <td className="hidden px-2 py-1.5 sm:table-cell">{a && <Badge tone={TONE[a.verdict]} title={a.reason}>{a.verdict === "too-large" ? "too large" : a.verdict}</Badge>}</td>
                  <td className="px-2 py-1.5 text-right">{have
                    ? <span className="inline-flex items-center gap-1"><Badge tone="ok">downloaded</Badge><Button size="xs" variant="ghost" icon={<Play className="size-3.5" />} onClick={() => setTry(m.id)} disabled={!!busy}>Try</Button><Button size="icon-sm" variant="ghost" aria-label={`Delete ${m.id}`} onClick={() => remove(m.id)} disabled={!!busy}><Trash2 className="size-3.5" /></Button></span>
                    : confirm?.id === m.id
                      ? <span className="inline-flex items-center gap-1"><Button size="xs" variant="primary" onClick={() => download(m.id)}>Download {confirm.bytes ? fmtBytes(confirm.bytes) : "(size unknown)"}</Button><Button size="xs" variant="ghost" onClick={() => setConfirm(null)}>Cancel</Button></span>
                      : <Button size="xs" variant="secondary" icon={<Download className="size-3.5" />} disabled={!!why || !!busy} title={why ?? `Download ${m.id}`} aria-label={`Download ${m.id}`} onClick={() => askDownload(m)}>{why ? "Can't run" : "Download"}</Button>}</td>
                </tr>;
              })}</tbody></table>
          </div>
        </>}
      </div>
    </Card>
  );
}

/** Stream a reply from a downloaded model through the same Provider the router uses (no account, no network once cached). */
function TryModel({ id, onClose }: { id: string; onClose: () => void }) {
  const [prompt, setPrompt] = useState("In one sentence, what is a GPU?");
  const [out, setOut] = useState(""); const [stat, setStat] = useState<string | null>(null);
  const [ctrl, setCtrl] = useState<AbortController | null>(null);
  const run = async () => {
    const c = new AbortController(); setCtrl(c); setOut(""); setStat("Loading the model onto the GPU…");
    const p = createProvider(newProviderConfig("webllm", { id: "webllm-try" }));
    const t0 = performance.now(); let first = 0; let text = ""; let toks = 0;
    try {
      for await (const e of p.chat({ model: id, messages: [{ role: "user", content: prompt }], maxTokens: 128, temperature: 0.7, signal: c.signal })) {
        if (e.type === "text") { if (!first) { first = performance.now(); setStat("Generating…"); } text += e.text; setOut(text); }
        if (e.type === "usage") toks = e.output;
      }
      const genS = (performance.now() - (first || t0)) / 1000;
      setStat(`Done · ${toks || "?"} tokens${toks && genS > 0 ? ` · ${(toks / genS).toFixed(1)} tokens/s` : ""} · first token after ${((first - t0) / 1000).toFixed(1)} s`);
    } catch (e) { setStat((e as Error).name === "AbortError" ? "Stopped" : `Failed: ${(e as Error).message}`); }
    finally { setCtrl(null); }
  };
  return (
    <div className="space-y-2 rounded-lg border border-line bg-bg p-3" data-testid="webllm-try">
      <div className="flex items-center justify-between text-xs"><span className="font-medium">Try {id}</span><Button size="xs" variant="ghost" onClick={() => { ctrl?.abort(); onClose(); }}>Close</Button></div>
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (!ctrl) void run(); }}>
        <Input aria-label="Prompt for the in-browser model" value={prompt} onChange={(e) => setPrompt(e.target.value)} />
        {ctrl ? <Button type="button" variant="secondary" icon={<Square className="size-3.5" />} onClick={() => ctrl.abort()}>Stop</Button> : <Button type="submit" variant="primary">Run</Button>}
      </form>
      {out && <p className="whitespace-pre-wrap text-[13px]" data-testid="webllm-output">{out}</p>}
      {stat && <p className="text-[11px] text-faint" data-testid="webllm-stat">{stat}</p>}
    </div>
  );
}
