import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { deletesBeforeWrites, pathClash, workspacePath } from "@omniforge/core";
import { useApp } from "./store";
import { openLocalWorkspace, type LocalWorkspace } from "./localfs";

export type Source = { kind: "browser" } | { kind: "local"; rootId: string; label: string };
export interface WorkspaceApi {
  kind: Source["kind"]; label: string; rootId?: string; loading: boolean; error?: string;
  paths: string[]; get(p: string): string | undefined; set(p: string, c: string): void; /** Both return the path actually used. */ add(p: string, c?: string): string; remove(p: string): void; rename(from: string, to: string): string;
  status: "saved" | "saving" | "error"; readonly: Set<string>; skipped: string[]; reload(): void;
  /** Save pending edits now, and retry any that failed to reach the disk. */ flush(): Promise<void>;
}

/** One interface over the in-browser project workspace and an approved local folder (desktop). Edits are debounced so typing stays fast. */
export function useWorkspace(source: Source): WorkspaceApi {
  const { project, updateProject } = useApp(); const projectId = project?.id;
  const [tick, setTick] = useState(0); const bump = () => setTick((n) => n + 1);
  const draft = useRef(new Map<string, string | null>()); // pending edits (null = delete)
  const [status, setStatus] = useState<WorkspaceApi["status"]>("saved"); const [error, setError] = useState<string>();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [local, setLocal] = useState<LocalWorkspace | null>(null); const [loading, setLoading] = useState(false);
  const rootId = source.kind === "local" ? source.rootId : undefined; const openRoot = useRef(rootId); openRoot.current = rootId;

  useEffect(() => {
    setLocal(null); setError(undefined);
    if (!rootId) return; let alive = true; setLoading(true);
    openLocalWorkspace(rootId).then((w) => { if (alive) setLocal(w); }).catch((e) => alive && setError((e as Error).message)).finally(() => alive && setLoading(false));
    return () => { alive = false; };
  }, [rootId]);

  const commit = useCallback(async () => {
    const all = new Map(draft.current); const d = new Map(all); draft.current.clear(); if (!d.size && !local?.fs.pending()) return;
    setStatus("saving"); setError(undefined);
    try {
      if (rootId) {
        if (!local) throw new Error("The folder isn't open, so the last edit was not saved.");
        const first = deletesBeforeWrites(d); if (first.length) { for (const p of first) { local.fs.remove(p); d.delete(p); } await local.fs.flush(); }
        for (const [p, c] of d) c === null ? local.fs.remove(p) : local.fs.write(p, c); bump(); await local.fs.flush();
      } else if (projectId) { const saving = updateProject(projectId, (pr) => { const files = { ...pr.workspace.files }; for (const [p, c] of d) c === null ? delete files[p] : (files[p] = c); return { ...pr, workspace: { ...pr.workspace, files } }; }); bump(); await saving; }
      setStatus("saved");
    } catch (e) {
      // keep unsaved folder edits for "Try again", unless this was the last save of a folder that has since been closed
      if (rootId && openRoot.current === rootId) for (const [p, c] of all) if (!draft.current.has(p)) draft.current.set(p, c);
      setError((e as Error).message); setStatus("error");
    }
  }, [rootId, local, projectId, updateProject]);
  const schedule = useCallback(() => { setStatus("saving"); clearTimeout(timer.current); timer.current = setTimeout(() => void commit(), rootId ? 800 : 350); }, [commit, rootId]);
  // Runs with the old project or folder when either changes, so an edit typed just before switching is saved where it was typed.
  useEffect(() => () => { clearTimeout(timer.current); void commit(); }, [commit]);
  // Closing the page: hand the last keystrokes over before the store's own pagehide save runs (capture goes first).
  useEffect(() => {
    const now = () => { clearTimeout(timer.current); void commit(); }; const hidden = () => { if (document.visibilityState === "hidden") now(); };
    window.addEventListener("pagehide", now, true); document.addEventListener("visibilitychange", hidden, true);
    return () => { window.removeEventListener("pagehide", now, true); document.removeEventListener("visibilitychange", hidden, true); };
  }, [commit]);

  const base = useCallback((): Record<string, string> => (rootId ? Object.fromEntries((local?.fs.list() ?? []).map((p) => [p, local!.fs.read(p) ?? ""])) : project?.workspace.files ?? {}), [rootId, local, project?.workspace.files, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  const files = useMemo(() => { const b = { ...base() }; for (const [p, c] of draft.current) c === null ? delete b[p] : (b[p] = c); return b; }, [base, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  const paths = useMemo(() => Object.keys(files).sort(), [files]); const get = useCallback((p: string): string | undefined => files[p], [files]); // stable between edits, so search and preview only redo work when a file changed
  const set = (p: string, c: string) => { if (local?.fs.readonly.has(p)) return; draft.current.set(p, c); bump(); schedule(); };
  return {
    kind: source.kind, label: source.kind === "local" ? source.label : project?.name ?? "Project", rootId, loading, error, readonly: local?.fs.readonly ?? new Set(), skipped: local?.skipped ?? [],
    paths, get, set, add: (p, c = "") => { const r = workspacePath(p); const clash = pathClash(paths, r); if (clash) throw new Error(clash); set(r, c); return r; }, remove: (p) => { if (local?.fs.readonly.has(p)) throw new Error("This file contains secrets, so it is read-only here."); draft.current.set(p, null); bump(); schedule(); },
    rename: (from, to) => { const t = workspacePath(to); if (t === from) return t; if (local?.fs.readonly.has(from)) throw new Error("This file contains secrets, so it is read-only here."); const clash = pathClash(paths, t, from); if (clash) throw new Error(clash); const c = files[from]; if (c === undefined) throw new Error(`${from} no longer exists`); draft.current.set(t, c); draft.current.set(from, null); bump(); schedule(); return t; },
    status, flush: () => { clearTimeout(timer.current); return commit(); }, reload: () => { if (rootId) { setLocal(null); setLoading(true); openLocalWorkspace(rootId).then(setLocal).catch((e) => setError((e as Error).message)).finally(() => setLoading(false)); } else bump(); },
  };
}
