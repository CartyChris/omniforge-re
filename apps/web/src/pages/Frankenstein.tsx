import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import { Bot, CheckCircle2, CircleAlert, CircleX, Combine, FolderPlus, Upload } from "lucide-react";
import {
  TARGETS, blueprint, capability, compatibility, conflicts, findParts, partsFromDevices, partsFromFiles, partsFromInvestigation, partsFromSpec, schematic, transplantPlan, viableTargets,
  type FusionPart, type PartSort, type Schematic, type SensedDevice, type Spec, type Support, type TargetId,
} from "@omniforge/core";
import { useApp } from "@/lib/store";
import { handoffToChat, lastDevices } from "@/lib/handoff";
import { slug } from "@/lib/exportWork";
import { cn, ago } from "@/lib/utils";
import { ExportMenu } from "@/components/ui/ExportMenu";
import { Badge, Button, Card, CardBody, CardHeader, CardTitle, EmptyState, Field, Input, SectionTitle, Textarea } from "@/components/ui/primitives";
import { Checkbox, Select } from "@/components/ui/overlay";

interface Saved { spec: Spec; invs: string[]; folders: string[]; devices: string[]; off: string[]; target?: TargetId }
const EMPTY: Saved = { spec: { name: "", goal: "", mustHave: [], avoid: [], targets: [], stack: "" }, invs: [], folders: [], devices: [], off: [] };
const key = (projectId?: string) => `omniforge.frankenstein.${projectId ?? "none"}`;
const load = (projectId?: string): Saved => { try { return { ...EMPTY, ...JSON.parse(localStorage.getItem(key(projectId)) ?? "{}") }; } catch { return EMPTY; } };
const EXAMPLE: Spec = { name: "Bench Buddy", goal: "A workbench app that flashes and monitors my microcontroller boards, shows live readings as charts, and keeps notes per board.", mustHave: ["Flash firmware to a board over USB serial", "Live sensor readings in real time", "Works offline", "Notes per board, exportable"], avoid: [], targets: [], stack: "" };

/** Folders worth offering as sources: every top-level folder, and each folder one level inside craft/ and blueprints/. */
function foldersOf(files: Record<string, string>): { path: string; count: number }[] {
  const m = new Map<string, number>();
  for (const p of Object.keys(files)) { const parts = p.split("/"); if (parts.length < 2) continue; const top = parts[0]!; m.set(top, (m.get(top) ?? 0) + 1); if (["craft", "blueprints"].includes(top) && parts.length > 2) { const sub = `${top}/${parts[1]}`; m.set(sub, (m.get(sub) ?? 0) + 1); } }
  return [...m].map(([path, count]) => ({ path, count })).sort((a, b) => a.path.localeCompare(b.path));
}

const LEVEL: Record<Support, { label: string; icon: React.ReactNode; tone: string }> = {
  yes: { label: "Yes", icon: <CheckCircle2 className="size-3.5" aria-hidden />, tone: "text-ok" },
  partial: { label: "Partly", icon: <CircleAlert className="size-3.5" aria-hidden />, tone: "text-warn" },
  no: { label: "No", icon: <CircleX className="size-3.5" aria-hidden />, tone: "text-bad" },
};

