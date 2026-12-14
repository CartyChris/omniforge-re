import type { WorkspaceFS } from "@omniforge/core";

type Files = Record<string, string>;

/**
 * A workspace view for one agent run that records only what the run changed, and applies just those changes on top of
 * the project's CURRENT files. Before 1.8 a run copied every file when it started and wrote the whole copy back, so an
 * edit the user made while the run was going (or a second run's files) was silently overwritten, and switching project
 * mid-run wrote the run's files into the other project.
 *
 * - `current()` gives the run's project's live files, or undefined when another project is open now.
 * - `apply(fn)` updates the run's project (whichever project is open), with `fn` mapping its files to new files.
 */
export function deltaFS(o: { current: () => Files | undefined; apply: (fn: (files: Files) => Files) => void | Promise<void>; delayMs?: number }): WorkspaceFS & { flush(): Promise<void>; pending(): number } {
  const start = { ...(o.current() ?? {}) };
  /** everything this run wrote (string) or removed (null), for reads while its project is not open */
  const mine = new Map<string, string | null>();
  /** changes not yet applied */
  const dirty = new Map<string, string | null>();
  let t: ReturnType<typeof setTimeout> | undefined;
  let chain: Promise<void> = Promise.resolve();
  const base = () => o.current() ?? overlay(start, mine);
  const flushNow = () => {
    clearTimeout(t); t = undefined;
    if (!dirty.size) return chain;
    const batch = new Map(dirty); dirty.clear();
    chain = chain.then(() => o.apply((files) => overlay(files, batch))).catch(() => { for (const [k, v] of batch) if (!dirty.has(k)) dirty.set(k, v); });
    return chain;
  };
  const mark = (p: string, v: string | null) => { mine.set(p, v); dirty.set(p, v); clearTimeout(t); t = setTimeout(() => void flushNow(), o.delayMs ?? 250); };
  return {
    read: (p) => { if (dirty.has(p)) return dirty.get(p) ?? undefined; const b = base(); return b[p]; },
    write: (p, c) => mark(p, c),
    remove: (p) => mark(p, null),
    list: () => Object.keys(overlay(base(), dirty)).sort(),
    flush: flushNow,
    pending: () => dirty.size,
  };
}

/** files with `changes` laid over them (null = removed) */
export function overlay(files: Files, changes: Map<string, string | null>): Files {
  if (!changes.size) return files;
  const out = { ...files };
  for (const [k, v] of changes) { if (v === null) delete out[k]; else out[k] = v; }
  return out;
}
