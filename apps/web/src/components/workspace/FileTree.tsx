import { useDeferredValue, useMemo, useRef, useState } from "react";
import { ChevronRight, Download, FilePlus2, FileText, Folder, FolderOpen, Pencil, Search, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";
import { pathClash, searchFiles } from "@omniforge/core";
import { cn } from "@/lib/utils";
import { Button, Input } from "@/components/ui/primitives";
import type { WorkspaceApi } from "@/lib/workspace";
import { ConfirmDialog, type Confirmation } from "@/components/workspace/ConfirmDialog";
import { exportFile, exportFolder, saveExport } from "@/lib/exportWork";

interface Node { name: string; path: string; dir: boolean; children: Node[] }
function build(paths: string[]): Node[] {
  const root: Node = { name: "", path: "", dir: true, children: [] };
  for (const p of paths) { let cur = root; const parts = p.split("/"); parts.forEach((part, i) => { const path = parts.slice(0, i + 1).join("/"); let n = cur.children.find((c) => c.name === part && c.dir === (i < parts.length - 1)); if (!n) { n = { name: part, path, dir: i < parts.length - 1, children: [] }; cur.children.push(n); } cur = n; }); }
  const sort = (n: Node) => { n.children.sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1)); n.children.forEach(sort); };
  sort(root); return root.children;
}

