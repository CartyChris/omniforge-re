import { create } from "zustand";
import { toast } from "sonner";
import { createProject, exportProject as coreExport, importProject as coreImport, projectStats, upsertInvestigation, type CrawlConfig, type Investigation, type LogEntry, type ModelInfo, type Project, type ProviderConfig, type TaskKind, DEFAULT_CRAWL } from "@omniforge/core";
import { db, ls } from "./storage";
import { applyTheme, resolveTheme, themeVars } from "./themes";
import { applyGlass } from "./glass";
import { Bridge, desktopLog, isTauri, probe, tauriBridge, type BridgeConn } from "./bridge";
import { debounce } from "./utils";
import { appLog } from "./log";
import { audit } from "./audit";
import { journal, recordWorkspaceChange, withActor } from "./trace";
import { applyRecovered, reconcileFinished, recoverInterrupted, recoverStored } from "./recovery";
import { onRunFinished } from "./runs";

export interface ProjectIndexItem { id: string; name: string; updatedAt: string; stats: ReturnType<typeof projectStats>; localOnly: boolean }
export interface LivePage { id: string; url: string; status: number; title: string; depth: number; via: string }
export interface LiveJob {
  id: string; kind: "web" | "source" | "repo" | "rea" | "folder" | "package"; label: string; targets: string[]; status: "running" | "done" | "error" | "cancelled";
  progress: number; counts: { pages: number; assets: number; evidence: number }; log: LogEntry[]; pages: LivePage[]; startedAt: number; endedAt?: number; error?: string; investigationId?: string; abort?: AbortController; stage?: string;
}
export interface Settings {
  /** dark/light mode (derived from themeId; the editor, previews and graph follow it) */
  theme: "dark" | "light"; /** palette id from lib/themes (or "system") */ themeId?: string; /** accent id from lib/themes; null = the theme's own */ accent?: string | null;
  localOnly: boolean; optimise: "quality" | "cost" | "latency"; assignments: Partial<Record<TaskKind, string>>;
  defaultStack: string; crawl: Partial<CrawlConfig>; onboarded: boolean; bridgeUrl: string; preferBridge: boolean; autoOpenResults: boolean; sidebarExpanded: boolean; /** confetti burst when an analysis finishes */ celebrations: boolean;
  github: { login?: string }; vercel: { teamId?: string }; maxCostUsd?: number;
  /** Hardware Lab → Connected devices: the sensing methods the user allowed (revocable) and whether to watch for plug/unplug */
  sensing?: Partial<Record<string, boolean>>; sensingLive?: boolean;
  /** custom accent colour (used when accent is "custom") and background tint (null/absent = none); see lib/themes */ customAccent?: string; bgTint?: string | null;
  /** app background (lib/backgrounds; absent = "none"), how strongly it shows (0–100) and whether it moves */ background?: string; bgIntensity?: number; bgMotion?: boolean;
  /** glass panels (lib/glass; absent = "off") and how see-through they are (0–100) */ glass?: string; glassStrength?: number;
}
const userColours = (s: Partial<Settings>) => ({ customAccent: s.customAccent, tint: s.bgTint });
/** Glass depends on the resolved theme colours (its opacity floor is worked out from them), so it is re-applied with the theme. */
const glassFor = (s: Settings) => applyGlass(themeVars(s.themeId, s.accent, userColours(s)), s.glass, s.glassStrength);
export const DEFAULT_SETTINGS: Settings = {
  theme: "dark", localOnly: false, optimise: "quality", assignments: {}, defaultStack: "react-vite", crawl: { mode: "domain", maxDepth: 3, maxPages: 40, concurrency: 4, delayMs: 150, fetchAssets: true, respectRobots: true, followSitemaps: true, includeSubdomains: false, inspectExternal: false, render: false },
  onboarded: false, bridgeUrl: "http://127.0.0.1:4455", preferBridge: true, autoOpenResults: true, sidebarExpanded: false, celebrations: true, github: {}, vercel: {},
};

