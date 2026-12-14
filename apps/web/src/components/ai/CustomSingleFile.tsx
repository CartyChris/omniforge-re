import { useEffect, useMemo, useState } from "react";
import { BookMarked, FileText, Link2, Loader2, Plus, StickyNote, Trash2, Wand2, X } from "lucide-react";
import {
  SINGLE_FILE_FRAMEWORKS, SINGLE_FILE_LANGUAGES, packContext, recommendSingleFileStack, singleFileBrief, singleFileStackFor, stackById,
  type SingleFileReference,
} from "@omniforge/core";
import { usePacks } from "@/lib/packs";
import { cn } from "@/lib/utils";
import { Badge, Button, Input, Textarea } from "@/components/ui/primitives";

/** What a custom single-file choice adds to a plan: the preset to plan with and the brief for the tasks. */
export interface CustomSingleFileValue { stackId: string; brief: string }
interface Ref extends SingleFileReference { status?: "loading" | "ok" | "failed" }

const REPO = /^(?:https?:\/\/github\.com\/)?([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i;
const MAX_TEXT = 20_000;

/** Read a URL as text when the site allows cross-origin reads (most do not); HTML is reduced to its visible text. */
async function readUrl(url: string): Promise<{ text?: string; note?: string }> {
  if (!/^https:\/\//i.test(url)) return { note: "only https links can be read from the app" };
  try {
    const r = await fetch(url, { credentials: "omit", signal: AbortSignal.timeout(15_000) });
    if (!r.ok) return { note: `the site answered HTTP ${r.status}` };
    const body = await r.text();
    const text = /html/i.test(r.headers.get("content-type") ?? "") ? new DOMParser().parseFromString(body, "text/html").body?.textContent ?? "" : body;
    return text.trim() ? { text: text.replace(/\n{3,}/g, "\n\n").trim().slice(0, MAX_TEXT) } : { note: "the page had no readable text" };
  } catch { return { note: "the site does not allow cross-origin reads from the browser, or it is unreachable" }; }
}

/**
 * "Custom single file": pick or type languages and frameworks (or let the AI choose), paste or attach examples, and add references —
 * GitHub repositories (built into framework reference packs), links (read when the site allows it, otherwise passed on as links with
 * a note) and free notes. Emits the preset to plan with and the brief for the plan's tasks.
 */
export function CustomSingleFile({ goal, onChange }: { goal: string; onChange: (v: CustomSingleFileValue) => void }) {
  const packs = usePacks();
  const [languages, setLanguages] = useState<string[]>([]); const [frameworks, setFrameworks] = useState<string[]>([]);
  const [other, setOther] = useState("");
  const [examples, setExamples] = useState<{ name: string; text: string }[]>([]); const [paste, setPaste] = useState("");
  const [refs, setRefs] = useState<Ref[]>([]); const [refInput, setRefInput] = useState("");
  const extra = useMemo(() => other.split(",").map((s) => s.trim()).filter(Boolean), [other]);
  const chosenLangs = [...languages, ...extra.filter((x) => /^(?:rust|zig|c|c\+\+|go|typescript|javascript|wat|glsl|wgsl|assemblyscript)\b/i.test(x))];
  const chosenFw = [...frameworks, ...extra.filter((x) => !chosenLangs.includes(x))];
  const aiChooses = chosenLangs.length + chosenFw.length === 0;
  const rec = useMemo(() => recommendSingleFileStack(goal), [goal]);

  const repoKey = refs.filter((r) => r.kind === "repo" && r.status === "ok").map((r) => r.value.toLowerCase()).join("|");
  const repoPacks = useMemo(() => packs.packs.filter((p) => repoKey.split("|").includes(p.id)), [packs.packs, repoKey]);
  const value = useMemo<CustomSingleFileValue>(() => {
    const brief = singleFileBrief({ goal, languages: chosenLangs, frameworks: chosenFw, examples, references: refs.filter((r) => r.status !== "loading").map((r) => (r.kind === "repo" && r.status === "failed" ? { kind: "url" as const, value: `https://github.com/${r.value}`, note: r.note } : r)) });
    const pack = repoPacks.length ? `\n\n${packContext(repoPacks, `${goal} ${[...chosenLangs, ...chosenFw].join(" ")}`, { budget: 8_000 }).text}` : "";
    return { stackId: singleFileStackFor({ languages: chosenLangs, frameworks: chosenFw }), brief: brief + pack };
  }, [goal, chosenLangs.join("|"), chosenFw.join("|"), examples, refs, repoPacks]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { onChange(value); }, [value]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = (list: string[], set: (v: string[]) => void, x: string) => set(list.includes(x) ? list.filter((y) => y !== x) : [...list, x]);
  const addRef = async () => {
    const v = refInput.trim(); if (!v) return; setRefInput("");
    const repo = REPO.exec(v)?.[1];
    if (repo && (!/^https?:/i.test(v) || /github\.com/i.test(v))) {
      setRefs((r) => [...r, { kind: "repo", value: repo, status: "loading" }]);
      try { await packs.add(repo); setRefs((r) => r.map((x) => (x.kind === "repo" && x.value === repo ? { ...x, status: "ok" } : x))); }
      catch (e) { setRefs((r) => r.map((x) => (x.kind === "repo" && x.value === repo ? { ...x, status: "failed", note: `the repository could not be read: ${(e as Error).message}` } : x))); }
      return;
    }
    if (/^https?:\/\//i.test(v)) {
      setRefs((r) => [...r, { kind: "url", value: v, status: "loading" }]);
      const got = await readUrl(v);
      setRefs((r) => r.map((x) => (x.kind === "url" && x.value === v ? { ...x, ...got, status: got.text ? "ok" : "failed" } : x)));
      return;
    }
    setRefs((r) => [...r, { kind: "note", value: v, status: "ok" }]);
  };
  const preset = stackById(value.stackId);

  return (
    <section className="space-y-4 rounded-xl border border-line p-3" aria-label="Custom single file" data-testid="custom-single-file">
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-[13px] font-semibold">Languages and frameworks</h4>
          <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={aiChooses} onChange={(e) => { if (e.target.checked) { setLanguages([]); setFrameworks([]); setOther(""); } }} disabled={aiChooses} />Let the AI choose</label>
        </div>
        <div className="flex flex-wrap gap-1" role="group" aria-label="Languages">{SINGLE_FILE_LANGUAGES.map((l) => <Button key={l} size="xs" variant={languages.includes(l) ? "soft" : "ghost"} aria-pressed={languages.includes(l)} onClick={() => toggle(languages, setLanguages, l)}>{l}</Button>)}</div>
        <div className="flex flex-wrap gap-1" role="group" aria-label="Frameworks and APIs">{SINGLE_FILE_FRAMEWORKS.map((f) => <Button key={f} size="xs" variant={frameworks.includes(f) ? "soft" : "ghost"} aria-pressed={frameworks.includes(f)} onClick={() => toggle(frameworks, setFrameworks, f)}>{f}</Button>)}</div>
        <label className="block space-y-1"><span className="text-xs text-muted">Other languages or frameworks (comma-separated)</span><Input value={other} onChange={(e) => setOther(e.target.value)} placeholder="e.g. Matter.js, Tone.js" /></label>
        <p className="text-xs text-muted" data-testid="custom-stack-summary">{aiChooses
          ? <><Wand2 className="mr-1 inline size-3.5" aria-hidden="true" />Nothing picked: the AI chooses the stack that fits one HTML file and justifies it in one line. Likely pick for this goal: <b>{rec.stack}</b> — {rec.reason}.</>
          : <>Plans with <b>{preset.label}</b>{value.stackId === "single-custom" ? " plus your choices" : ""}. {preset.preview.note}</>}</p>
      </div>

      <div className="space-y-2">
        <h4 className="text-[13px] font-semibold">Examples to follow</h4>
        <Textarea rows={3} aria-label="Paste an example" value={paste} onChange={(e) => setPaste(e.target.value)} placeholder="Paste code or a page whose structure or style the result should follow" className="font-mono text-xs" />
        <div className="flex flex-wrap items-center gap-2">
          <Button size="xs" variant="secondary" icon={<Plus className="size-3.5" />} disabled={!paste.trim()} onClick={() => { setExamples((x) => [...x, { name: `pasted example ${x.length + 1}`, text: paste }]); setPaste(""); }}>Add example</Button>
          <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-muted hover:text-fg"><FileText className="size-3.5" aria-hidden="true" />Attach example files<input type="file" multiple hidden aria-label="Attach example files" onChange={async (e) => {
            const list = [...(e.target.files ?? [])]; e.target.value = "";
            const read = await Promise.all(list.filter((f) => f.size <= 2_000_000).map(async (f) => ({ name: f.name, text: (await f.text()).slice(0, MAX_TEXT) })));
            setExamples((x) => [...x, ...read.filter((r) => r.text.trim() && !r.text.includes("\u0000"))]);
          }} /></label>
        </div>
        {examples.length > 0 && <ul className="flex flex-wrap gap-1.5" aria-label="Examples">{examples.map((x, i) => <li key={i}><Badge>{x.name} · {x.text.length.toLocaleString()} chars</Badge><Button size="icon-sm" variant="ghost" aria-label={`Remove ${x.name}`} onClick={() => setExamples((l) => l.filter((_, j) => j !== i))}><X className="size-3" /></Button></li>)}</ul>}
      </div>

      <div className="space-y-2">
        <h4 className="text-[13px] font-semibold">References</h4>
        <div className="flex gap-2"><Input aria-label="Add a reference" value={refInput} onChange={(e) => setRefInput(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void addRef(); } }} placeholder="owner/repo, a GitHub or research link, or a note" spellCheck={false} /><Button variant="secondary" icon={<Plus className="size-4" />} disabled={!refInput.trim()} onClick={() => void addRef()}>Add</Button></div>
        <p className="text-[11px] text-faint">GitHub repositories become framework reference packs (README, manifest and API passages). Links are read when the site allows cross-origin reads; otherwise the AI gets the link with a note saying it was not read.</p>
        {refs.length > 0 && <ul className="divide-y divide-line rounded-lg border border-line" aria-label="References">{refs.map((r, i) => <li key={i} className="flex items-start gap-2 px-2.5 py-1.5 text-xs">
          {r.kind === "repo" ? <BookMarked className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" /> : r.kind === "url" ? <Link2 className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" /> : <StickyNote className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />}
          <div className="min-w-0 flex-1"><div className="truncate font-medium">{r.value}</div><div className={cn("text-faint", r.status === "failed" && "text-warn")}>{r.status === "loading" ? <span className="inline-flex items-center gap-1"><Loader2 className="size-3 animate-spin" />Reading…</span> : r.kind === "repo" ? (r.status === "ok" ? "Reference pack attached" : `Passed on as a link: ${r.note}`) : r.kind === "url" ? (r.status === "ok" ? `Read (${r.text!.length.toLocaleString()} chars)` : `Not read — passed on as a link: ${r.note}`) : "Note"}</div></div>
          <Button size="icon-sm" variant="ghost" aria-label={`Remove ${r.value}`} onClick={() => setRefs((l) => l.filter((_, j) => j !== i))}><Trash2 className="size-3.5" /></Button>
        </li>)}</ul>}
      </div>

      <details className="text-xs"><summary className="cursor-pointer text-muted">Show the brief sent to the AI</summary><pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap rounded-lg bg-bg p-2 font-mono text-[11px]" data-testid="custom-brief">{value.brief}</pre></details>
    </section>
  );
}