/** Frankenstein builder: take features from many sources, test where they can run together, and get a schematic and blueprint for a new app. */
export default function Frankenstein() {
  const nav = useNavigate();
  const { project, mutate } = useApp();
  const [s, setS] = useState<Saved>(() => load(project?.id));
  useEffect(() => setS(load(project?.id)), [project?.id]);
  useEffect(() => { try { localStorage.setItem(key(project?.id), JSON.stringify(s)); } catch { /* storage full: the builder still works for this visit */ } }, [s, project?.id]);
  const patch = (p: Partial<Saved>) => setS((x) => ({ ...x, ...p }));
  const patchSpec = (p: Partial<Spec>) => setS((x) => ({ ...x, spec: { ...x.spec, ...p } }));
  const toggle = (list: "invs" | "folders" | "devices" | "off", id: string) => setS((x) => ({ ...x, [list]: x[list].includes(id) ? x[list].filter((y) => y !== id) : [...x[list], id] }));

  const invs = project?.investigations ?? [];
  const files = project?.workspace.files ?? {};
  const folders = useMemo(() => foldersOf(files), [files]);
  const [scan, setScan] = useState(() => lastDevices<SensedDevice>());
  const devices = scan?.devices ?? [];

  // sources are read on their own: typing in the spec must not re-scan every file of a large folder
  const sourceParts = useMemo<FusionPart[]>(() => [
    ...invs.filter((i) => s.invs.includes(i.id)).flatMap(partsFromInvestigation),
    ...s.folders.flatMap((f) => partsFromFiles(f, Object.fromEntries(Object.entries(files).filter(([p]) => p.startsWith(`${f}/`))))),
    ...partsFromDevices(devices.filter((d) => s.devices.includes(d.id))),
  ], [invs, files, devices, s.invs, s.folders, s.devices]);
  const allParts = useMemo(() => [...sourceParts, ...partsFromSpec(s.spec)], [sourceParts, s.spec]);
  const [q, setQ] = useState(""); const [sort, setSort] = useState<PartSort>("source");
  const shown = useMemo(() => findParts(allParts, { q, sort }), [allParts, q, sort]);
  const setShown = (on: boolean) => { const ids = shown.map((p) => p.id); setS((x) => ({ ...x, off: on ? x.off.filter((id) => !ids.includes(id)) : [...new Set([...x.off, ...ids])] })); };
  const parts = useMemo(() => allParts.filter((p) => !s.off.includes(p.id)), [allParts, s.off]);
  const matrix = useMemo(() => compatibility(parts), [parts]);
  const viable = viableTargets(matrix);
  const target: TargetId = s.target ?? viable[0] ?? matrix.best[0] ?? "chromium";
  const clashes = useMemo(() => conflicts(parts, s.spec), [parts, s.spec]);
  const plan = useMemo(() => transplantPlan(parts, target, s.spec), [parts, target, s.spec]);
  const sch = useMemo(() => schematic(parts, target, s.spec, invs), [parts, target, s.spec, invs]);
  const bp = useMemo(() => blueprint(s.spec, parts, target, invs), [s.spec, parts, target, invs]);
  const base = slug(s.spec.name || "new-app", "new-app");

  const importDevices = async (f: File) => {
    try { const j = JSON.parse(await f.text()); const list = (Array.isArray(j) ? j : j?.devices) as SensedDevice[]; if (!Array.isArray(list) || !list.every((d) => d && typeof d.id === "string" && typeof d.kind === "string")) throw new Error("Expected a list of devices from Hardware Lab."); setScan({ at: Date.now(), devices: list.map((d) => ({ ...d, name: d.name || d.id })) }); patch({ devices: list.map((d) => d.id) }); toast.success(`Loaded ${list.length} device(s)`); }
    catch (e) { toast.error((e as Error).message); }
  };
  const saveToWorkspace = () => {
    if (!project) return toast.error("Open a project first.");
    const dir = `blueprints/${base}`;
    mutate((p) => ({ ...p, workspace: { ...p.workspace, files: { ...p.workspace.files, [`${dir}/BLUEPRINT.md`]: bp.markdown, [`${dir}/schematic.mmd`]: sch.mermaid, [`${dir}/blueprint.json`]: JSON.stringify({ spec: s.spec, target, parts, plan, schematic: { nodes: sch.nodes, edges: sch.edges } }, null, 2) } } }));
    toast.success(`Saved to ${dir}/ in the workspace`);
  };
  const loadExample = () => {
    const before = s.spec; patchSpec(EXAMPLE);
    if (before.name || before.goal || before.mustHave.some((m) => m.trim())) toast("Your spec was replaced by the example.", { duration: 15_000, action: { label: "Undo", onClick: () => patchSpec(before) } });
  };
  const buildWithAI = () => { handoffToChat(bp.prompt, "orchestrator"); nav("/chat"); };

  return (
    <div className="mx-auto max-w-7xl space-y-4 p-4 sm:p-6">
      <SectionTitle title="Frankenstein Builder" sub="Take features from analysed sites and repos, folders of code (Craft results included), your connected devices and your own spec. See where the combination can run, what clashes, and get a transplant plan, a schematic and a blueprint for a brand-new app — then hand it to AI to build."
        right={<Button variant="ghost" size="sm" onClick={loadExample}>Load an example spec</Button>} />

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader><CardTitle>1 · What you want to build</CardTitle></CardHeader>
          <CardBody className="space-y-3">
            <Field label="Name"><Input value={s.spec.name} onChange={(e) => patchSpec({ name: e.target.value })} placeholder="My new app" /></Field>
            <Field label="Goal"><Textarea rows={3} value={s.spec.goal} onChange={(e) => patchSpec({ goal: e.target.value })} placeholder="What it is for and who uses it" /></Field>
            <Field label="Must have (one per line)" hint="Each line becomes a requirement that is checked against every platform too."><Textarea rows={4} value={s.spec.mustHave.join("\n")} onChange={(e) => patchSpec({ mustHave: e.target.value.split("\n") })} placeholder={"Works offline\nTalks to my ESP32 over USB"} /></Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Avoid (comma-separated)"><Input value={s.spec.avoid.join(", ")} onChange={(e) => patchSpec({ avoid: e.target.value.split(",").map((x) => x.trim()).filter(Boolean) })} placeholder="jQuery, tracking" /></Field>
              <Field label="Language / framework" hint="Leave empty and the AI chooses."><Input value={s.spec.stack ?? ""} onChange={(e) => patchSpec({ stack: e.target.value })} placeholder="e.g. TypeScript + Svelte, Rust WASM" /></Field>
            </div>
          </CardBody>
        </Card>

        <Card>
          <CardHeader><CardTitle>2 · Take features from</CardTitle></CardHeader>
          <CardBody className="space-y-4 text-[13px]" data-testid="fusion-sources">
            <fieldset className="space-y-1.5"><legend className="mb-1 text-xs font-medium text-muted">Investigations</legend>
              {invs.length ? invs.map((i) => <label key={i.id} className="flex items-center gap-2"><Checkbox checked={s.invs.includes(i.id)} onCheckedChange={() => toggle("invs", i.id)} aria-label={`Use investigation ${i.name}`} /><span className="min-w-0 flex-1 truncate">{i.name}</span><span className="text-xs text-faint">{i.features.length} features</span></label>)
                : <p className="text-xs text-faint">None yet. <button className="text-accent hover:underline" onClick={() => nav("/analyze")}>Analyze a site or repo</button>.</p>}
            </fieldset>
            <fieldset className="space-y-1.5"><legend className="mb-1 text-xs font-medium text-muted">Folders in the workspace</legend>
              {folders.length ? folders.map((f) => <label key={f.path} className="flex items-center gap-2"><Checkbox checked={s.folders.includes(f.path)} onCheckedChange={() => toggle("folders", f.path)} aria-label={`Use folder ${f.path}`} /><span className="min-w-0 flex-1 truncate font-mono text-xs">{f.path}/</span><span className="text-xs text-faint">{f.count} files</span></label>)
                : <p className="text-xs text-faint">No folders. Craft results, cloned repos and builds appear here.</p>}
            </fieldset>
            <fieldset className="space-y-1.5"><legend className="mb-1 flex w-full items-center justify-between gap-2 text-xs font-medium text-muted"><span>Connected devices{scan ? ` · scanned ${ago(scan.at)}` : ""}</span>
              <span className="flex flex-wrap gap-1"><Button size="xs" variant="ghost" onClick={() => nav("/hardware")}>Scan in Hardware Lab</Button><label className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md px-2 text-xs text-muted hover:text-fg"><Upload className="size-3.5" />Import<input type="file" accept=".json" className="sr-only" aria-label="Import devices" onChange={(e) => { const f = e.target.files?.[0]; if (f) void importDevices(f); e.target.value = ""; }} /></label></span></legend>
              {devices.length ? devices.map((d) => <label key={d.id} className="flex items-center gap-2"><Checkbox checked={s.devices.includes(d.id)} onCheckedChange={() => toggle("devices", d.id)} aria-label={`Use device ${d.name}`} /><span className="min-w-0 flex-1 truncate">{d.name}</span><span className="text-xs text-faint">{d.kind} · {d.transport}</span></label>)
                : <p className="text-xs text-faint">No device scan yet.</p>}
            </fieldset>
          </CardBody>
        </Card>
      </div>

      {!allParts.length ? <Card><EmptyState icon={<Combine className="size-5" />} title="Nothing to combine yet" body="Write what you want (must-haves become parts), or tick investigations, folders or devices above." /></Card> : <>
        <Card>
          <CardHeader><CardTitle>3 · Parts and where they can run</CardTitle><span className="text-xs text-muted">{parts.length} of {allParts.length} parts selected</span></CardHeader>
          <div className="flex flex-wrap items-center gap-2 border-b border-line p-3">
            <Input className="min-w-40 flex-1" aria-label="Search parts" placeholder="Search parts, sources or needs…" value={q} onChange={(e) => setQ(e.target.value)} />
            <div className="w-48"><Select label="Sort parts" value={sort} onValueChange={(v) => setSort(v as PartSort)} options={[{ value: "source", label: "By source" }, { value: "name", label: "By name" }, { value: "hardest", label: "Hardest to run first" }]} /></div>
            <Button size="sm" variant="ghost" disabled={!shown.length} onClick={() => setShown(true)}>Select {q.trim() ? "shown" : "all"}</Button>
            <Button size="sm" variant="ghost" disabled={!shown.length} onClick={() => setShown(false)}>Clear {q.trim() ? "shown" : "all"}</Button>
            {q.trim() && <span className="text-xs text-muted" role="status">{shown.length ? `${shown.length} of ${allParts.length} parts match` : "No part matches."}</span>}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[900px] text-[13px]" data-testid="fusion-matrix">
              <caption className="sr-only">Compatibility of each part with each target platform</caption>
              <thead><tr className="border-b border-line text-left text-xs text-muted"><th className="px-3 py-2 font-medium">Part</th>{matrix.targets.map((t) => <th key={t} scope="col" className="px-2 py-2 font-medium" title={TARGETS.find((x) => x.id === t)!.hint}>{TARGETS.find((x) => x.id === t)!.label}</th>)}</tr></thead>
              <tbody>
                {shown.map((p) => { const on = !s.off.includes(p.id); const row = matrix.rows.find((r) => r.part.id === p.id); return (
                  <tr key={p.id} className={cn("border-b border-line align-top", !on && "opacity-50")}>
                    <th scope="row" className="px-3 py-2 text-left font-normal"><label className="flex items-start gap-2"><Checkbox className="mt-0.5" checked={on} onCheckedChange={() => toggle("off", p.id)} aria-label={`Include ${p.name}`} /><span className="min-w-0"><span className="block font-medium text-fg">{p.name}</span><span className="block text-xs text-faint">{p.kind} · {p.source.label}{p.frameworks.length ? ` · ${p.frameworks.join(", ")}` : ""}</span>
                      <span className="mt-1 flex flex-wrap gap-1">{p.needs.map((n) => <Badge key={n.anyOf.join("|")} tone="neutral" title={n.why}>{n.anyOf.map((c) => capability(c).label).join(" or ")}</Badge>)}</span></span></label></th>
                    {matrix.targets.map((t) => { const c = row?.cells[t]; if (!c) return <td key={t} className="px-2 py-2 text-xs text-faint">—</td>; const L = LEVEL[c.level]; return (
                      <td key={t} className="px-2 py-2" title={c.blockers.map((b) => `${capability(b.via).label}: ${capability(b.via).note}`).join("\n") || "Everything it needs is available"}>
                        <span className={cn("inline-flex items-center gap-1 text-xs font-medium", L.tone)}>{L.icon}<span className="text-fg">{L.label}</span></span>
                        {c.blockers.length > 0 && <span className="mt-0.5 block text-[11px] text-faint">{[...new Set(c.blockers.map((b) => capability(b.via).label))].join(", ")}</span>}
                      </td>); })}
                  </tr>); })}
              </tbody>
              <tfoot><tr className="text-xs"><th scope="row" className="px-3 py-2 text-left font-medium text-muted">Fully supported</th>{matrix.targets.map((t) => <td key={t} className="px-2 py-2 font-mono text-fg" data-testid={`fusion-score-${t}`}>{matrix.summary[t].yes}/{parts.length}</td>)}</tr></tfoot>
            </table>
          </div>
          <CardBody className="flex flex-wrap items-center gap-3 border-t border-line text-[13px]">
            <span className="text-muted" data-testid="fusion-viable">{!parts.length ? "No part is selected: tick at least one above." : viable.length ? <>Every part can run on: <span className="font-medium text-fg">{viable.map((v) => TARGETS.find((x) => x.id === v)!.label).join(", ")}</span></> : "No single target runs every part as it is: the plan adds adapters."}</span>
            <div className="ml-auto w-64"><Select label="Build for" value={target} onValueChange={(v) => patch({ target: v as TargetId })} options={TARGETS.map((t) => ({ value: t.id, label: t.label, hint: `${matrix.summary[t.id]?.yes ?? 0}/${parts.length}` }))} /></div>
          </CardBody>
        </Card>

        {parts.length > 0 && <>
        {clashes.length > 0 && <Card><CardHeader><CardTitle>Clashes</CardTitle></CardHeader><CardBody><ul className="space-y-2 text-[13px]" data-testid="fusion-clashes">{clashes.map((c, i) => <li key={i} className="flex gap-2"><CircleAlert className="mt-0.5 size-4 shrink-0 text-warn" aria-hidden /><span><span className="font-medium">{c.kind === "framework" ? "Frameworks" : c.kind === "duplicate" ? "Same feature twice" : "Your spec"}:</span> {c.message} <span className="text-muted">{c.resolution}</span></span></li>)}</ul></CardBody></Card>}

        <div className="grid gap-4 xl:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
          <Card><CardHeader><CardTitle>4 · Schematic</CardTitle><span className="text-xs text-muted">for {TARGETS.find((x) => x.id === target)!.label}</span></CardHeader><SchematicView s={sch} /></Card>
          <Card><CardHeader><CardTitle>5 · Transplant plan</CardTitle></CardHeader><CardBody><ol className="space-y-2 text-[13px]" data-testid="fusion-plan">{plan.map((p) => <li key={p.order} className="flex gap-2"><span className="w-5 shrink-0 text-right font-mono text-xs text-faint">{p.order}</span><span><span className="font-medium">{p.title}</span> <Badge tone={p.kind === "adapter" ? "warn" : "neutral"}>{p.kind}</Badge><span className="mt-0.5 block text-xs text-muted">{p.detail}</span></span></li>)}</ol></CardBody></Card>
        </div>

        <Card>
          <CardHeader><CardTitle>6 · Blueprint</CardTitle>
            <div className="flex flex-wrap gap-1.5">
              <ExportMenu what="the blueprint" options={[
                { label: "Markdown", hint: "goal, parts, matrix, plan, schematic, checks", build: () => ({ name: `${base}-blueprint.md`, data: bp.markdown, type: "text/markdown" }) },
                { label: "Schematic (Mermaid)", hint: "paste into any Mermaid renderer", build: () => ({ name: `${base}-schematic.mmd`, data: sch.mermaid, type: "text/plain" }) },
                { label: "JSON", hint: "spec, parts, plan and the graph", build: () => ({ name: `${base}-blueprint.json`, data: JSON.stringify({ spec: s.spec, target, parts, matrix: matrix.rows.map((r) => ({ part: r.part.id, cells: r.cells })), plan, schematic: { nodes: sch.nodes, edges: sch.edges } }, null, 2), type: "application/json" }) },
              ]} />
              <Button size="sm" variant="secondary" icon={<FolderPlus className="size-4" />} onClick={saveToWorkspace}>Save to workspace</Button>
              <Button size="sm" variant="primary" icon={<Bot className="size-4" />} onClick={buildWithAI} disabled={!parts.length}>Build it with AI</Button>
            </div>
          </CardHeader>
          <pre className="max-h-[28rem] overflow-auto whitespace-pre-wrap border-t border-line p-4 font-mono text-xs text-muted" data-testid="fusion-blueprint">{bp.markdown}</pre>
        </Card>
        </>}
      </>}
    </div>
  );
}

