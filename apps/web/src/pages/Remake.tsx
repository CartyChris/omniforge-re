import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { toast } from "sonner";
import { BookMarked, ExternalLink, FolderOpen, Github, ImageIcon, Loader2, Plus, Search, Sparkles, Square, Trash2, Wand2 } from "lucide-react";
import { FIDELITIES, STACKS, STACK_TAGS, buildRemakePlan, stackById, type AgentTask, type Fidelity, type Investigation, type PackCite, type StackTag } from "@omniforge/core";
import { useApp } from "@/lib/store";
import { analyzeFiles, analyzeWebsites, collectFiles } from "@/lib/analyze";
import { analyzeRepoForRemake, screenshotInvestigation, visionModel } from "@/lib/remake";
import { usePacks } from "@/lib/packs";
import { useKept } from "@/lib/kept";
import { runTrackedPlan, usePlanRun } from "@/lib/planRun";
import { CustomSingleFile, type CustomSingleFileValue } from "@/components/ai/CustomSingleFile";
import { BUILD_SCOPE, steeringFor } from "@/lib/steering";
import { cn } from "@/lib/utils";
import { Badge, Button, Card, CardBody, CardHeader, CardTitle, EmptyState, Field, Input, Progress, SectionTitle, Segmented, Textarea } from "@/components/ui/primitives";
import { Select } from "@/components/ui/overlay";
import { TaskRunner } from "@/components/ai/TaskRunner";
import { LivePreview } from "@/components/preview/LivePreview";
import { PublishDialog } from "@/components/deploy/PublishDialog";
import { useAuthorization } from "@/components/domain/Omnibox";
import { CraftLoop } from "@/components/remake/CraftLoop";

type Source = "url" | "repo" | "inv" | "files" | "image";
const PREVIEW_LABEL = { live: "Live preview", runner: "Code Runners", build: "Needs build", none: "Code only" } as const;
const PREVIEW_TONE = { live: "ok", runner: "info", build: "warn", none: "neutral" } as const;
const readDataUrl = (f: File) => new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = () => rej(r.error); r.readAsDataURL(f); });

/** The repository download in progress; outside the page so Stop still works after leaving and coming back. */
let repoAbort: AbortController | null = null;

