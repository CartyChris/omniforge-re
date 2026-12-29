/** Analysis orchestration: websites, uploads, repositories, local folders/packages, REA. */
import { toast } from "sonner";
import { parseRepoRef, parseRepoList, snapshotFromFiles, uid, type CrawlConfig, type Investigation, type RepoSnapshot, type InputFile, type RepoRef, type Assessment } from "@omniforge/core";
import { useApp, type LivePage } from "./store";
import { BridgeError, readNDJSON, readSSE } from "./bridge";
import { apiBase, tokenForService, withheldNote } from "./assets";

export type InputKind = "website" | "repo" | "mixed" | "empty" | "invalid";
export interface Detected { kind: InputKind; websites: string[]; repos: string[]; invalid: string[] }

/** One omnibox for everything: classify whatever the user pasted. */
export function detectInput(text: string): Detected {
  const toks = text.split(/[\s,;]+/).map((t) => t.trim()).filter(Boolean);
  const websites: string[] = [], repos: string[] = [], invalid: string[] = [];
  for (const t of toks) {
    if (/^(?:https?:\/\/)?(?:www\.)?(?:github\.com|gitlab\.com)\//i.test(t) || /^git@(?:github|gitlab)\.com:/i.test(t) || (/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(t) && !/\.[a-z]{2,}\//i.test(t) && !t.includes("."))) {
      try { parseRepoRef(t); repos.push(t); } catch { invalid.push(t); }
    } else if (/^https?:\/\//i.test(t)) websites.push(t);
    else if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?(\/\S*)?$/i.test(t)) websites.push(`https://${t}`);
    else if (/^(?:localhost|127\.0\.0\.1)(:\d+)?(\/\S*)?$/i.test(t)) websites.push(`http://${t}`);
    else invalid.push(t);
  }
  const kind: InputKind = !toks.length ? "empty" : websites.length && repos.length ? "mixed" : websites.length ? "website" : repos.length ? "repo" : "invalid";
  return { kind, websites, repos, invalid };
}

function endpoint(path: "analyze"): { url: string; init: (body: unknown, signal: AbortSignal) => RequestInit; viaBridge: boolean } {
  const { bridge, settings } = useApp.getState();
  if (bridge && settings.preferBridge) return { url: `${bridge.conn.url}/bridge/${path}`, viaBridge: true, init: (b, signal) => ({ method: "POST", signal, headers: { "content-type": "application/json", authorization: `Bearer ${bridge.conn.token}`, "x-omniforge-bridge": "1" }, body: JSON.stringify(b) }) };
  return { url: `${apiBase()}/api/${path}`, viaBridge: false, init: (b, signal) => ({ method: "POST", signal, headers: { "content-type": "application/json" }, body: JSON.stringify(b) }) };
}

export function friendlyError(e: unknown): string {
  const m = (e as Error)?.message ?? String(e);
  if (/loopback|private|internal name|link-local|127\.0\.0\.1|localhost/i.test(m)) return `${m}\n\nLocal and private addresses can only be analysed with the OmniForge desktop companion (Settings → Desktop companion).`;
  if (/Failed to fetch|NetworkError|Load failed/i.test(m)) return "Could not reach the analysis service. Check your connection (or, on the hosted app, whether the deployment is up).";
  return m;
}

/* ------------------------------ websites ------------------------------ */

/**
 * A run that stops before the end only ever sent each page's address, status and title. Keep those, and say that is all
 * there is, instead of leaving an empty investigation. An empty hash marks a page whose content was not kept.
 */