export interface BridgeInfo { version: string; system: { platform: string; arch: string; nativeArch: string; appleSilicon: boolean; rosetta: boolean; cpus: number; memTotalGB: number; memFreeGB: number; hostname: string }; tools: { id: string; name: string; category: string; status: string; path?: string; version?: string; detail?: string; install?: string }[]; clis: any[]; runtimes: { services: any[]; mlx: { available: boolean; detail: string } }; rea: any; chrome: string | null; roots: { id: string; label: string; writable: boolean; path?: string }[] }

interface State {
  ready: boolean;
  settings: Settings;
  projects: ProjectIndexItem[];
  project: Project | null;
  providers: ProviderConfig[];
  models: ModelInfo[];
  modelErrors: { provider: string; error: string }[];
  modelsLoading: boolean;
  jobs: Record<string, LiveJob>;
  bridge: Bridge | null;
  bridgeState: "none" | "checking" | "connected" | "lost";
  bridgeInfo: BridgeInfo | null;
  bridgeError: string | null;
  init(): Promise<void>;
  patchSettings(p: Partial<Settings>): void;
  // projects
  newProject(name: string): Promise<Project>;
  openProject(id: string): Promise<void>;
  deleteProject(id: string): Promise<void>;
  mutate(fn: (p: Project) => Project): void;
  /** Update a project by id: the open one through mutate, otherwise the saved copy (so a run that started in one project never writes into another). */
  updateProject(id: string, fn: (p: Project) => Project, runId?: string): Promise<void>;
  importProjectFile(bytes: Uint8Array | string): Promise<void>;
  exportActive(): Uint8Array | null;
  // investigations
  saveInvestigation(inv: Investigation): void;
  removeInvestigation(id: string): void;
  /** star/tag an investigation (user metadata only) */
  patchInvestigation(id: string, p: Partial<Pick<Investigation, "pinned" | "tags">>): void;
  // jobs
  startJob(j: Omit<LiveJob, "startedAt" | "log" | "pages" | "counts" | "progress" | "status">): LiveJob;
  patchJob(id: string, p: Partial<LiveJob>): void;
  logJob(id: string, msg: string, level?: LogEntry["level"]): void;
  cancelJob(id: string): void;
  dismissJob(id: string): void;
  // providers
  setProviders(p: ProviderConfig[]): void;
  setModels(m: ModelInfo[], errors: { provider: string; error: string }[]): void;
  // bridge
  connectBridge(c: BridgeConn): Promise<void>;
  disconnectBridge(): void;
  refreshBridge(force?: boolean): Promise<void>;
}

/** Put an item first in the stored project list, keeping projects another open tab added. */
const putIndex = (item: ProjectIndexItem) => db.update<ProjectIndexItem[]>("projects:index", (cur) => [item, ...(cur ?? useApp.getState().projects).filter((i) => i.id !== item.id)]);
/** projects deleted in this tab: a save still on its way must not bring them back */
const deleted = new Set<string>();
let saving: Promise<unknown> = Promise.resolve();
const saveProject = async (p: Project) => {
  if (deleted.has(p.id)) return;
  await db.set(`project:${p.id}`, p);
  if (deleted.has(p.id)) { await db.del(`project:${p.id}`); return; }
  const projects = await putIndex({ id: p.id, name: p.name, updatedAt: p.updatedAt, stats: projectStats(p), localOnly: p.localOnly });
  useApp.setState({ projects });
};
const persistProject = debounce((p: Project) => { saving = saveProject(p).catch((e) => appLog.push("error", "storage", (e as Error).message)); }, 500);
/** Save the open project's latest edits now. The delayed save holds one project, so call this before switching to another. */
const saveNow = async () => { persistProject.flush(); await saving; };