export default function Remake() {
  const [params] = useSearchParams(); const nav = useNavigate();
  const { project, jobs, models, settings, newProject } = useApp();
  const invs = ((project?.investigations ?? []) as unknown as Investigation[]).filter((i) => i.status === "done" || i.features.length > 0);
  const [source, setSource] = useKept<Source>("remake:source", params.get("inv") ? "inv" : "url");
  const [url, setUrl] = useKept("remake:url", ""); const [repo, setRepo] = useKept("remake:repo", ""); const [useToken, setUseToken] = useState(false);
  const [jobId, setJobId] = useKept<string | null>("remake:job", null); const [busy, setBusy] = useKept<string | null>("remake:busy", null);
  // kept outside the page: leave mid-run and come back to the same plan (lib/kept, lib/planRun)
  const [inv, setInv] = useKept<Investigation | null>("remake:inv", () => invs.find((i) => i.id === params.get("inv")) ?? null);
  const [shot, setShot] = useKept<{ name: string; dataUrl: string } | null>("remake:shot", null);
  const [q, setQ] = useState(""); const [tag, setTag] = useState<StackTag | "all">("all");
  const [stackId, setStackId] = useKept("remake:stack", params.get("stack") ?? "single-html");
  const [fidelity, setFidelity] = useKept<Fidelity>("remake:fidelity", "functional"); const [improvements, setImprovements] = useKept("remake:improvements", ""); const [note, setNote] = useKept("remake:note", "");
  const [keep, setKeep] = useKept<string[] | null>("remake:keep", null);
  const packs = usePacks(); const [packIds, setPackIds] = useKept<string[]>("remake:packs", []); const [packRepo, setPackRepo] = useState(""); const [packMsg, setPackMsg] = useState("");
  const [tasks, setTasks] = useKept<AgentTask[]>("remake:tasks", []); const [skip, setSkip] = useKept<Set<string>>("remake:skip", new Set()); const { running, stop } = usePlanRun("remake"); const [cites, setCites] = useKept<PackCite[]>("remake:cites", []);
  const [publish, setPublish] = useState(false);
  const [created, setCreated] = useKept("remake:created", false);
  const [custom, setCustom] = useKept<CustomSingleFileValue | null>("remake:custom", null);
  const { guard, dialog } = useAuthorization();
  const stack = stackById(stackId);
  useEffect(() => { void packs.load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // a finished analysis job becomes the remake source
  const job = jobId ? jobs[jobId] : undefined;
  useEffect(() => {
    if (!job) return;
    if (job.status === "done" && job.investigationId) { const found = invs.find((i) => i.id === job.investigationId); if (found) { setInv(found); setJobId(null); toast.success(`Analysed ${found.name} — ready to remake`); } }
    if (job.status === "error") { toast.error(job.error ?? "Analysis failed"); setJobId(null); }
    if (job.status === "cancelled") setJobId(null); // stopped from the job list: the Analyze button must come back
  }, [job, invs]);
  // a different source resets the plan (not a remount: the kept plan stays)
  const [plannedFor, setPlannedFor] = useKept<string | undefined>("remake:plannedfor", inv?.id); // kept: a source can also change while this page is closed
  useEffect(() => { setPlannedFor(inv?.id); if (plannedFor === inv?.id) return; setKeep(null); setTasks([]); }, [inv?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const id = params.get("inv"); if (id && id !== inv?.id) { const f = invs.find((i) => i.id === id); if (f) { setInv(f); setSource("inv"); } } }, [params.get("inv")]); // eslint-disable-line react-hooks/exhaustive-deps

  const gallery = useMemo(() => {
    const t = q.trim().toLowerCase();
    return STACKS.filter((s) => (tag === "all" || s.tags.includes(tag)) && (!t || `${s.label} ${s.id} ${s.hint} ${s.tags.join(" ")}`.toLowerCase().includes(t)));
  }, [q, tag]);
  const attached = packs.packs.filter((p) => packIds.includes(p.id));
  const featureIds = keep ?? inv?.features.map((f) => f.id) ?? [];

  const startUrl = () => { let u = url.trim(); if (!/^https?:\/\//i.test(u)) u = `https://${u}`; try { new URL(u); } catch { toast.error("Enter a website URL"); return; } guard(async () => { setJobId(await analyzeWebsites([u])); }); }; // the current source and its plan stay until the new analysis succeeds
  const startRepo = async () => { const ctl = new AbortController(); repoAbort = ctl; setBusy("Fetching repository…"); try { setInv(await analyzeRepoForRemake(repo.trim(), { useToken, onProgress: setBusy, signal: ctl.signal })); } catch (e) { if (ctl.signal.aborted) toast("Download stopped."); else toast.error((e as Error).message); } finally { setBusy(null); repoAbort = null; } };
  const startFiles = async (list: FileList | null) => { if (!list?.length) return; const picked = await collectFiles(list); guard(async () => { setJobId(await analyzeFiles(picked)); }); };
  const pickShot = async (list: FileList | null) => { const f = list?.[0]; if (!f) return; if (!/^image\//.test(f.type)) { toast.error("Choose an image (PNG, JPEG, WebP)"); return; } if (f.size > 8_000_000) { toast.error("That image is over 8 MB"); return; } setShot({ name: f.name, dataUrl: await readDataUrl(f) }); };
  const describe = async () => { if (!shot) return; setBusy("Describing the screenshot…"); try { setInv(await screenshotInvestigation(shot)); } catch (e) { toast.error((e as Error).message); } finally { setBusy(null); } };
  const addPack = async (r: string) => { setPackMsg(""); try { const p = await packs.add(r, { useToken, onProgress: setPackMsg }); setPackIds((ids) => [...new Set([...ids, p.id])]); setPackRepo(""); setPackMsg(`Built ${p.repo}${p.version ? `@${p.version}` : ""}: ${p.files.length} files, ${Math.round(p.bytes / 1000)} k chars`); } catch (e) { setPackMsg(""); toast.error((e as Error).message); } };

  const generate = () => {
    if (!inv) return;
    try {
      // "Custom single file": the chosen languages/frameworks pick the preset to plan with, and the brief travels with the tasks
      const c = stackId === "single-custom" ? custom : null;
      const r = buildRemakePlan({ inv, stackId: c?.stackId ?? stackId, fidelity, featureIds, improvements: improvements || undefined, note: note || undefined, packs: attached, brief: c?.brief });
      // the browser cannot run commands: run: checks are dropped (shown as dropped, not faked)
      setTasks(r.tasks.map((t) => ({ ...t, acceptance: t.acceptance.filter((a) => !a.startsWith("run:")) }))); setCites(r.cites); setSkip(new Set()); setCreated(false);
    } catch (e) { toast.error((e as Error).message); }
  };
  const run = async () => {
    try {
      if (!created) { await newProject(`Remake: ${inv?.name ?? "app"} → ${stack.label}`.slice(0, 80)); setCreated(true); }
      const done = await runTrackedPlan({ scope: "remake", title: `Remake · ${inv?.name ?? "app"} → ${stack.label}`, route: "/remake", tasksKey: "remake:tasks", tasks, options: { skip, brief: `Remake (${FIDELITIES.find((f) => f.id === fidelity)?.label}) of ${inv?.name} as ${stack.label}`, steering: steeringFor(BUILD_SCOPE)  } });
      setTasks(done);
      const bad = done.filter((t) => t.status === "failed" || t.status === "blocked").length;
      if (bad) toast.warning(`${bad} task(s) need attention — expand them to see the failing check.`); else toast.success("Remake finished — the files are in a new workspace project.");
    } catch (e) { if ((e as Error).name !== "AbortError") toast.error((e as Error).message); }
  };
  const files = project?.workspace.files ?? {};
  const haveOutput = created && Object.keys(files).length > 0;
  const finished = tasks.length > 0 && !running && tasks.some((t) => t.status === "done");
  const noModel = !models.length ? "Connect an AI model (AI Studio → Providers, or a local model) to run the remake." : settings.localOnly && !models.some((m) => m.local) ? "Local-only mode is on and no local model is available." : undefined;

  return (
    <div className="mx-auto max-w-6xl space-y-5 p-4 sm:p-6">
      <SectionTitle title="Remake" sub="Re-create any app, game or website in the stack you pick — grounded in real framework references from GitHub, previewed live next to the original, and shipped to GitHub." right={<Button variant="ghost" size="sm" onClick={() => nav("/studio?tab=build")}>Advanced build options in AI Studio</Button>} />

      <Card>
        <CardHeader><CardTitle>1 · What to remake</CardTitle>{inv && <Badge tone="ok" dot>{inv.name}</Badge>}</CardHeader>
        <CardBody className="space-y-4">
          <Segmented size="sm" value={source} onChange={setSource} options={[{ value: "url", label: "Website URL" }, { value: "repo", label: "GitHub repo" }, { value: "inv", label: "Investigation" }, { value: "files", label: "Files" }, { value: "image", label: "Screenshot" }]} />
          {source === "url" && <div className="flex flex-wrap gap-2"><Input className="min-w-0 flex-1" aria-label="Website URL" placeholder="https://example.com" value={url} onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") startUrl(); }} /><Button variant="primary" disabled={!url.trim() || !!job} onClick={startUrl}>Analyze</Button></div>}
          {source === "repo" && <div className="space-y-2"><div className="flex flex-wrap gap-2"><Input className="min-w-0 flex-1" aria-label="GitHub repository" placeholder="owner/repo or https://github.com/owner/repo" value={repo} onChange={(e) => setRepo(e.target.value)} spellCheck={false} /><Button variant="primary" disabled={!repo.trim() || !!busy} onClick={startRepo}>Fetch & analyze</Button></div><label className="flex items-center gap-2 text-xs text-muted"><input type="checkbox" checked={useToken} onChange={(e) => setUseToken(e.target.checked)} />Use my GitHub token (private repos; sent only to GitHub)</label></div>}
          {source === "inv" && (invs.length ? <Field label="Investigation"><Select label="Investigation" value={inv?.id ?? ""} onValueChange={(v) => setInv(invs.find((i) => i.id === v) ?? null)} placeholder="Choose an analysed app" options={invs.map((i) => ({ value: i.id, label: i.name, hint: `${i.features.length} features` }))} /></Field> : <p className="text-[13px] text-muted">No finished investigations in this project yet — analyse a URL, repo or files first.</p>)}
          {source === "files" && <div className="space-y-1"><input type="file" multiple aria-label="Files to remake" onChange={(e) => void startFiles(e.target.files)} className="block text-[13px]" /><p className="text-xs text-muted">Source files, a folder's files or a ZIP — analysed on this device.</p></div>}
          {source === "image" && <div className="space-y-2"><input type="file" accept="image/*" aria-label="Screenshot to remake" onChange={(e) => void pickShot(e.target.files)} className="block text-[13px]" />
            <p className="text-xs text-muted">{visionModel() ? `The screenshot is sent to ${visionModel()!.name ?? visionModel()!.id} to describe the UI; that description becomes the remake source.` : "Needs a vision-capable model (Claude, GPT-4o/5, Gemini, or a local LLaVA/Qwen-VL) — connect one in AI Studio → Providers."}</p>
            <Button variant="primary" disabled={!shot || !visionModel() || !!busy} onClick={describe} icon={<ImageIcon className="size-4" />}>Describe screenshot</Button></div>}
          {source !== "image" && <label className="flex items-center gap-2 text-xs text-muted"><ImageIcon className="size-3.5" />Screenshot of the original (optional, shown side by side):<input type="file" accept="image/*" aria-label="Screenshot of the original" onChange={(e) => void pickShot(e.target.files)} className="w-full min-w-0 text-xs" /></label>}
          {job && job.status === "running" && <div className="space-y-1" data-testid="remake-analysis"><div className="flex justify-between text-xs text-muted"><span>{job.stage ?? "Analysing"}…</span><span>{job.counts.pages} pages</span></div><Progress value={job.progress} /></div>}
          {busy && <p className="flex items-center gap-2 text-xs text-muted"><Loader2 className="size-3.5 animate-spin" />{busy}{repoAbort && <Button size="xs" variant="ghost" icon={<Square className="size-3" />} onClick={() => repoAbort?.abort()}>Stop</Button>}</p>}
        </CardBody>
      </Card>

      <Card>
        <CardHeader><CardTitle>2 · Target stack</CardTitle><span className="text-xs text-muted">{gallery.length} of {STACKS.length}</span></CardHeader>
        <CardBody className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-full max-w-xs"><Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-faint" /><Input className="pl-8" aria-label="Search stacks" placeholder="Search stacks…" value={q} onChange={(e) => setQ(e.target.value)} /></div>
            <div className="flex flex-wrap gap-1" role="group" aria-label="Stack tags">{(["all", ...STACK_TAGS] as const).map((t) => <Button key={t} size="xs" variant={tag === t ? "soft" : "ghost"} aria-pressed={tag === t} onClick={() => setTag(t)}>{t}</Button>)}</div>
          </div>
          <div className="grid max-h-[26rem] gap-2 overflow-y-auto pr-1 sm:grid-cols-2 lg:grid-cols-3" role="radiogroup" aria-label="Target stack">
            {gallery.map((s) => <button key={s.id} role="radio" aria-checked={stackId === s.id} onClick={() => { setStackId(s.id); setTasks([]); }} className={cn("space-y-1.5 rounded-xl border p-3 text-left transition", stackId === s.id ? "border-accent bg-accent-soft" : "border-line hover:border-line-strong hover:bg-elevated")}>
              <div className="text-[13px] font-semibold">{s.label}</div>
              <div className="flex flex-wrap gap-1">{s.tags.map((t) => <Badge key={t}>{t}</Badge>)}<Badge tone={PREVIEW_TONE[s.preview.mode]}>{PREVIEW_LABEL[s.preview.mode]}</Badge></div>
              <p className="line-clamp-2 text-xs text-muted">{s.hint}</p>
            </button>)}
            {!gallery.length && <p className="text-[13px] text-muted">No stack matches.</p>}
          </div>
          <p className="text-xs text-muted" data-testid="stack-preview-note"><b>{stack.label}:</b> {stack.preview.note}{stack.versions ? ` Targets ${stack.versions}` : ""}</p>
          {stackId === "single-custom" && <CustomSingleFile goal={[inv ? `Remake ${inv.name}: ${inv.features.slice(0, 12).map((f) => f.name).join(", ")}` : "", note].filter(Boolean).join(". ")} onChange={(v) => { setCustom(v); setTasks([]); }} />}
        </CardBody>
      </Card>

      <div className="grid gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader><CardTitle>3 · Fidelity & features</CardTitle></CardHeader>
          <CardBody className="space-y-4">
            <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Fidelity">{FIDELITIES.map((f) => <button key={f.id} role="radio" aria-checked={fidelity === f.id} onClick={() => setFidelity(f.id)} className={cn("space-y-1 rounded-xl border p-3 text-left", fidelity === f.id ? "border-accent bg-accent-soft" : "border-line hover:bg-elevated")}><div className="text-[13px] font-semibold">{f.label}</div><p className="text-xs text-muted">{f.blurb}</p></button>)}</div>
            {fidelity === "enhanced" && <Field label="Improvements to add"><Textarea rows={2} value={improvements} onChange={(e) => setImprovements(e.target.value)} placeholder="e.g. dark mode, a high-score table, offline support" /></Field>}
            <Field label="Notes (optional)"><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. keep the same copy; make it mobile-first" /></Field>
            {inv && inv.features.length > 0 && <div><p className="mb-2 text-xs font-medium text-muted">Features to keep ({featureIds.length}/{inv.features.length})</p><div className="flex max-h-40 flex-wrap gap-1.5 overflow-y-auto">{inv.features.map((f) => <label key={f.id} className={cn("flex cursor-pointer items-center gap-1.5 rounded-lg border px-2 py-1 text-xs", featureIds.includes(f.id) ? "border-accent bg-accent-soft" : "border-line")}><input type="checkbox" checked={featureIds.includes(f.id)} onChange={(e) => setKeep(e.target.checked ? [...featureIds, f.id] : featureIds.filter((x) => x !== f.id))} />{f.name}</label>)}</div></div>}
          </CardBody>
        </Card>
        <Card>
          <CardHeader><CardTitle className="flex items-center gap-2"><BookMarked className="size-4" />4 · Framework packs</CardTitle><span className="text-xs text-muted">{attached.length} attached</span></CardHeader>
          <CardBody className="space-y-3">
            <p className="text-xs text-muted">Reference packs are built from a GitHub repo's README, docs, manifest/version, type definitions and examples (public files via api.github.com and raw.githubusercontent.com), saved on this device, and the relevant passages are given to the model.</p>
            <div className="flex gap-2"><Input aria-label="GitHub repository for a framework pack" placeholder="phaserjs/phaser" value={packRepo} onChange={(e) => setPackRepo(e.target.value)} spellCheck={false} /><Button variant="secondary" icon={packs.busy ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4" />} disabled={!packRepo.trim() || !!packs.busy} onClick={() => void addPack(packRepo.trim())}>Build pack</Button></div>
            {(stack.packs ?? []).filter((r) => !packs.packs.some((p) => p.id === r.toLowerCase())).length > 0 && <div className="flex flex-wrap items-center gap-1 text-xs text-muted">Suggested:{(stack.packs ?? []).filter((r) => !packs.packs.some((p) => p.id === r.toLowerCase())).map((r) => <Button key={r} size="xs" variant="ghost" disabled={!!packs.busy} onClick={() => void addPack(r)}>{r}</Button>)}</div>}
            {packMsg && <p className="text-xs text-muted" data-testid="pack-status">{packMsg}</p>}
            {packs.packs.length > 0 && <ul className="divide-y divide-line rounded-lg border border-line" aria-label="Saved framework packs">{packs.packs.map((p) => <li key={p.id} className="flex items-center gap-2 px-2.5 py-2 text-[13px]"><input type="checkbox" aria-label={`Attach ${p.repo}`} checked={packIds.includes(p.id)} onChange={(e) => setPackIds(e.target.checked ? [...packIds, p.id] : packIds.filter((x) => x !== p.id))} /><div className="min-w-0 flex-1"><div className="truncate font-medium">{p.repo}{p.version ? `@${p.version}` : ""}</div><div className="truncate text-xs text-faint">{p.files.length} files · {p.api.length} API lines · {p.license ?? "licence unknown"}</div></div><Button size="icon-sm" variant="ghost" aria-label={`Remove ${p.repo}`} onClick={() => void packs.remove(p.id)}><Trash2 className="size-3.5" /></Button></li>)}</ul>}
          </CardBody>
        </Card>
      </div>

      <div className="flex flex-wrap items-center justify-end gap-3">
        {!inv ? <span className="text-xs text-muted">Choose what to remake first.</span> : inv.features.length > 0 && !featureIds.length && <span className="text-xs text-warn">Keep at least one feature.</span>}
        <Button variant="primary" size="lg" icon={<Wand2 className="size-4" />} disabled={!inv || !!job || !!busy || (inv.features.length > 0 && !featureIds.length) || (fidelity === "enhanced" && !improvements.trim())} onClick={generate}>Generate remake plan</Button>
      </div>

      {tasks.length > 0 && <>
        {cites.length > 0 && <Card data-testid="remake-cites"><CardBody className="space-y-1.5 text-xs"><p className="font-medium text-fg">Grounding given to the model ({cites.length} pack files)</p><ul className="flex flex-wrap gap-1.5">{cites.map((c) => <li key={`${c.pack}/${c.path}`}><Badge tone="info" title={c.kind}>{c.label}</Badge></li>)}</ul></CardBody></Card>}
        <TaskRunner tasks={tasks} setTasks={setTasks} skip={skip} setSkip={setSkip} running={running} onRun={run} onStop={stop} title="Remake plan — review, edit or skip tasks, then run" disabledReason={noModel} runLabel="Run remake" />
        <p className="text-xs text-muted">The result goes into a new workspace project. In the browser agents write code but can't execute it, so build/test commands are not run.</p>
      </>}

      {(running || haveOutput) && <div className="grid gap-4 lg:grid-cols-2" data-testid="remake-compare">
        <Card className="flex h-[32rem] flex-col overflow-hidden" data-testid="remake-original"><CardHeader><CardTitle>Original</CardTitle>{inv?.targets[0] && /^https?:/.test(inv.targets[0].value) && <a className="inline-flex items-center gap-1 text-xs text-accent hover:underline" href={inv.targets[0].value} target="_blank" rel="noopener noreferrer">Open<ExternalLink className="size-3" /></a>}</CardHeader><div className="min-h-0 flex-1 overflow-auto"><Original inv={inv} shot={shot} /></div></Card>
        <Card className="h-[32rem] overflow-hidden" data-testid="remake-preview">{Object.keys(files).length ? <LivePreview files={files} streaming={running} name={(project?.name ?? "remake").replace(/[^\w-]+/g, "-").toLowerCase()} onOpenWorkspace={() => nav("/workspace")} /> : <EmptyState icon={<Sparkles className="size-5" />} title="Building…" body="Files appear here as the agents write them." />}</Card>
      </div>}
      {finished && <Card><CardBody className="flex flex-wrap items-center gap-3"><span className="text-sm font-medium">Remake is in your workspace.</span><div className="ml-auto flex gap-2"><Button variant="secondary" icon={<FolderOpen className="size-4" />} onClick={() => nav("/workspace")}>Open workspace</Button><Button variant="primary" icon={<Github className="size-4" />} onClick={() => setPublish(true)}>Publish…</Button></div></CardBody></Card>}
      <CraftLoop defaultUrl={url.trim() || inv?.targets.find((t) => /^https?:/.test(t.value))?.value} />
      <PublishDialog open={publish} onOpenChange={setPublish} files={files} name={project?.name.replace(/^Remake:\s*/, "") ?? "remake"} />
      {dialog}
    </div>
  );
}

/** The original, side by side: the screenshot if there is one, otherwise what the analysis captured (title, headings, colours, fonts, copy). */
function Original({ inv, shot }: { inv: Investigation | null; shot: { name: string; dataUrl: string } | null }) {
  if (shot) return <img src={shot.dataUrl} alt={`Screenshot of the original: ${shot.name}`} className="w-full" />;
  if (!inv) return <p className="p-4 text-[13px] text-muted">No source selected.</p>;
  const p = [...inv.pages].sort((a, b) => a.depth - b.depth)[0];
  const colors = inv.designTokens?.colors.slice(0, 10) ?? [];
  return (
    <div className="space-y-3 p-4 text-[13px]">
      <div><p className="text-xs text-faint">{inv.targets.map((t) => t.value).join(" · ")}</p><p className="text-base font-semibold">{p?.title || inv.name}</p></div>
      {p && p.headings.length > 0 && <ul className="space-y-0.5">{p.headings.slice(0, 8).map((h, i) => <li key={i} style={{ paddingLeft: (h.level - 1) * 10 }} className="text-muted">{h.text}</li>)}</ul>}
      {colors.length > 0 && <div className="flex flex-wrap gap-1">{colors.map((c) => <span key={c.value} title={c.value} className="size-5 rounded border border-line" style={{ background: c.value }} />)}</div>}
      {inv.designTokens?.fonts.length ? <p className="text-xs text-muted">Fonts: {inv.designTokens.fonts.map((f) => f.value).join(", ")}</p> : null}
      {p?.text && <pre className="whitespace-pre-wrap rounded-lg border border-line bg-bg p-2 font-sans text-xs text-muted">{p.text.slice(0, 1_500)}</pre>}
      <p className="text-xs text-faint">{inv.pages.length} pages · {inv.features.length} features · {inv.files.length} files analysed. Attach a screenshot above to compare visually.</p>
    </div>
  );
}