export function stoppedEarly(inv: Investigation, pages: (LivePage & { from?: string })[], status: "cancelled" | "error"): Investigation {
  return {
    ...inv, status, finishedAt: new Date().toISOString(),
    pages: pages.map((p) => ({
      id: p.id, url: p.url, status: p.status, title: p.title, depth: p.depth, discoveredVia: p.via as Investigation["pages"][number]["discoveredVia"], discoveredFrom: p.from,
      contentType: "", bytes: 0, hash: "", ms: 0, links: [], scripts: [], styles: [], images: [], forms: [], headings: [], landmarks: [], meta: {},
      interactive: { buttons: 0, inputs: 0, dialogs: 0, links: 0 }, a11y: { imagesWithoutAlt: 0, inputsWithoutLabel: 0, hasLang: false, hasMain: false },
    })),
    limitations: [`${status === "cancelled" ? "Cancelled" : "Stopped by an error"} before it finished. Only the address, status and title of the ${pages.length} page(s) listed were kept: no content, sizes, evidence or findings. Re-run to complete it.`, ...inv.limitations],
  };
}
const keepPartial = (id: string, jobId: string, status: "cancelled" | "error") => {
  const st = useApp.getState();
  const inv = (st.project?.investigations as unknown as Investigation[] | undefined)?.find((i) => i.id === id);
  if (inv?.status === "running") st.patchInvestigation(id, stoppedEarly(inv, st.jobs[jobId]?.pages ?? [], status));
};

export async function analyzeWebsites(targets: string[], config: Partial<CrawlConfig> = {}, o: { name?: string; resume?: Investigation } = {}): Promise<string> {
  const app = useApp.getState();
  const jobId = uid("job");
  const abort = new AbortController();
  const cfg = { ...app.settings.crawl, ...config };
  const label = o.name ?? (targets.length > 1 ? `${new URL(targets[0]!).host} + ${targets.length - 1} more` : new URL(targets[0]!).host);
  app.startJob({ id: jobId, kind: "web", label, targets, abort });
  const ep = endpoint("analyze");
  app.logJob(jobId, `Starting analysis via ${ep.viaBridge ? "desktop companion" : "hosted service"}`);
  let stubId: string | undefined;
  (async () => {
    try {
      const res = await fetch(ep.url, ep.init({ targets, config: cfg, name: o.name }, abort.signal));
      if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error(j.error ?? `HTTP ${res.status}`); }
      let failure: string | undefined; // readSSE ignores what its callback throws, so the reason is raised after it returns
      await readSSE(res, (ev, d) => {
        const st = useApp.getState();
        if (ev === "update") {
          if (!stubId) {
            stubId = d.id;
            st.patchJob(jobId, { investigationId: d.id });
            st.saveInvestigation({ id: d.id, name: label, targets: targets.map((value) => ({ id: uid("tg"), kind: targets.length > 1 ? "urls" : "url", value, addedAt: new Date().toISOString() })), config: { ...(cfg as CrawlConfig) }, status: "running", startedAt: new Date().toISOString(), progress: 0, pages: [], assets: [], technologies: [], files: [], dependencies: [], endpoints: [], features: [], findings: [], evidence: [], graph: { nodes: [], edges: [] }, coverage: { score: 0, checks: [] }, limitations: [], questions: [], log: [] });
          }
          const cur = st.jobs[jobId];
          st.patchJob(jobId, { progress: d.progress, counts: d.counts, pages: [...(cur?.pages ?? []), ...d.pages].slice(-600), stage: d.progress < 0.55 ? "Crawling pages" : d.progress < 0.82 ? "Analysing assets" : "Interpreting" });
          for (const l of d.log ?? []) st.logJob(jobId, l.msg, l.level);
        } else if (ev === "done") {
          st.saveInvestigation(d as Investigation);
          st.patchJob(jobId, { status: "done", progress: 1, endedAt: Date.now(), investigationId: d.id, stage: "Done", counts: { pages: d.pages.length, assets: d.assets.length, evidence: d.evidence.length } });
          toast.success(`Analysis complete: ${d.pages.length} pages, ${d.technologies.length} technologies`);
        } else if (ev === "error") failure = String(d?.message ?? "The analysis failed");
      }, abort.signal);
      if (failure) throw new Error(failure);
      // thrown so the saved investigation is marked failed too, instead of showing "running" for ever
      if (useApp.getState().jobs[jobId]?.status === "running") throw new Error("The connection ended before the analysis finished.");
    } catch (e) {
      const st = useApp.getState();
      if ((e as Error).name === "AbortError") {
        if (stubId) keepPartial(stubId, jobId, "cancelled");
        return;
      }
      const msg = friendlyError(e);
      st.patchJob(jobId, { status: "error", error: msg, endedAt: Date.now() });
      st.logJob(jobId, msg, "error");
      if (stubId) keepPartial(stubId, jobId, "error");
    }
  })();
  return jobId;
}