export function FileTree({ ws, active, onOpen, onClosed }: { ws: WorkspaceApi; active?: string; onOpen: (p: string, line?: number) => void; onClosed: (p: string) => void }) {
  const [q, setQ] = useState(""); const [open, setOpen] = useState<Set<string>>(new Set(["src", "app"])); const upload = useRef<HTMLInputElement>(null);
  const [editing, setEditing] = useState<{ mode: "new" | "rename"; path: string } | null>(null); const [val, setVal] = useState("");
  const paths = useMemo(() => (q ? ws.paths.filter((p) => p.toLowerCase().includes(q.toLowerCase())) : ws.paths), [ws.paths, q]);
  const tree = useMemo(() => build(paths), [paths]);
  const needle = useDeferredValue(q.trim()); const found = useMemo(() => (needle.length > 1 ? searchFiles(ws.paths, ws.get, needle) : null), [needle, ws.paths, ws.get]);
  const [confirming, setConfirming] = useState<Confirmation | null>(null);
  const remove = (n: Node) => setConfirming({ title: `Delete ${n.name}?`, body: `${n.path} will be deleted${ws.kind === "local" ? " from the folder on disk" : " from this project"}.`, action: "Delete", run: () => { try { ws.remove(n.path); onClosed(n.path); } catch (e) { toast.error((e as Error).message); } } });
  const addUploads = (files: Record<string, string>) => {
    const replace: string[] = [];
    for (const [name, text] of Object.entries(files)) {
      const old = ws.get(name); if (old === text) continue;
      if (old !== undefined) { replace.push(name); continue; }
      const clash = pathClash(ws.paths, name); if (clash) toast.error(clash); else ws.set(name, text);
    }
    if (replace.length) setConfirming({ title: `Replace ${replace.length > 1 ? `${replace.length} files` : replace[0]}?`, body: `The workspace already has different contents for ${replace.join(", ")}.`, action: "Replace", run: () => { for (const name of replace) ws.set(name, files[name]!); } });
  };
  const submit = () => { try { if (editing?.mode === "new") { onOpen(ws.add(val)); } else if (editing) { const to = ws.rename(editing.path, val); if (to !== editing.path) onClosed(editing.path); onOpen(to); } setEditing(null); } catch (e) { toast.error((e as Error).message); } };
  const save = (n: Node) => {
    try {
      if (!n.dir) { saveExport(exportFile(n.path, ws.get(n.path) ?? "")); return; }
      const files: Record<string, string> = {}; for (const p of ws.paths) if (p.startsWith(`${n.path}/`)) files[p] = ws.get(p) ?? "";
      const f = saveExport(exportFolder(files, n.path, ws.label)); toast.success(`Exported ${f.name}`);
    } catch (e) { toast.error((e as Error).message); }
  };
  // Up/Down move between rows, Left/Right close and open folders, Enter or Space opens.
  const rowKey = (e: React.KeyboardEvent<HTMLDivElement>, n: Node, isOpen: boolean) => {
    if (e.key === "Enter" || e.key === " " || (n.dir && ((e.key === "ArrowRight" && !isOpen) || (e.key === "ArrowLeft" && isOpen)))) { e.preventDefault(); e.currentTarget.click(); return; }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault(); const rows = [...(e.currentTarget.closest("[data-file-rows]")?.querySelectorAll<HTMLElement>("[data-file-row]") ?? [])];
    rows[rows.indexOf(e.currentTarget) + (e.key === "ArrowDown" ? 1 : -1)]?.focus();
  };
  const row = (n: Node, depth: number): React.ReactNode => {
    const isOpen = q ? true : open.has(n.path);
    return (
      <li key={`${n.dir ? "d" : "f"}:${n.path}`} role="none">
        <div data-file-row className={cn("group flex h-7 cursor-pointer items-center gap-1.5 rounded-md pr-1 text-[13px] transition hover:bg-overlay", !n.dir && active === n.path && "bg-accent-soft text-accent")} style={{ paddingLeft: 6 + depth * 12 }} role="treeitem" tabIndex={0} aria-level={depth + 1} aria-expanded={n.dir ? isOpen : undefined} aria-selected={!n.dir && active === n.path} aria-label={n.path} onKeyDown={(e) => { if (e.target === e.currentTarget) rowKey(e, n, isOpen); }} onClick={() => (n.dir ? setOpen((s) => { const x = new Set(s); x.has(n.path) ? x.delete(n.path) : x.add(n.path); return x; }) : onOpen(n.path))} title={n.path}>
          {n.dir ? <><ChevronRight className={cn("size-3.5 shrink-0 text-faint transition", isOpen && "rotate-90")} />{isOpen ? <FolderOpen className="size-4 shrink-0 text-warn/80" /> : <Folder className="size-4 shrink-0 text-warn/80" />}</> : <><span className="w-3.5" /><FileText className="size-4 shrink-0 text-muted" /></>}
          <span className="min-w-0 flex-1 truncate">{n.name}</span>
          {!n.dir && ws.readonly.has(n.path) && <span className="text-[10px] text-faint">ro</span>}
          <button aria-label={`Download ${n.dir ? "folder" : "file"} ${n.path}`} title={n.dir ? "Download this folder as a ZIP" : "Download this file"} className="hidden rounded p-0.5 text-faint hover:text-fg [@media(hover:none)]:block group-hover:block group-focus-within:block focus-visible:block" onClick={(e) => { e.stopPropagation(); save(n); }}><Download className="size-3.5" /></button>
          {!n.dir && <span className="hidden gap-0.5 [@media(hover:none)]:flex group-hover:flex group-focus-within:flex"><button aria-label={`Rename ${n.name}`} className="rounded p-0.5 text-faint hover:text-fg" onClick={(e) => { e.stopPropagation(); setEditing({ mode: "rename", path: n.path }); setVal(n.path); }}><Pencil className="size-3.5" /></button><button aria-label={`Delete ${n.name}`} className="rounded p-0.5 text-faint hover:text-bad" onClick={(e) => { e.stopPropagation(); remove(n); }}><Trash2 className="size-3.5" /></button></span>}
        </div>
        {n.dir && isOpen && <ul role="group">{n.children.map((c) => row(c, depth + 1))}</ul>}
      </li>
    );
  };
  return (
    <div className="flex h-full min-h-0 flex-col">
      <ConfirmDialog ask={confirming} onClose={() => setConfirming(null)} />
      <div className="flex items-center gap-1 border-b border-line p-2"><div className="relative min-w-0 flex-1"><Search className="pointer-events-none absolute left-2 top-2 size-3.5 text-faint" /><Input className="h-7 pl-7 text-xs" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find files or text" aria-label="Find files or text" /></div>
        <Button size="icon-sm" variant="ghost" aria-label="New file" title="New file" onClick={() => { setEditing({ mode: "new", path: "" }); setVal(""); }}><FilePlus2 className="size-4" /></Button>
        {ws.kind === "browser" && <><input ref={upload} type="file" multiple hidden onChange={async (e) => { const input = e.target; const read: Record<string, string> = {}; for (const f of Array.from(e.target.files ?? [])) { if (f.size > 2_000_000) { toast.error(`${f.name} is over 2 MB`); continue; } try { const t = await f.text(); if (t.includes("\0")) { toast.error(`${f.name} looks binary`); continue; } read[(f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name] = t; } catch { toast.error(`Couldn't read ${f.name}`); } } input.value = ""; addUploads(read); }} /><Button size="icon-sm" variant="ghost" aria-label="Upload files" title="Upload text files" onClick={() => upload.current?.click()}><Upload className="size-4" /></Button></>}</div>
      {editing && <form className="flex gap-1 border-b border-line p-2" onSubmit={(e) => { e.preventDefault(); submit(); }}><Input autoFocus className="h-7 text-xs" value={val} onChange={(e) => setVal(e.target.value)} placeholder={editing.mode === "new" ? "src/components/Button.tsx" : "new/path.ts"} aria-label="File path" /><Button type="submit" size="xs" variant="primary">OK</Button><Button type="button" size="xs" variant="ghost" onClick={() => setEditing(null)}>×</Button></form>}
      <div data-file-rows className="min-h-0 flex-1 overflow-y-auto p-1.5">{ws.loading ? <p className="p-3 text-xs text-muted">Reading folder…</p> : tree.length === 0 ? <p className="p-3 text-xs text-muted">{q ? "No files match." : "Empty. Create a file, upload some, or build one in AI Studio."}</p> : <ul role="tree" aria-label="Files">{tree.map((n) => row(n, 0))}</ul>}
        {found && <section aria-label="Text matches" data-testid="text-matches" className="mt-2 border-t border-line pt-2"><p className="px-2 pb-1 text-[11px] text-faint" role="status">{found.matches.length ? `“${needle}” on ${found.more ? "more than " : ""}${found.matches.length} line${found.matches.length === 1 ? "" : "s"}` : `No file contains “${needle}”.`}</p>
          <ul>{found.matches.map((m) => <li key={`${m.path}:${m.line}`}><button className="block w-full rounded-md px-2 py-1 text-left hover:bg-overlay" onClick={() => onOpen(m.path, m.line)}><span className="block truncate text-[11px] text-muted" title={m.path}>{m.path}:{m.line}</span><span className="block truncate font-mono text-xs">{m.text}</span></button></li>)}</ul></section>}{ws.skipped.length > 0 && <p className="px-2 py-2 text-[11px] text-faint">{ws.skipped.length} large/binary file(s) not loaded.</p>}</div>
    </div>
  );
}
