/**
 * The run journal. Every AI run's streamed text, tool calls and results, subagents, approvals, commands and file writes are
 * stored in IndexedDB, so any run can be browsed, replayed, exported and rewound to (History page). File versions are
 * stored once per content hash (sha-256), so restoring any version is exact.
 *
 * Writes are batched (one chunk per run about every 0.7 s) and serialised. A write the browser refuses (storage full) is
 * kept in memory and retried, and the app is told so it can warn the user (lib/storage.ts).
 */
import { createStore, del, get, getMany, keys, set, values, type UseStore } from "idb-keyval";
import { capText, coalesceText, eventBytes, fileChanges, hashText, textAt, textDelta, type FileChange, type RunKind, type RunStatus, type TraceEvent, type TraceRun } from "@omniforge/core";
import { isQuotaError, reportStorageProblem } from "./storage";

export type { RunKind, RunStatus, TraceEvent, TraceRun } from "@omniforge/core";

/** The few key/value operations the journal needs (IndexedDB in the app, memory in unit tests). */
export interface KV {
  get<T>(k: string): Promise<T | undefined>;
  set(k: string, v: unknown): Promise<void>;
  del(k: string): Promise<void>;
  keys(): Promise<string[]>;
  values<T>(): Promise<T[]>;
  getMany<T>(ks: string[]): Promise<(T | undefined)[]>;
}

export function memoryKV(): KV & { map: Map<string, unknown> } {
  const map = new Map<string, unknown>();
  return {
    map,
    async get<T>(k: string) { return structuredClone(map.get(k)) as T | undefined; },
    async set(k, v) { map.set(k, structuredClone(v)); },
    async del(k) { map.delete(k); },
    async keys() { return [...map.keys()]; },
    async values<T>() { return [...map.values()].map((v) => structuredClone(v)) as T[]; },
    async getMany<T>(ks: string[]) { return ks.map((k) => structuredClone(map.get(k)) as T | undefined); },
  };
}

function idbKV(dbName: string, storeName: string): KV {
  let s: UseStore | undefined;
  try { if (typeof indexedDB !== "undefined") s = createStore(dbName, storeName); } catch { s = undefined; }
  if (!s) return memoryKV();
  const st = s;
  return {
    get: <T,>(k: string) => get<T>(k, st),
    set: (k, v) => set(k, v, st),
    del: (k) => del(k, st),
    keys: async () => (await keys(st)) as string[],
    values: <T,>() => values<T>(st),
    getMany: <T,>(ks: string[]) => getMany<T>(ks, st),
  };
}