/* ------------------------------ uploads ------------------------------ */

/** Run one file analysis in its own worker, so Cancel (or a crash, for example out of memory) ends it without touching another one. */
function analyzeInWorker(msg: { name: string; kind: string; origin: string; files: { path: string; data: ArrayBuffer }[] }, onProgress: (message: string) => void, signal: AbortSignal): Promise<Investigation> {
  const w = new Worker(new URL("./analysis.worker.ts", import.meta.url), { type: "module" });
  return new Promise<Investigation>((resolve, reject) => {
    signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
    if (signal.aborted) reject(new DOMException("Aborted", "AbortError"));
    w.onmessage = (e: MessageEvent) => {
      if (e.data.type === "progress") onProgress(e.data.message);
      else if (e.data.type === "done") resolve(e.data.inv);
      else if (e.data.type === "error") reject(new Error(e.data.message));
    };
    w.onerror = (e) => reject(new Error(`The analysis stopped unexpectedly${e.message ? `: ${e.message}` : ""}. Try fewer or smaller files.`));
    w.postMessage({ id: "files", ...msg }, msg.files.map((f) => f.data));
  }).finally(() => w.terminate());
}

export interface PickedFile { path: string; file: File }

/** Normalise <input type=file>, directory pickers and drag-drop (incl. folders) into path+File pairs. */
export async function collectFiles(items: DataTransferItemList | FileList | File[]): Promise<PickedFile[]> {
  const out: PickedFile[] = [];
  if ("length" in items && items.length && (items as FileList)[0] instanceof File) {
    for (const f of Array.from(items as FileList)) out.push({ path: (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name, file: f });
    return out;
  }
  const walk = async (entry: any, prefix: string): Promise<void> => {
    if (entry.isFile) await new Promise<void>((res) => entry.file((f: File) => { out.push({ path: prefix + f.name, file: f }); res(); }, () => res()));
    else if (entry.isDirectory) {
      const reader = entry.createReader();
      for (;;) {
        const batch: any[] = await new Promise((res) => reader.readEntries(res, () => res([])));
        if (!batch.length) break;
        for (const e of batch) { if (out.length > 30_000) return; if (!/^(node_modules|\.git)$/.test(e.name)) await walk(e, `${prefix}${entry.name}/`); }
      }
    }
  };
  const list = Array.from(items as DataTransferItemList);
  const entries = list.map((i) => (i as DataTransferItem).webkitGetAsEntry?.()).filter(Boolean);
  for (const e of entries) await walk(e, "");
  if (!entries.length) for (const i of list) { const f = (i as DataTransferItem).getAsFile?.(); if (f) out.push({ path: f.name, file: f }); }
  // folders dropped as a single directory come back prefixed with the directory name; strip a lone common root
  return out;
}

const MAX_FILES = 40_000;
export async function analyzeFiles(picked: PickedFile[], name?: string): Promise<string> {
  const app = useApp.getState();
  const jobId = uid("job");
  const label = name ?? (picked.length === 1 ? picked[0]!.path : `${picked.length} files`);
  const abort = new AbortController();
  app.startJob({ id: jobId, kind: "source", label, targets: picked.slice(0, 5).map((p) => p.path), abort });
  app.patchJob(jobId, { stage: "Reading files", progress: 0.1 });
  (async () => {
    try {
      const total = picked.reduce((n, p) => n + p.file.size, 0);
      if (total > 600_000_000) throw new Error("That is more than 600 MB. Analyse a smaller folder, or use the desktop companion for large trees.");
      const files: { path: string; data: ArrayBuffer }[] = [];
      for (const p of picked.slice(0, MAX_FILES)) { if (abort.signal.aborted) return; files.push({ path: p.path, data: await p.file.arrayBuffer() }); }
      const kind = picked.length === 1 ? "archive" : "folder";
      const inv = await analyzeInWorker({ name: label, kind, origin: label, files }, (message) => { useApp.getState().logJob(jobId, message); useApp.getState().patchJob(jobId, { stage: message, progress: 0.5 }); }, abort.signal);
      if (picked.length > MAX_FILES) inv.limitations.unshift(`Only the first ${MAX_FILES.toLocaleString("en")} of ${picked.length.toLocaleString("en")} files were analysed.`);
      useApp.getState().saveInvestigation(inv);
      useApp.getState().patchJob(jobId, { status: "done", progress: 1, endedAt: Date.now(), investigationId: inv.id, stage: "Done", counts: { pages: 0, assets: inv.files.length, evidence: inv.evidence.length } });
      toast.success(`Analysed ${inv.files.length} files · ${inv.technologies.length} technologies`);
    } catch (e) {
      if (abort.signal.aborted) return; // Cancel already marked the job
      useApp.getState().patchJob(jobId, { status: "error", error: (e as Error).message, endedAt: Date.now() });
    }
  })();
  return jobId;
}

/* ------------------------------ repositories ------------------------------ */

export interface RepoSummary { ok: true; url: string; ref: RepoRef; sha?: string; defaultBranch?: string; description?: string; stars?: number; isPrivate?: boolean; licenses: any[]; effective: { spdx: string; class: string; source: string }; files: number; bytes: number; skipped: number; languages: { language: string; files: number; lines: number }[]; frameworks: string[]; buildSystems: string[]; entrypoints: string[]; routes: number; components: number; dependencies: number; envVars: string[]; database: { kind: string; path: string; detail: string }[]; tree: string[] }
export type RepoResult = RepoSummary | { ok: false; url: string; error: string };
export interface RepoInspect { repos: RepoResult[]; assessment: Assessment | null }

export async function inspectRepos(urls: string[], o: { token?: string; purpose?: "clone" | "port" | "mesh" } = {}): Promise<RepoInspect> {
  const { bridge, settings } = useApp.getState();
  const useBridge = !!bridge && settings.preferBridge;
  const res = useBridge ? await bridge!.raw("POST", "/bridge/repo/inspect", { urls, token: o.token, purpose: o.purpose }) : await fetch(`${apiBase()}/api/repo/inspect`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ urls, token: tokenForService(o.token), purpose: o.purpose }) });
  const note = useBridge ? "" : withheldNote(o.token);
  if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error((j.error ?? `HTTP ${res.status}`) + note); }
  const out = (await res.json()) as RepoInspect; return note ? { ...out, repos: out.repos.map((r) => (r.ok ? r : { ...r, error: r.error + note })) } : out;
}

