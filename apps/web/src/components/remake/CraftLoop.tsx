import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import { Download, ExternalLink, Hammer, Loader2, Square } from "lucide-react";
import { buildPage, MAX_CRAFT_ROUNDS, slugify, type CraftEvent, type CraftFiles, type Likeness } from "@omniforge/core";
import { useApp } from "@/lib/store";
import { useKept } from "@/lib/kept";
import { exportFolder, saveExport } from "@/lib/exportWork";
import { craftAnythingStatus, runCraft, runCraftAnything, type CraftAnythingStatus, type Study } from "@/lib/craft";
import { Badge, Button, Card, CardBody, CardHeader, CardTitle, Field, Input, Segmented, Textarea } from "@/components/ui/primitives";
import { Select } from "@/components/ui/overlay";
import { useAuthorization } from "@/components/domain/Omnibox";

type Engine = "app" | "desktop";
interface RoundRow { round: number; likeness?: Likeness; files?: string[]; text?: string }
const CHECK = /^\[Check (\d+)\]\s*(?:(\d+(?:\.\d+)?)% alike)?\s*(?:—\s*)?(.*)$/;

/** One row per round: the overall score as a thin bar plus the part scores (one series, so no legend; values in text colour). */
function ScoreBar({ value, best }: { value: number; best?: boolean }) {
  return <div className="flex items-center gap-2"><div className="h-2 w-24 overflow-hidden rounded-full bg-line" role="img" aria-label={`${value}% alike`}><div className={best ? "h-full rounded-full bg-accent" : "h-full rounded-full bg-fg/40"} style={{ width: `${Math.max(2, value)}%` }} /></div><span className="tabular-nums text-fg">{value}%</span>{best && <Badge tone="ok">best</Badge>}</div>;
}

/** The loop in progress; outside the component (like its rounds, in lib/kept) so leaving the page neither hides nor orphans it. */
let craftAbort: AbortController | null = null;

