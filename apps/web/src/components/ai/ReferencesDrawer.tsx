import { useState } from "react";
import { toast } from "sonner";
import { BookMarked, FileText, FolderGit2, Globe, Loader2, Package, Pin, ScanSearch, Trash2, Type, X } from "lucide-react";
import { referenceChars, type Investigation, type Reference } from "@omniforge/core";
import { useApp } from "@/lib/store";
import { addRefs, githubReference, investigationRef, pastedReference, patchScope, removeRef, urlReference, useMissionStore, useScope, workspaceReference } from "@/lib/mission";
import { Badge, Button, Input, Segmented, Textarea } from "@/components/ui/primitives";
import { Dialog, DialogContent, DialogTrigger, Select, Switch } from "@/components/ui/overlay";

type Source = "text" | "url" | "github" | "file" | "investigation";
const ICON: Record<Reference["kind"], React.ReactNode> = { text: <Type className="size-3.5" />, url: <Globe className="size-3.5" />, github: <FolderGit2 className="size-3.5" />, file: <FileText className="size-3.5" />, investigation: <ScanSearch className="size-3.5" /> };
const kb = (n: number) => (n < 1000 ? `${n} chars` : `${Math.round(n / 1000)}k chars`);

/** Pinned references for a scope: add from pasted text, URLs, GitHub, workspace files or investigations; cite/verify toggles; packs. */
export function ReferencesDrawer({ scope }: { scope: string }) {
  const s = useScope(scope);
  const { project } = useApp();
  const packs = useMissionStore((x) => x.packs); const savePack = useMissionStore((x) => x.savePack); const deletePack = useMissionStore((x) => x.deletePack);
  const [src, setSrc] = useState<Source>("text");
  const [title, setTitle] = useState(""); const [text, setText] = useState(""); const [url, setUrl] = useState(""); const [repo, setRepo] = useState(""); const [paths, setPaths] = useState("");
  const [file, setFile] = useState(""); const [inv, setInv] = useState(""); const [busy, setBusy] = useState(false); const [packName, setPackName] = useState("");
  const files = Object.keys(project?.workspace.files ?? {}).sort();
  const invs = (project?.investigations ?? []) as unknown as Investigation[];

  const pin = async () => {
    setBusy(true);
    try {
      const ref = src === "text" ? pastedReference(title, text) : src === "url" ? await urlReference(url) : src === "github" ? await githubReference(repo, paths.split(/[,\n]/)) : src === "file" ? workspaceReference(file) : investigationRef(inv);
      addRefs(scope, [ref]);
      toast.success(`Pinned ${ref.title}${ref.note ? ` (${ref.note})` : ""}`);
      if (src === "text") { setTitle(""); setText(""); } else if (src === "url") setUrl(""); else if (src === "github") { setRepo(""); setPaths(""); }
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  };
  const can = src === "text" ? !!text.trim() : src === "url" ? !!url.trim() : src === "github" ? !!repo.trim() : src === "file" ? !!file : !!inv;

  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button size="sm" variant={s.refs.length ? "soft" : "secondary"} icon={<BookMarked className="size-3.5" />} data-testid="references-button" title="Pin references the model must ground its answers in">References{s.refs.length ? ` (${s.refs.length})` : ""}</Button>
      </DialogTrigger>
      <DialogContent side="right" title="References" description="Pinned material is chunked, ranked against each question (BM25) and sent with citation ids like [R2]. With Cite sources on, every quote is checked against the passage it cites.">
        <div className="space-y-5 text-[13px]" data-testid="references-panel">
          <div className="space-y-2">
            <label className="flex items-center justify-between gap-3"><span><span className="font-medium">Cite sources</span><span className="block text-xs text-muted">Ask for quoted citations and flag any quote that is not in the cited passage.</span></span><Switch aria-label="Cite sources" checked={!!s.cite} onCheckedChange={(v) => patchScope(scope, (x) => ({ ...x, cite: v }))} /></label>
            <label className="flex items-center justify-between gap-3"><span><span className="font-medium">Verify answers</span><span className="block text-xs text-muted">A verifier model checks each answer against the done-criteria (or the question) and the references; failures feed the next turn.</span></span><Switch aria-label="Verify answers" checked={!!s.verify} onCheckedChange={(v) => patchScope(scope, (x) => ({ ...x, verify: v }))} /></label>
          </div>

          <section className="space-y-2 rounded-xl border border-line p-3">
            <div className="text-xs font-medium text-muted">Add a reference</div>
            <Segmented size="sm" className="flex w-full flex-wrap" value={src} onChange={setSrc} options={[{ value: "text", label: "Text" }, { value: "url", label: "URL" }, { value: "github", label: "GitHub" }, { value: "file", label: "File" }, { value: "investigation", label: "Investigation" }]} />
            {src === "text" && <><Input aria-label="Reference title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Title (optional)" className="h-8" /><Textarea aria-label="Reference text" rows={5} value={text} onChange={(e) => setText(e.target.value)} placeholder="Paste a spec, docs, notes…" className="text-[13px]" /></>}
            {src === "url" && <><Input aria-label="Reference URL" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.com/docs/page" className="h-8" /><p className="text-[11px] text-muted">Fetched by OmniForge's crawler (respects robots.txt; private addresses need the desktop app). Only the page's text is pinned.</p></>}
            {src === "github" && <><Input aria-label="GitHub repository" value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="owner/repo or https://github.com/owner/repo" className="h-8" /><Input aria-label="Files to include" value={paths} onChange={(e) => setPaths(e.target.value)} placeholder="Files or folders, comma-separated (README is always included)" className="h-8" /></>}
            {src === "file" && (files.length ? <Select label="Workspace file" value={file} onValueChange={setFile} options={files.slice(0, 500).map((f) => ({ value: f, label: f }))} placeholder="Choose a workspace file" /> : <p className="text-xs text-muted">The workspace has no files yet.</p>)}
            {src === "investigation" && (invs.length ? <Select label="Investigation" value={inv} onValueChange={setInv} options={invs.map((i) => ({ value: i.id, label: i.name, hint: `${i.pages.length} pages` }))} placeholder="Choose an investigation" /> : <p className="text-xs text-muted">No investigations yet — analyse something first.</p>)}
            <Button size="sm" variant="primary" icon={busy ? <Loader2 className="size-3.5 animate-spin" /> : <Pin className="size-3.5" />} disabled={!can || busy} onClick={() => void pin()}>{src === "url" ? "Fetch & pin" : src === "github" ? "Download & pin" : "Pin"}</Button>
          </section>

          <section className="space-y-1.5">
            <div className="text-xs font-medium text-muted">Pinned ({s.refs.length})</div>
            <ul className="space-y-1" data-testid="reference-list">
              {s.refs.map((r) => <li key={r.id} className="flex items-start gap-2 rounded-lg border border-line px-2 py-1.5" data-testid="reference-item">
                <span className="mt-0.5 text-muted">{ICON[r.kind]}</span>
                <details className="min-w-0 flex-1"><summary className="cursor-pointer truncate"><span className="font-medium">{r.title}</span> <span className="text-xs text-faint">{r.kind} · {kb(referenceChars(r))}{r.note ? ` · ${r.note}` : ""}</span></summary><pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap text-[11px] text-muted">{r.sections.map((x) => `— ${x.label}\n${x.text.slice(0, 1_500)}`).join("\n\n").slice(0, 4_000)}</pre></details>
                <Button size="icon-sm" variant="ghost" aria-label={`Unpin ${r.title}`} onClick={() => removeRef(scope, r.id)}><X className="size-3.5" /></Button>
              </li>)}
              {!s.refs.length && <li className="text-xs text-faint">Nothing pinned yet.</li>}
            </ul>
          </section>

          <section className="space-y-1.5">
            <div className="text-xs font-medium text-muted">Reference packs</div>
            <form className="flex gap-1.5" onSubmit={(e) => { e.preventDefault(); if (packName.trim() && s.refs.length) { savePack(packName.trim(), s.refs); toast.success(`Saved pack “${packName.trim()}”`); setPackName(""); } }}><Input aria-label="Pack name" value={packName} onChange={(e) => setPackName(e.target.value)} placeholder="Save the pinned references as…" className="h-8 flex-1" /><Button type="submit" size="sm" icon={<Package className="size-3.5" />} disabled={!packName.trim() || !s.refs.length}>Save pack</Button></form>
            <ul className="space-y-1" data-testid="pack-list">{packs.map((p) => <li key={p.id} className="flex items-center gap-2 text-xs"><Package className="size-3.5 text-muted" /><span className="min-w-0 flex-1 truncate">{p.name} <Badge>{p.refs.length}</Badge></span><Button size="xs" variant="soft" onClick={() => { addRefs(scope, p.refs.map((r) => ({ ...r, id: `${r.id}_${Date.now().toString(36)}` }))); toast.success(`Pinned pack “${p.name}”`); }}>Use pack {p.name}</Button><Button size="icon-sm" variant="ghost" aria-label={`Delete pack ${p.name}`} onClick={() => deletePack(p.id)}><Trash2 className="size-3.5" /></Button></li>)}</ul>
          </section>
        </div>
      </DialogContent>
    </Dialog>
  );
}