/** Download a repo's files (streamed NDJSON) into a snapshot usable by the Repo Rip engine. */
export async function fetchRepoSnapshot(url: string, o: { token?: string; onProgress?: (n: number, total: number) => void; signal?: AbortSignal } = {}): Promise<RepoSnapshot> {
  const { bridge, settings } = useApp.getState();
  const useBridge = !!bridge && settings.preferBridge;
  const res = useBridge ? await bridge!.raw("POST", "/bridge/repo/files", { url, token: o.token }, o.signal) : await fetch(`${apiBase()}/api/repo/files`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url, token: tokenForService(o.token) }), signal: o.signal });
  if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error((j.error ?? `HTTP ${res.status}`) + (useBridge ? "" : withheldNote(o.token))); }
  let header: any = null; const files: InputFile[] = [];
  await readNDJSON(res, (l) => { if (l.header) header = l.header; else { const bin = atob(l.b64); const u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i); files.push({ path: l.path, data: u8 }); o.onProgress?.(files.length, header?.count ?? 0); } });
  const ref = header?.ref ?? parseRepoRef(url);
  const snap = await snapshotFromFiles(ref, files, { method: header?.method ?? "tarball", sha: header?.sha, defaultBranch: header?.defaultBranch, description: header?.description, stars: header?.stars }, { subdir: undefined });
  snap.skipped.push(...(header?.skipped ?? []));
  return snap;
}