/** Three columns (the app, its parts, what they use) drawn in theme tokens; an edge that needs an adapter is dashed and labelled. */
function SchematicView({ s }: { s: Schematic }) {
  const cols = { app: s.nodes.filter((n) => n.type === "app"), mid: s.nodes.filter((n) => n.type === "part" || n.type === "device"), right: s.nodes.filter((n) => n.type === "capability" || n.type === "service") };
  const W = 760, NW = 210, NH = 30, GAP = 12, X = [10, 275, 540];
  const H = Math.max(cols.mid.length, cols.right.length, 1) * (NH + GAP) + 20;
  const pos = new Map<string, { x: number; y: number }>();
  const place = (list: typeof s.nodes, x: number) => { const top = (H - list.length * (NH + GAP)) / 2; list.forEach((n, i) => pos.set(n.id, { x, y: top + i * (NH + GAP) })); };
  place(cols.app, X[0]!); place(cols.mid, X[1]!); place(cols.right, X[2]!);
  const clip = (t: string) => (t.length > 30 ? `${t.slice(0, 29)}…` : t);
  return (
    <div className="overflow-x-auto border-t border-line p-3">
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full min-w-[640px]" role="img" aria-label={`Schematic: ${s.nodes.length} blocks, ${s.edges.length} links`} data-testid="fusion-schematic">
        {s.edges.map((e, i) => { const a = pos.get(e.from), b = pos.get(e.to); if (!a || !b) return null; const x1 = a.x + NW, y1 = a.y + NH / 2, x2 = b.x, y2 = b.y + NH / 2, mx = (x1 + x2) / 2; return (
          <path key={i} d={`M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`} fill="none" strokeWidth={e.status === "no" ? 1.5 : 1} strokeDasharray={e.status === "no" ? "5 4" : undefined} style={{ stroke: e.status === "no" ? "var(--bad)" : e.status === "partial" ? "var(--warn)" : "var(--line-strong)" }}><title>{e.label}</title></path>); })}
        {s.nodes.map((n) => { const p = pos.get(n.id); if (!p) return null; return (
          <g key={n.id} transform={`translate(${p.x},${p.y})`}>
            <rect width={NW} height={NH} rx={n.type === "capability" ? 15 : 6} strokeWidth={n.type === "app" ? 2 : 1} style={{ fill: n.type === "app" ? "var(--accent-soft, var(--overlay))" : "var(--surface)", stroke: n.type === "app" ? "var(--accent)" : "var(--line-strong)" }} strokeDasharray={n.type === "service" ? "3 3" : undefined} />
            <text x={10} y={NH / 2 + 4} fontSize={12} style={{ fill: "var(--fg)" }}>{clip(n.label)}<title>{n.label}</title></text>
          </g>); })}
      </svg>
      <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-faint"><span>Rounded: what a part uses</span><span>Dashed box: an outside service</span><span className="flex items-center gap-1"><svg width="22" height="6" aria-hidden><line x1="0" y1="3" x2="22" y2="3" strokeWidth="1.5" strokeDasharray="5 4" style={{ stroke: "var(--bad)" }} /></svg>needs an adapter on this target</span></p>
    </div>
  );
}