const FLUSH_MS = 700;
const MAX_ARGS = 16_000;
const MAX_OUTPUT = 64_000;
/** a run whose tab has not checked in for this long is treated as gone (the page closed, crashed or reloaded) */
const STALE_MS = 15_000;
const chunkKey = (runId: string, n: number) => `${runId}#${String(n).padStart(6, "0")}`;
const rid = () => `run_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

export interface StartRun {
  id?: string;
  kind: RunKind;
  title: string;
  scope: string;
  route?: string;
  projectId?: string;
  model?: string;
  detail?: string;
  data?: Record<string, unknown>;
}

type Stored = TraceRun & { tab?: string; beat?: number };

export class Journal {
  /** metadata of runs this tab started or changed (fresher than what is stored) */
  private runs = new Map<string, Stored>();
  private pending = new Map<string, TraceEvent[]>();
  private pendingBlobs = new Map<string, string>();
  private dirty = new Set<string>();
  private texts = new Map<string, string>();
  private knownBlobs = new Set<string>();
  private queue: Promise<unknown> = Promise.resolve();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private lastG = 0;
  /** true after the browser refused a write, until a later write succeeds */
  paused = false;
  readonly tab = `tab_${Math.random().toString(36).slice(2, 10)}`;
  /** pages known to be gone (this tab before a reload): their runs are recovered at once, without waiting for them to go quiet */
  goneTabs = new Set<string>();

  constructor(private kv: { runs: KV; events: KV; blobs: KV }, private now: () => number = () => Date.now()) {}

  /** Strictly increasing order across all runs (and all tabs, as long as clocks agree): ms × 1000 + counter. */
  nextG(): number { const g = Math.max(this.now() * 1000, this.lastG + 1); this.lastG = g; return g; }

  start(o: StartRun): string {
    const id = o.id ?? rid();
    const run: Stored = { id, kind: o.kind, title: o.title.slice(0, 200), scope: o.scope, route: o.route, projectId: o.projectId, model: o.model, status: "running", startedAt: this.now(), chunks: 0, events: 0, bytes: 0, files: 0, tools: 0, data: o.data, tab: this.tab, beat: this.now() };
    this.runs.set(id, run);
    this.push(id, { type: "start", detail: o.detail });
    this.dirty.add(id);
    void this.flush(); // the record exists right away, so a crash a second later still leaves a trace
    return id;
  }

  /** The run's full text so far; only the difference is stored. */
  text(id: string, full: string) {
    if (!this.runs.has(id)) return;
    const d = textDelta(this.texts.get(id) ?? "", full);
    if (!d) return;
    this.texts.set(id, full);
    this.push(id, { type: "text", ...d });
  }

  event(id: string, e: Omit<TraceEvent, "g" | "t">) {
    const run = this.runs.get(id); if (!run) return;
    const ev: Omit<TraceEvent, "g" | "t"> = { ...e, args: capText(e.args, MAX_ARGS), output: capText(e.output, MAX_OUTPUT), detail: capText(e.detail, MAX_ARGS) };
    for (const k of Object.keys(ev) as (keyof typeof ev)[]) if (ev[k] === undefined) delete ev[k];
    if (e.type === "tool") run.tools++;
    this.push(id, ev);
  }

  /** Record file changes made by a run; each version's content is stored once under its hash. */
  files(id: string, changes: FileChange[]) {
    const run = this.runs.get(id); if (!run) return;
    for (const c of changes) {
      const before = c.before === undefined ? null : this.blob_(c.before);
      const after = c.after === undefined ? null : this.blob_(c.after);
      if (before === after) continue;
      run.files++;
      this.push(id, { type: "file", path: c.path, before, after, size: c.after?.length ?? 0 });
    }
  }

  /** Merge section-specific state into the run's record (e.g. a plan's tasks, so it can be resumed after a reload). */
  data(id: string, patch: Record<string, unknown>) {
    const run = this.runs.get(id); if (!run) return;
    run.data = { ...run.data, ...patch };
    this.dirty.add(id); this.schedule();
  }

  end(id: string, status: Exclude<RunStatus, "running">, detail?: string) {
    const run = this.runs.get(id); if (!run) return;
    this.push(id, { type: "end", status, detail });
    run.status = status; run.endedAt = this.now();
    if (status === "error" && detail) run.error = detail.slice(0, 500);
    this.dirty.add(id);
    void this.flush();
  }

  private blob_(content: string): string {
    const h = hashText(content);
    if (!this.knownBlobs.has(h)) this.pendingBlobs.set(h, content);
    return h;
  }

  private push(id: string, e: Omit<TraceEvent, "g" | "t">) {
    const list = this.pending.get(id) ?? [];
    list.push({ g: this.nextG(), t: this.now(), ...e } as TraceEvent);
    this.pending.set(id, list);
    this.schedule();
  }

  private schedule() { if (!this.timer) this.timer = setTimeout(() => { void this.flush(); }, FLUSH_MS); }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> { const p = this.queue.then(fn, fn); this.queue = p.catch(() => undefined); return p; }

  /** Write everything pending. Resolves once it is stored (or kept in memory after a refused write). */
  flush(): Promise<void> {
    clearTimeout(this.timer); this.timer = undefined;
    return this.enqueue(async () => {
      const blobs = [...this.pendingBlobs.entries()]; this.pendingBlobs.clear();
      const batch = [...this.pending.entries()]; this.pending.clear();
      const metas = new Set(this.dirty); this.dirty.clear();
      let i = 0; let j = 0;
      try {
        for (; i < blobs.length; i++) { const [h, c] = blobs[i]!; await this.kv.blobs.set(h, c); this.knownBlobs.add(h); }
        for (; j < batch.length; j++) {
          const [id, evs] = batch[j]!; const run = this.runs.get(id)!;
          const merged = coalesceText(evs);
          await this.kv.events.set(chunkKey(id, run.chunks), merged);
          run.chunks++; run.events += merged.length; run.bytes += merged.reduce((n, e) => n + eventBytes(e), 0);
          metas.add(id);
        }
        for (const id of metas) { const run = this.runs.get(id); if (run) { run.beat = this.now(); await this.kv.runs.set(id, { ...run }); } }
        this.paused = false;
      } catch (e) {
        // keep what was not written; it is retried with the next flush
        for (const [h, c] of blobs.slice(i)) if (!this.knownBlobs.has(h)) this.pendingBlobs.set(h, c);
        for (const [id, evs] of batch.slice(j)) this.pending.set(id, [...evs, ...(this.pending.get(id) ?? [])]);
        for (const id of metas) this.dirty.add(id);
        if (!this.paused) reportStorageProblem({ kind: isQuotaError(e) ? "full" : "broken", message: isQuotaError(e) ? "Browser storage is full, so run history is only kept in this tab for now. Export everything, then free space (Settings → Storage)." : `Run history could not be saved (${(e as Error).message}).` });
        this.paused = true;
        this.schedule();
      }
    });
  }

  /** Keep this tab's running runs marked alive (other tabs then don't treat them as interrupted). */
  heartbeat() { for (const r of this.runs.values()) if (r.status === "running") this.dirty.add(r.id); if (this.dirty.size) void this.flush(); }

  async list(): Promise<TraceRun[]> {
    const stored = await this.kv.runs.values<Stored>();
    const byId = new Map(stored.map((r) => [r.id, r] as const));
    for (const r of this.runs.values()) byId.set(r.id, { ...r });
    return [...byId.values()].sort((a, b) => b.startedAt - a.startedAt);
  }

  async run(id: string): Promise<TraceRun | undefined> { return this.runs.get(id) ?? (await this.kv.runs.get<Stored>(id)); }

  /** Every event of a run, including ones not written yet. */
  async events(id: string): Promise<TraceEvent[]> {
    const run = await this.run(id); if (!run) return [];
    const out: TraceEvent[] = [];
    const chunks = await this.kv.events.getMany<TraceEvent[]>(Array.from({ length: run.chunks }, (_, n) => chunkKey(id, n)));
    for (const c of chunks) out.push(...(c ?? []));
    out.push(...(this.pending.get(id) ?? []));
    return out;
  }

  async blob(hash: string): Promise<string | undefined> { return this.pendingBlobs.get(hash) ?? (await this.kv.blobs.get<string>(hash)); }

  /**
   * Runs left "running" by a page that is gone (closed, crashed, reloaded) become "interrupted". Runs another open tab
   * still keeps alive are left alone. Returns the runs it changed, each with its text so far.
   */
  async recover(): Promise<(TraceRun & { text: string; lastEvents: TraceEvent[] })[]> {
    const out: (TraceRun & { text: string; lastEvents: TraceEvent[] })[] = [];
    for (const r of await this.kv.runs.values<Stored>()) {
      if (r.status !== "running" || this.runs.has(r.id)) continue;
      if (r.tab && r.tab !== this.tab && !this.goneTabs.has(r.tab) && r.beat && this.now() - r.beat < STALE_MS) continue;
      const evs = await this.events(r.id);
      const status: RunStatus = r.kind === "edit" ? "done" : "interrupted";
      const fixed: Stored = { ...r, status, endedAt: evs.at(-1)?.t ?? r.startedAt };
      await this.kv.runs.set(r.id, fixed);
      if (status === "interrupted") out.push({ ...fixed, text: textAt(evs), lastEvents: evs });
    }
    return out;
  }

  /** Finished runs (done, stopped or failed) of these kinds that ended after `t`, with their final text: used on load to put
   *  back an answer whose project save was lost (the page was reloaded or closed within a moment of the answer finishing). */
  async endedSince(t: number, kinds: readonly RunKind[] = ["chat"]): Promise<(TraceRun & { text: string; lastEvents: TraceEvent[] })[]> {
    await this.flush();
    const out: (TraceRun & { text: string; lastEvents: TraceEvent[] })[] = [];
    for (const r of await this.list()) {
      if (!r.endedAt || r.endedAt <= t || r.status === "running" || r.status === "interrupted" || !kinds.includes(r.kind)) continue;
      const evs = await this.events(r.id);
      out.push({ ...r, text: textAt(evs), lastEvents: evs });
    }
    return out;
  }

  /** Delete runs (their events and any file versions no other run uses). */
  async remove(ids: string[]): Promise<{ runs: number; blobs: number }> {
    await this.flush();
    const drop = new Set(ids);
    for (const id of drop) {
      const run = await this.run(id); if (!run) continue;
      for (let n = 0; n < run.chunks; n++) await this.kv.events.del(chunkKey(id, n));
      await this.kv.runs.del(id); this.runs.delete(id); this.texts.delete(id);
    }
    return { runs: drop.size, blobs: await this.gcBlobs() };
  }

  /** Remove file versions no remaining run refers to. */
  async gcBlobs(): Promise<number> {
    const used = new Set<string>();
    for (const r of await this.list()) for (const e of await this.events(r.id)) { if (e.type === "file") { if (e.before) used.add(e.before); if (e.after) used.add(e.after); } }
    let n = 0;
    for (const k of await this.kv.blobs.keys()) if (!used.has(k)) { await this.kv.blobs.del(k); this.knownBlobs.delete(k); n++; }
    return n;
  }

  /** Delete finished runs older than `days` (running and interrupted ones are kept). */
  async prune(o: { olderThanDays: number }): Promise<{ runs: number; blobs: number }> {
    const cutoff = this.now() - o.olderThanDays * 86_400_000;
    const old = (await this.list()).filter((r) => r.status !== "running" && r.status !== "interrupted" && (r.endedAt ?? r.startedAt) < cutoff).map((r) => r.id);
    return this.remove(old);
  }

  async stats(): Promise<{ runs: number; events: number; bytes: number; blobs: number }> {
    const runs = await this.list();
    return { runs: runs.length, events: runs.reduce((n, r) => n + r.events, 0), bytes: runs.reduce((n, r) => n + r.bytes, 0), blobs: (await this.kv.blobs.keys()).length };
  }

  /** A run as portable JSON (metadata, events and the file versions it refers to). */
  async exportRun(id: string): Promise<{ run: TraceRun; events: TraceEvent[]; blobs: Record<string, string> } | undefined> {
    const run = await this.run(id); if (!run) return undefined;
    const events = await this.events(id);
    const blobs: Record<string, string> = {};
    for (const e of events) for (const h of [e.before, e.after]) if (h && !(h in blobs)) { const c = await this.blob(h); if (c !== undefined) blobs[h] = c; }
    const { tab: _t, beat: _b, ...clean } = run as Stored;
    return { run: clean, events, blobs };
  }

  /** Restore runs exported by exportRun (an "Export everything" backup). Existing runs with the same id are kept. */
  async importRuns(items: { run: TraceRun; events: TraceEvent[]; blobs: Record<string, string> }[]): Promise<number> {
    await this.flush();
    let n = 0;
    for (const it of items) {
      if (!it?.run?.id || (await this.kv.runs.get(it.run.id))) continue;
      for (const [h, c] of Object.entries(it.blobs ?? {})) if (typeof c === "string" && hashText(c) === h) await this.kv.blobs.set(h, c);
      await this.kv.events.set(chunkKey(it.run.id, 0), it.events ?? []);
      await this.kv.runs.set(it.run.id, { ...it.run, status: it.run.status === "running" ? "interrupted" : it.run.status, chunks: 1, events: it.events?.length ?? 0 });
      n++;
    }
    return n;
  }
}

/* ------------------------------ the app's journal ------------------------------ */

export const journal = new Journal({ runs: idbKV("omniforge-trace-runs", "runs"), events: idbKV("omniforge-trace-events", "events"), blobs: idbKV("omniforge-blobs", "blobs") });

/** The run that is changing the workspace right now (see withActor); null = the user. */
let actor: string | null = null;
/** Attribute workspace changes made inside `fn` to a run. */
export function withActor<T>(runId: string | null | undefined, fn: () => T): T {
  if (!runId) return fn();
  const prev = actor; actor = runId;
  try { return fn(); } finally { actor = prev; }
}

/** The user's own edits, coalesced per file for a few seconds (typing in the editor is one change, not one per key). */
const edits = new Map<string, { projectId: string; path: string; before?: string; after?: string }>();
const editRuns = new Map<string, string>();
let editTimer: ReturnType<typeof setTimeout> | undefined;
function flushEdits() {
  clearTimeout(editTimer); editTimer = undefined;
  const byProject = new Map<string, FileChange[]>();
  for (const e of edits.values()) if (e.before !== e.after) byProject.set(e.projectId, [...(byProject.get(e.projectId) ?? []), { path: e.path, before: e.before, after: e.after }]);
  edits.clear();
  for (const [projectId, changes] of byProject) {
    let id = editRuns.get(projectId);
    if (!id) { id = journal.start({ kind: "edit", title: "Your edits", scope: "edit", route: "/workspace", projectId }); editRuns.set(projectId, id); }
    journal.files(id, changes);
  }
}

/** Called by the store for every project change: records which files changed, and which run (or the user) changed them. */
export function recordWorkspaceChange(projectId: string, before: Record<string, string>, after: Record<string, string>) {
  if (before === after) return;
  const changes = fileChanges(before, after);
  if (!changes.length) return;
  if (actor) { journal.files(actor, changes); return; }
  for (const c of changes) {
    const k = `${projectId}\u0000${c.path}`;
    const cur = edits.get(k);
    edits.set(k, { projectId, path: c.path, before: cur ? cur.before : c.before, after: c.after });
  }
  clearTimeout(editTimer); editTimer = setTimeout(flushEdits, 3_000);
}

/** Write everything now (page hide, export). */
export async function flushJournal() { flushEdits(); await journal.flush(); }

if (typeof window !== "undefined") {
  // a reload is the same tab: the page before it said goodbye (pagehide), so its unfinished runs are recovered right away
  const GONE = "omniforge.trace.goneTab";
  try { const g = sessionStorage.getItem(GONE); if (g) journal.goneTabs.add(g); } catch { /* storage blocked */ }
  window.addEventListener("pagehide", () => { try { sessionStorage.setItem(GONE, journal.tab); } catch { /* storage blocked */ } });
  const hide = () => { flushEdits(); void journal.flush(); };
  window.addEventListener("pagehide", hide);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") hide(); });
  setInterval(() => journal.heartbeat(), 5_000);
}