export function CraftLoop({ defaultUrl }: { defaultUrl?: string }) {
  const nav = useNavigate();
  const { bridge, models } = useApp();
  const { guard, dialog } = useAuthorization();
  const [engine, setEngine] = useKept<Engine>("craft:engine", "app");
  const [url, setUrl] = useKept("craft:url", defaultUrl ?? ""); const [offered, setOffered] = useKept("craft:offered", defaultUrl ?? "");
  useEffect(() => { if (defaultUrl && defaultUrl !== offered) { setOffered(defaultUrl); setUrl(defaultUrl); } }, [defaultUrl, offered, setOffered, setUrl]);
  const [request, setRequest] = useKept("craft:request", "Recreate this page faithfully as a single index.html with its own CSS (no external libraries).");
  const [rounds, setRounds] = useKept("craft:rounds", 2); const [target, setTarget] = useKept("craft:target", 92);
  const [mode, setMode] = useKept<"clean-room" | "deep">("craft:mode", "clean-room");
  const [rows, setRows] = useKept<RoundRow[]>("craft:rows", []); const [phase, setPhase] = useKept("craft:phase", ""); const [study, setStudy] = useKept<Study | null>("craft:study", null);
  const [result, setResult] = useKept<{ best: number; score: number; reason: string; folder: string; files?: CraftFiles } | null>("craft:result", null);
  const [running, setRunning] = useKept("craft:running", false);
  const [ca, setCa] = useState<CraftAnythingStatus | null>(null); const [lines, setLines] = useKept<string[]>("craft:lines", []);
  useEffect(() => { if (engine === "desktop" && bridge && !ca) craftAnythingStatus(true).then(setCa).catch((e) => toast.error((e as Error).message)); }, [engine, bridge, ca]);

  const bestRound = useMemo(() => rows.reduce<RoundRow | null>((b, r) => (r.likeness && (!b?.likeness || r.likeness.score > b.likeness.score) ? r : b), null), [rows]);
  const latest = [...rows].reverse().find((r) => r.likeness);
  const deskChecks = useMemo(() => lines.flatMap((l) => { const m = CHECK.exec(l); return m ? [{ round: Number(m[1]), score: m[2] ? Number(m[2]) : undefined, note: m[3]! }] : []; }), [lines]);
  const preview = useMemo(() => { if (!result?.files) return ""; const p = buildPage(result.files); return p.html.includes("</head>") ? p.html.replace("</head>", `<style>${p.css.join("\n")}</style></head>`) : `<style>${p.css.join("\n")}</style>${p.html}`; }, [result]);

  const norm = () => { let u = url.trim(); if (!/^https?:\/\//i.test(u)) u = `https://${u}`; try { return new URL(u).href; } catch { return null; } };
  const onEvent = (e: CraftEvent | { type: "text"; round: number; text: string } | { type: "studied"; study: Study }) => {
    if (e.type === "studied") { setStudy(e.study); setPhase("Studied the original"); }
    else if (e.type === "build") { setPhase(e.round === 1 ? "Building round 1" : `Refining: round ${e.round}`); setRows((r) => [...r.filter((x) => x.round !== e.round), { round: e.round }]); }
    else if (e.type === "text") setRows((r) => r.map((x) => (x.round === e.round ? { ...x, text: e.text } : x)));
    else if (e.type === "built") setRows((r) => r.map((x) => (x.round === e.round ? { ...x, files: e.files } : x)));
    else if (e.type === "check") { setPhase(`Checked round ${e.round}: ${e.likeness.score}% alike`); setRows((r) => r.map((x) => (x.round === e.round ? { ...x, likeness: e.likeness } : x))); }
  };
  const startApp = () => {
    const u = norm(); if (!u) { toast.error("Enter a website URL"); return; }
    guard(async () => {
      const ctrl = new AbortController(); craftAbort = ctrl; setRunning(true); setRows([]); setResult(null); setStudy(null); setPhase("Studying the original");
      const folder = `craft/${slugify(new URL(u).host.replace(/[.:]/g, "-"))}-${Date.now().toString(36).slice(-4)}`;
      try {
        const r = await runCraft({ url: u, request, rounds, target, folder, onEvent, signal: ctrl.signal });
        if (r.best) setResult({ best: r.best.round, score: r.best.score, reason: r.stoppedBecause, folder, files: r.best.files }); // nothing finished: no folder to open
        const why = { target: "reached the target", rounds: "used every round", "no-progress": "stopped improving", aborted: "stopped", failed: `failed: ${r.error ?? ""}` }[r.stoppedBecause];
        (r.stoppedBecause === "failed" ? toast.error : toast.success)(`Craft loop ${why}. ${r.best ? `Best: round ${r.best.round}, ${r.best.score}% alike.` : "No round finished."}`);
      } catch (e) { if ((e as Error).name !== "AbortError") toast.error((e as Error).message); }
      finally { setRunning(false); craftAbort = null; setPhase((p) => (p.startsWith("Checked") || p.startsWith("Studied") ? p : "")); }
    });
  };
  const startDesktop = () => {
    const u = url.trim() ? norm() : "-"; if (!u) { toast.error("Enter a website URL, or leave it empty to build from the request alone"); return; }
    guard(async () => {
      const ctrl = new AbortController(); craftAbort = ctrl; setRunning(true); setLines([]);
      try { const end = await runCraftAnything({ target: u, request, rounds, mode, onLine: (l) => setLines((x) => [...x.slice(-2000), l]), signal: ctrl.signal }); (end.state === "done" ? toast.success : toast.warning)(`Craft Anything ${end.state}${end.code ? ` (exit ${end.code})` : ""}.`); }
      catch (e) { if ((e as Error).name !== "AbortError") toast.error((e as Error).message); }
      finally { setRunning(false); craftAbort = null; }
    });
  };

  return (
    <Card data-testid="craft-loop">
      {dialog}
      <CardHeader><CardTitle>Craft loop · study → build → check → refine</CardTitle>{running && <Badge tone="info" dot>{phase || "Working"}</Badge>}</CardHeader>
      <CardBody className="space-y-4">
        <p className="text-[13px] text-muted">The workflow <a className="underline" href="https://github.com/storytold/craft-anything" target="_blank" rel="noreferrer">Craft Anything</a> made popular: the original is studied, a model builds it, the build is scored for likeness against the original, and the differences go back for another round (up to {MAX_CRAFT_ROUNDS}). The best round is kept; every round is in History.</p>
        <Segmented size="sm" value={engine} onChange={setEngine} options={[{ value: "app", label: "In this app (any model)" }, { value: "desktop", label: "Craft Anything (desktop)" }]} />
        <div className="grid gap-3 sm:grid-cols-[1fr_auto_auto]">
          <Field label="Original page"><Input aria-label="Craft original URL" placeholder="https://example.com" value={url} onChange={(e) => setUrl(e.target.value)} /></Field>
          <Field label="Refine rounds"><Select label="Refine rounds" value={String(rounds)} onValueChange={(v) => setRounds(Number(v))} options={Array.from({ length: MAX_CRAFT_ROUNDS + 1 }, (_, i) => ({ value: String(i), label: String(i) }))} /></Field>
          {engine === "app" ? <Field label="Stop at (% alike)"><Input aria-label="Target likeness" type="number" min={50} max={100} value={target} onChange={(e) => setTarget(Math.max(50, Math.min(100, Number(e.target.value) || 92)))} className="w-24" /></Field>
            : <Field label="Mode"><Select label="Craft Anything mode" value={mode} onValueChange={(v) => setMode(v as "clean-room" | "deep")} options={[{ value: "clean-room", label: "Clean room", hint: "describe, then build from the description" }, { value: "deep", label: "Deep", hint: "for your own apps" }]} /></Field>}
        </div>
        <Field label="What to make"><Textarea aria-label="Craft request" rows={2} value={request} onChange={(e) => setRequest(e.target.value)} /></Field>
        <div className="flex flex-wrap items-center gap-2">
          {running ? <Button variant="danger" icon={<Square className="size-4" />} onClick={() => craftAbort?.abort()}>Stop</Button>
            : engine === "app" ? <Button variant="primary" icon={<Hammer className="size-4" />} disabled={!models.length || !url.trim()} onClick={startApp}>Run craft loop</Button>
              : <Button variant="primary" icon={<Hammer className="size-4" />} disabled={!bridge || ca?.status !== "available"} onClick={startDesktop}>Run with Craft Anything</Button>}
          {engine === "app" && !models.length && <span className="text-xs text-muted">Connect an AI model first (AI Studio → Providers, or a local model).</span>}
          {result && <Button variant="soft" size="sm" icon={<ExternalLink className="size-3.5" />} onClick={() => { const path = `${result.folder}/index.html`; useApp.getState().mutate((p) => ({ ...p, workspace: { ...p.workspace, open: p.workspace.open.includes(path) ? p.workspace.open : [...p.workspace.open, path], active: path } })); nav("/workspace"); }}>Open {result.folder}</Button>}
          {result && <Button variant="ghost" size="sm" onClick={() => nav("/history")}>Every round in History</Button>}
          {result && <Button variant="ghost" size="sm" icon={<Download className="size-3.5" />} onClick={() => { try { const f = saveExport(exportFolder(useApp.getState().project?.workspace.files ?? {}, result.folder)); toast.success(`Exported ${f.name}`); } catch (e) { toast.error((e as Error).message); } }}>Download result</Button>}
        </div>

        {engine === "desktop" && (!bridge ? <p className="text-[13px] text-muted">Craft Anything runs on your computer: open OmniForge's desktop app (it starts the real <code>craft-anything-cli</code> you installed, with your coding agent's own sign-in).</p>
          : !ca ? <p className="flex items-center gap-2 text-xs text-muted"><Loader2 className="size-3.5 animate-spin" />Looking for Craft Anything…</p>
            : ca.status !== "available" ? <div className="space-y-1 text-[13px]" data-testid="craft-install"><p>{ca.detail ?? "Craft Anything is not ready."}</p><ol className="list-decimal space-y-0.5 pl-5 text-muted">{ca.install.steps.map((s) => <li key={s}>{s}</li>)}</ol><a className="text-xs underline" href={ca.install.url} target="_blank" rel="noreferrer">Craft Anything releases</a></div>
              : <p className="text-xs text-muted">Craft Anything {ca.version} at <code>{ca.path}</code>. Runs are unattended: its questions get the first choice and anything that needs approval is refused.</p>)}

        {study && <p className="text-xs text-muted" data-testid="craft-study">Studied {study.url}: {study.fingerprint.headings.length} headings, {study.fingerprint.skeleton.length} sections, {study.fingerprint.nav.length} links in navigation, {study.css.length} stylesheet(s){study.skipped.length ? ` (${study.skipped.length} could not be fetched)` : ""}.</p>}

        {rows.length > 0 && <div className="overflow-x-auto"><table className="w-full text-left text-[12px]" data-testid="craft-rounds">
          <thead className="text-muted"><tr><th className="py-1 pr-3 font-medium">Round</th><th className="py-1 pr-3 font-medium">Likeness</th>{latest?.likeness?.parts.map((p) => <th key={p.id} className="py-1 pr-3 font-medium">{p.label}</th>)}</tr></thead>
          <tbody>{rows.map((r) => <tr key={r.round} className="border-t border-line">
            <td className="py-1.5 pr-3 tabular-nums">{r.round}</td>
            <td className="py-1.5 pr-3">{r.likeness ? <ScoreBar value={r.likeness.score} best={bestRound?.round === r.round} /> : !running ? <span className="text-muted">not finished</span> : <span className="flex items-center gap-1 text-muted"><Loader2 className="size-3 animate-spin" />{r.files ? "checking" : `writing${r.text ? ` (${Math.round(r.text.length / 1000)}k chars)` : ""}`}</span>}</td>
            {latest?.likeness?.parts.map((p) => <td key={p.id} className="py-1.5 pr-3 tabular-nums text-fg">{r.likeness?.parts.find((x) => x.id === p.id)?.score ?? "–"}</td>)}
          </tr>)}</tbody>
        </table></div>}
        {latest?.likeness && <details className="text-[12px]" data-testid="craft-missing"><summary className="cursor-pointer text-muted">What round {latest.round} still misses</summary>
          <ul className="mt-1 space-y-0.5 pl-4">
            {(["headings", "sections", "nav", "words", "colours", "fonts"] as const).filter((k) => latest.likeness!.missing[k].length).map((k) => <li key={k}><span className="text-muted">{k}:</span> {latest.likeness!.missing[k].slice(0, 12).join(", ")}</li>)}
            {latest.likeness.limits.map((l) => <li key={l} className="text-muted">{l}</li>)}
          </ul></details>}
        {preview && <div className="space-y-1"><p className="text-xs text-muted">Kept round {result!.best} ({result!.score}% alike). Likeness is measured from HTML and CSS (text, headings, section order, navigation, colours, fonts, controls, media), not pixels.</p><iframe title="Craft result preview" sandbox="allow-scripts" srcDoc={preview} className="h-80 w-full rounded-lg border border-line bg-white" /></div>}

        {engine === "desktop" && lines.length > 0 && <div className="space-y-2" data-testid="craft-anything-output">
          {deskChecks.length > 0 && <div className="flex flex-wrap gap-2">{deskChecks.map((c) => <Badge key={c.round} tone={c.score !== undefined && c.score >= 85 ? "ok" : "neutral"}>Check {c.round}: {c.score !== undefined ? `${c.score}% alike` : c.note}</Badge>)}</div>}
          <pre className="max-h-64 overflow-auto rounded-lg bg-elevated p-2 text-[11px]">{lines.slice(-400).join("\n")}</pre>
        </div>}
      </CardBody>
    </Card>
  );
}