/**
 * Fetch one public page through the same crawler as Analyze (robots.txt respected, SSRF-guarded; hosted service or the
 * desktop companion) and return the result without saving an investigation. Used to pin a URL as a reference.
 */
export async function crawlPage(url: string, signal?: AbortSignal): Promise<Investigation> {
  const ep = endpoint("analyze");
  const res = await fetch(ep.url, ep.init({ targets: [url], config: { ...useApp.getState().settings.crawl, maxPages: 1 } }, signal ?? new AbortController().signal));
  if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error(friendlyError(new Error(j.error ?? `HTTP ${res.status}`))); }
  let done: Investigation | null = null; let failure: string | null = null;
  await readSSE(res, (ev, d) => { if (ev === "done") done = d as Investigation; else if (ev === "error") failure = String(d?.message ?? "The crawl failed"); }, signal);
  if (failure) throw new Error(friendlyError(new Error(failure)));
  if (!done) throw new Error("The connection ended before the page was fetched.");
  return done;
}

/* ------------------------------ desktop-only ------------------------------ */

export async function analyzeLocalFolder(rootId: string, label: string): Promise<string> {
  const app = useApp.getState(); const jobId = uid("job");
  const abort = new AbortController();
  app.startJob({ id: jobId, kind: "folder", label, targets: [label], abort });
  app.patchJob(jobId, { stage: "Reading folder", progress: 0.3 });
  try {
    const inv = await app.bridge!.post<Investigation>("/bridge/analyze-folder", { root: rootId }, abort.signal);
    if (abort.signal.aborted) return jobId;
    useApp.getState().saveInvestigation(inv);
    useApp.getState().patchJob(jobId, { status: "done", progress: 1, investigationId: inv.id, endedAt: Date.now(), counts: { pages: 0, assets: inv.files.length, evidence: inv.evidence.length } });
  } catch (e) { if (!abort.signal.aborted) useApp.getState().patchJob(jobId, { status: "error", error: (e as Error).message, endedAt: Date.now() }); }
  return jobId;
}

export async function inspectLocalPackage(rootId: string, rel: string, label: string): Promise<{ jobId: string; report?: any }> {
  const app = useApp.getState(); const jobId = uid("job");
  const abort = new AbortController();
  app.startJob({ id: jobId, kind: "package", label, targets: [label], abort });
  app.patchJob(jobId, { stage: "Inspecting package", progress: 0.3 });
  try {
    const r = await app.bridge!.post<{ report: any; investigation: Investigation | null }>("/bridge/inspect-package", { root: rootId, path: rel }, abort.signal);
    if (abort.signal.aborted) return { jobId };
    if (r.investigation) useApp.getState().saveInvestigation(r.investigation);
    useApp.getState().patchJob(jobId, { status: "done", progress: 1, investigationId: r.investigation?.id, endedAt: Date.now(), counts: { pages: 0, assets: r.report.files?.length ?? 0, evidence: 0 } });
    return { jobId, report: r.report };
  } catch (e) { if (!abort.signal.aborted) useApp.getState().patchJob(jobId, { status: "error", error: (e as Error).message, endedAt: Date.now() }); return { jobId }; }
}

export { parseRepoList, BridgeError };