export const useApp = create<State>((set, get) => ({
  ready: false, settings: DEFAULT_SETTINGS, projects: [], project: null, providers: [], models: [], modelErrors: [], modelsLoading: false, jobs: {}, bridge: null, bridgeState: "none", bridgeInfo: null, bridgeError: null,

  async init() {
    if (get().ready) return;
    const settings = { ...DEFAULT_SETTINGS, ...ls.get<Partial<Settings>>("omniforge.settings", {}) };
    settings.themeId ??= settings.theme;
    settings.theme = applyTheme(settings.themeId, settings.accent, userColours(settings)); glassFor(settings);
    // "system" follows the OS live
    if (typeof matchMedia === "function") matchMedia("(prefers-color-scheme: light)").addEventListener("change", () => { const st = get().settings; if (st.themeId === "system") { const next = { ...st, theme: applyTheme("system", st.accent, userColours(st)) }; glassFor(next); set({ settings: next }); } });
    const providers = ls.get<ProviderConfig[]>("omniforge.providers", []);
    let projects = (await db.get<ProjectIndexItem[]>("projects:index")) ?? [];
    let project: Project | null = null;
    const activeId = ls.raw("omniforge.activeProject");
    const id = projects.find((p) => p.id === activeId)?.id ?? projects[0]?.id;
    if (id) project = (await db.get<Project>(`project:${id}`)) ?? null;
    if (!project) { project = createProject("My workspace"); await db.set(`project:${project.id}`, project); projects = [{ id: project.id, name: project.name, updatedAt: project.updatedAt, stats: projectStats(project), localOnly: false }, ...projects]; await db.set("projects:index", projects); }
    // crash/refresh recovery: anything that was still "running" is now "interrupted" (resumable), never lost
    if (project.investigations.some((i) => (i as Investigation).status === "running")) {
      project = { ...project, investigations: project.investigations.map((i) => ((i as Investigation).status === "running" ? ({ ...(i as Investigation), status: "interrupted", finishedAt: new Date().toISOString() } as unknown as typeof i) : i)) };
      await db.set(`project:${project.id}`, project);
    }
    // runs a closed, crashed or reloaded page left unfinished: their answers so far go back into their chats, marked interrupted
    try { project = await recoverInterrupted(project, await journal.recover()); } catch (e) { appLog.push("warn", "recovery", (e as Error).message); }
    // answers that finished but whose project save was lost (reloaded or closed a moment after the answer ended): the journal has them
    try { project = await reconcileFinished(project, await journal.endedSince(Date.now() - 7 * 86_400_000)); } catch (e) { appLog.push("warn", "recovery", (e as Error).message); }
    ls.setRaw("omniforge.activeProject", project.id);
    set({ settings, providers, projects, project, ready: true });
    // a page that crashed (no pagehide) still looks alive for a few seconds: check again once it has gone quiet
    setTimeout(() => void (async () => {
      try {
        const late = await journal.recover(); if (!late.length) return;
        await recoverStored(get().project?.id, late);
        if (get().project) get().mutate((p) => applyRecovered(p, late));
      } catch (e) { appLog.push("warn", "recovery", (e as Error).message); }
    })(), 16_000);
    // bridge: desktop app first, else a previously paired companion
    set({ bridgeState: "checking" });
    if (isTauri()) {
      try { const t = await tauriBridge(); if (t) { await get().connectBridge(t); set({ bridgeError: null }); return; } }
      catch (e) { const msg = (e as Error)?.message ?? String(e); desktopLog(`UI could not reach the engine: ${msg} [origin ${location.origin}]`); appLog.push("error", "desktop", msg); set({ bridgeState: "lost", bridgeError: msg }); return; }
    }
    const saved = ls.get<BridgeConn | null>("omniforge.bridge", null);
    if (saved && (!saved.expiresAt || saved.expiresAt > Date.now())) {
      const p = await probe(saved.url);
      if (p) { await get().connectBridge(saved); return; }
    }
    set({ bridgeState: "none" });
  },

  patchSettings(p) {
    const prev = get().settings;
    const settings = { ...prev, ...p };
    // choosing a palette sets the mode; the quick dark/light toggle picks that mode's default palette
    if (p.themeId !== undefined) settings.theme = resolveTheme(p.themeId).mode;
    else if (p.theme && p.theme !== prev.theme) settings.themeId = p.theme;
    if (p.localOnly !== undefined && p.localOnly !== prev.localOnly) void audit(p.localOnly ? "local-only mode enabled" : "local-only mode disabled");
    // keep the last few configurations so "Restore previous settings" can undo a change (settings never contain secrets)
    if (JSON.stringify(prev) !== JSON.stringify(settings)) ls.set("omniforge.settings.history", [prev, ...ls.get<Settings[]>("omniforge.settings.history", [])].slice(0, 8));
    ls.set("omniforge.settings", settings);
    const themed = p.theme !== undefined || p.themeId !== undefined || p.accent !== undefined || "customAccent" in p || "bgTint" in p;
    if (themed) settings.theme = applyTheme(settings.themeId, settings.accent, userColours(settings));
    if (themed || "glass" in p || "glassStrength" in p) glassFor(settings);
    set({ settings });
  },

  async newProject(name) {
    await saveNow();
    const p = createProject(name, { localOnly: get().settings.localOnly });
    await db.set(`project:${p.id}`, p);
    const item: ProjectIndexItem = { id: p.id, name: p.name, updatedAt: p.updatedAt, stats: projectStats(p), localOnly: p.localOnly };
    const projects = await putIndex(item);
    ls.setRaw("omniforge.activeProject", p.id); set({ projects, project: p });
    return p;
  },
  async openProject(id) { await saveNow(); const p = await db.get<Project>(`project:${id}`); if (p) { ls.setRaw("omniforge.activeProject", id); set({ project: p }); } },
  async deleteProject(id) {
    void audit("project deleted", get().projects.find((p) => p.id === id)?.name ?? id);
    await saveNow(); deleted.add(id);
    await db.del(`project:${id}`);
    let projects = await db.update<ProjectIndexItem[]>("projects:index", (cur) => (cur ?? get().projects).filter((p) => p.id !== id));
    if (get().project?.id === id) { if (projects[0]) await get().openProject(projects[0].id); else { const n = await get().newProject("My workspace"); projects = get().projects; void n; } }
    set({ projects });
  },
  mutate(fn) {
    const cur = get().project; if (!cur) return;
    const next = { ...fn(cur), updatedAt: new Date().toISOString() };
    set({ project: next }); persistProject(next);
    // every file change is traced (History): which run made it, or the user, and each version's content
    if (next.id === cur.id && next.workspace.files !== cur.workspace.files) { try { recordWorkspaceChange(cur.id, cur.workspace.files, next.workspace.files); } catch { /* tracing must never block an edit */ } }
  },
  async updateProject(id, fn, runId) {
    if (get().project?.id === id) { withActor(runId, () => get().mutate(fn)); return; }
    await saveNow();
    const cur = await db.get<Project>(`project:${id}`); if (!cur) throw new Error("That project no longer exists.");
    const next = { ...fn(cur), updatedAt: new Date().toISOString() };
    await db.set(`project:${id}`, next);
    if (next.workspace.files !== cur.workspace.files) { try { withActor(runId, () => recordWorkspaceChange(id, cur.workspace.files, next.workspace.files)); } catch { /* tracing must never block an edit */ } }
    const item: ProjectIndexItem = { id, name: next.name, updatedAt: next.updatedAt, stats: projectStats(next), localOnly: next.localOnly };
    const projects = await putIndex(item); set({ projects });
  },
  async importProjectFile(bytes) {
    const p = coreImport(bytes);
    void audit("project imported", p.name);
    await saveNow(); deleted.delete(p.id);
    await db.set(`project:${p.id}`, p);
    const item: ProjectIndexItem = { id: p.id, name: p.name, updatedAt: p.updatedAt, stats: projectStats(p), localOnly: p.localOnly };
    const projects = await putIndex(item);
    ls.setRaw("omniforge.activeProject", p.id); set({ projects, project: p });
  },
  exportActive() { const p = get().project; if (p) void audit("project exported", p.name); return p ? coreExport(p) : null; },

  saveInvestigation(inv) { get().mutate((p) => upsertInvestigation(p, inv)); },
  patchInvestigation(id, patch) { get().mutate((p) => ({ ...p, investigations: p.investigations.map((i) => ((i as Investigation).id === id ? ({ ...(i as Investigation), ...patch } as unknown as typeof i) : i)) })); },
  removeInvestigation(id) { get().mutate((p) => ({ ...p, investigations: p.investigations.filter((i) => (i as Investigation).id !== id) })); },

  startJob(j) {
    void audit("analysis started", `${j.kind}: ${j.targets.slice(0, 3).join(", ")}${j.targets.length > 3 ? ` +${j.targets.length - 3}` : ""}`);
    const job: LiveJob = { ...j, status: "running", progress: 0, counts: { pages: 0, assets: 0, evidence: 0 }, log: [], pages: [], startedAt: Date.now() };
    set((s) => ({ jobs: { ...s.jobs, [job.id]: job } }));
    return job;
  },
  patchJob(id, p) {
    const was = get().jobs[id]?.status;
    set((s) => (s.jobs[id] ? { jobs: { ...s.jobs, [id]: { ...s.jobs[id]!, ...p } } } : s));
    // a job that just finished successfully → the Celebrate overlay (if enabled) plays a short burst
    if (p.status === "done" && was && was !== "done" && typeof window !== "undefined") window.dispatchEvent(new CustomEvent(CELEBRATE_EVENT));
  },
  logJob(id, msg, level = "info") { if (level !== "info") appLog.push(level, `job:${get().jobs[id]?.kind ?? "?"}`, msg); set((s) => (s.jobs[id] ? { jobs: { ...s.jobs, [id]: { ...s.jobs[id]!, log: [...s.jobs[id]!.log.slice(-300), { t: new Date().toISOString(), level, msg }] } } } : s)); },
  cancelJob(id) { const j = get().jobs[id]; j?.abort?.abort(); get().patchJob(id, { status: "cancelled", endedAt: Date.now() }); },
  dismissJob(id) { set((s) => { const { [id]: _, ...rest } = s.jobs; return { jobs: rest }; }); },

  setProviders(providers) { ls.set("omniforge.providers", providers.map(({ apiKey: _k, ...r }) => r)); set({ providers: providers.map(({ apiKey: _k, ...r }) => r) }); },
  setModels(models, modelErrors) { set({ models, modelErrors, modelsLoading: false }); },

  async connectBridge(c) {
    const bridge = new Bridge(c);
    set({ bridge, bridgeState: "checking" });
    try {
      const info = await bridge.get<BridgeInfo>("/bridge/info");
      if (c.kind === "session") ls.set("omniforge.bridge", c);
      set({ bridgeInfo: info, bridgeState: "connected" });
      appLog.push("info", "bridge", `connected to ${c.url} (v${info.version})`);
    } catch (e) {
      appLog.push("error", "bridge", `connection failed: ${(e as Error).message}`);
      set({ bridge: null, bridgeInfo: null, bridgeState: "lost" });
      if (c.kind === "session") ls.set("omniforge.bridge", null);
      throw e;
    }
  },
  disconnectBridge() { ls.set("omniforge.bridge", null); set({ bridge: null, bridgeInfo: null, bridgeState: "none" }); },
  async refreshBridge(force) {
    const b = get().bridge; if (!b) return;
    try { set({ bridgeInfo: await b.get<BridgeInfo>(`/bridge/info${force ? "?refresh=1" : ""}`), bridgeState: "connected" }); }
    catch { set({ bridgeState: "lost" }); toast.error("Lost connection to the desktop companion"); }
  },
}));

// a finished AI run is saved at once, not after the usual short delay, so a reload right after an answer cannot lose it
onRunFinished(() => persistProject.flush());
if (typeof window !== "undefined") { const flush = () => persistProject.flush(); window.addEventListener("pagehide", flush); document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flush(); }); }

export const CELEBRATE_EVENT = "omniforge:celebrate";
export const useBridge = () => useApp((s) => s.bridge);
export const isDesktop = isTauri;
export { DEFAULT_CRAWL };
