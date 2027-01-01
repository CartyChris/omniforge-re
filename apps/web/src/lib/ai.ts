/** Builds live providers from saved configs + vaulted keys; discovers models; bridges CLIs. */
import { allModels, applySteering, buildEditPrompt, chooseModel, cliChatPrompt, collect, configFromPreset, createProvider, executeGraph, governed, memoryFS, ModelHealth, parseEditReply, ProviderError, resilient, setGGUFEngineFactory, setWebLLMEngineFactory, UsageMeter, userContent, type AgentTask, type ChatEvent, type ChatRequest, type CommandRunner, type EditProposal, type EditRejection, type EditRequest, type ImageAttachment, type ModelInfo, type Provider, type ProviderConfig, type ProviderStatus, type RunContext, type Steering, type TaskKind, type WorkspaceFS } from "@omniforge/core";
import { enabledSkills } from "./skills";
import { mcpAgentTools } from "./mcp";
import { useApp } from "./store";
import { deltaFS } from "./deltaFS";
import { vault, VaultLocked } from "./vault";
import { smartFetch } from "./net";
import { readSSE } from "./bridge";
import { requestApproval } from "./approvals";
import type { LocalWorkspace } from "./localfs";
import { ggufClient } from "./gguf";
import { webllmClient } from "./webllm";
import { syntaxOf } from "./syntax";
import { toast } from "sonner";

// In-browser GPU models: the WebLLM provider talks to a worker that is only spawned when one of its models is actually used.
setWebLLMEngineFactory(() => webllmClient);
setGGUFEngineFactory(() => ggufClient);

export const meters = new Map<string, UsageMeter>();
export const keyName = (id: string) => `provider:${id}`;
/** Which models just failed (this session only): the next request starts with one that works. */
export const modelHealth = new ModelHealth();
const routing = () => { const { settings } = useApp.getState(); return { privacy: settings.localOnly ? "local-only" as const : "any" as const, optimise: settings.optimise, assignments: settings.assignments }; };
/** The prices a provider reports with its models. Without them nothing could be counted, and no limit would ever be reached. */
const pricesOf = (provider: string) => Object.fromEntries(useApp.getState().models.flatMap((m) => (m.provider === provider && m.pricePerMTok ? [[m.id, m.pricePerMTok] as const] : [])));
export const sessionCost = () => [...meters.values()].reduce((a, m) => a + m.costUsd, 0);
/** Settings → Spending cap per session: no further call to a model that costs money once it is reached. */
export const sessionCap = (p: Provider): Provider => ({
  id: p.id, kind: p.kind, label: p.label, local: p.local, listModels: (s) => p.listModels(s), health: (s) => p.health(s), embed: p.embed?.bind(p),
  async *chat(req) {
    const cap = useApp.getState().settings.maxCostUsd; const price = useApp.getState().models.find((m) => m.provider === p.id && m.id === req.model)?.pricePerMTok;
    const free = p.local || (price && price.input + price.output === 0);
    if (cap !== undefined && !free && sessionCost() >= cap) throw new ProviderError(`Cost limit of $${cap.toFixed(2)} for this session is reached ($${sessionCost().toFixed(4)} spent). Raise it in Settings → General → AI routing, or use a local or free model.`, undefined, p.id);
    yield* p.chat(req);
  },
});
/** Says once, wherever the request came from, that another model answered. */
const tellSwitch = (p: Provider): Provider => ({ id: p.id, kind: p.kind, label: p.label, local: p.local, listModels: p.listModels, health: p.health, embed: p.embed, async *chat(req) { try { for await (const e of p.chat(req)) { if (e.type === "switched") toast.info(`${e.label} is answering instead of ${e.from}`, { id: `switched:${e.from}`, description: `${e.from}: ${e.reason}. Settings → General → Backup models.` }); yield e; } } catch (e) { offerPaid(e); throw e; } } });
/** Nothing free could take over, but a paid model could: say so and let the user decide. Nothing is spent until they do. */
const offerPaid = (e: unknown) => {
  const m = e instanceof ProviderError ? e.offer : undefined; if (!m) return; const err = e as ProviderError; err.offer = undefined; // once
  const name = m.name ?? m.id; const price = m.pricePerMTok ? `$${m.pricePerMTok.input} in and $${m.pricePerMTok.output} out per million tokens` : "its price is not known here";
  err.message += `. ${name} could take over, but it may cost money: allow it in Settings → General → Paid backups`;
  toast.warning(`${name} can take over, but it may cost money`, { id: "paid-backup", duration: 30_000, description: `${price[0]!.toUpperCase()}${price.slice(1)}. Paid backups are off.`, action: { label: "Allow paid backups", onClick: () => { useApp.getState().patchSettings({ paidBackups: true }); toast.success("Paid backups are on. Send it again and a backup answers."); } } });
};
const fetcher = () => smartFetch(() => useApp.getState().bridge);

/** CLIs installed on the user's Mac, exposed as ordinary providers (runs through the bridge). */
export class BridgeCliProvider implements Provider {
  readonly kind = "openai-compat" as const; readonly local = false;
  constructor(private cliId: string, private name: string, private root?: string) {}
  get id() { return `cli:${this.cliId}`; } get label() { return this.name; }
  async listModels(): Promise<ModelInfo[]> { return [{ id: this.cliId, name: `${this.name} (agentic CLI)`, provider: this.id, capabilities: ["chat", "code", "reasoning"], capabilitySource: "reported", local: false }]; }
  async *chat(req: ChatRequest): AsyncGenerator<ChatEvent> {
    const b = useApp.getState().bridge; if (!b) throw new Error("Desktop companion is not connected.");
    const prompt = cliChatPrompt(req); // one-shot, text only; images are listed as omitted (the composer warns before sending)
    const res = await b.raw("POST", "/bridge/cli/run", { id: this.cliId, prompt, root: this.root }, req.signal);
    const q: ChatEvent[] = []; let wake: (() => void) | null = null; let done = false; let err: Error | null = null;
    readSSE(res, (ev, d) => { if (ev === "end") done = true; else if (ev === "error") err = new Error(d.message); else q.push(d as ChatEvent); wake?.(); }, req.signal).catch((e) => { err = e; }).finally(() => { done = true; wake?.(); });
    while (!done || q.length) { if (q.length) { yield q.shift()!; continue; } await new Promise<void>((r) => (wake = r)); }
    if (err) throw err;
  }
  async health(): Promise<ProviderStatus> { const t = Date.now(); try { const l = await useApp.getState().bridge!.get<any[]>("/bridge/cli"); const me = l.find((c) => c.id === this.cliId); return { ok: me?.status === "ready", latencyMs: Date.now() - t, version: me?.version, error: me?.status === "ready" ? undefined : `${this.name}: ${me?.status ?? "unavailable"}` }; } catch (e) { return { ok: false, latencyMs: Date.now() - t, error: (e as Error).message }; } }
}

export async function loadProviders(): Promise<{ providers: Provider[]; skipped: { provider: string; reason: string }[] }> {
  const { providers: cfgs, settings, bridgeInfo } = useApp.getState();
  const out: Provider[] = []; const skipped: { provider: string; reason: string }[] = [];
  const byId = new Map<string, Provider>();
  for (const c of cfgs.filter((x) => x.enabled !== false)) {
    if (settings.localOnly && !c.local) { skipped.push({ provider: c.label, reason: "Local-only mode is on" }); continue; }
    let key: string | undefined;
    try { key = await vault.get(keyName(c.id)); } catch (e) { skipped.push({ provider: c.label, reason: e instanceof VaultLocked ? "Vault is locked" : (e as Error).message }); continue; }
    const cfg: ProviderConfig = { ...c, apiKey: key };
    const meter = meters.get(c.id) ?? new UsageMeter(); meters.set(c.id, meter);
    const base = createProvider(cfg, fetcher());
    byId.set(c.id, base);
    out.push({ cfg, base, meter } as unknown as Provider);
  }
  // every provider counts its cost and keeps its limit; on top of that, a failing one is retried, continued or stood in for (core: resilience.ts)
  for (const o of out as any[]) byId.set(o.cfg.id, sessionCap(governed(o.base, { cfg: o.cfg, meter: o.meter, prices: pricesOf(o.cfg.id) })));
  const final: Provider[] = out.map((o: any) => tellSwitch(resilient(byId.get(o.cfg.id)!, { models: () => useApp.getState().models, providerFor: (m) => byId.get(m.provider), prefs: routing, backups: () => useApp.getState().settings.backups ?? "any", paid: () => useApp.getState().settings.paidBackups === true, fallbackProviderId: o.cfg.fallbackProviderId, health: modelHealth })));
  if (bridgeInfo && useApp.getState().bridge) for (const c of bridgeInfo.clis.filter((x: any) => x.status === "ready" && !x.agentOnly)) final.push(new BridgeCliProvider(c.id, c.name));
  return { providers: final, skipped };
}

export async function refreshModels() {
  useApp.setState({ modelsLoading: true });
  modelHealth.clear(); // a key or an address may just have been put right
  const { providers, skipped } = await loadProviders();
  const r = await allModels(providers);
  useApp.getState().setModels(r.models, [...skipped.map((s) => ({ provider: s.provider, error: s.reason })), ...r.errors]);
  return r;
}

export async function testProvider(cfg: ProviderConfig, key?: string): Promise<ProviderStatus & { models?: number }> {
  const p = createProvider({ ...cfg, apiKey: key }, fetcher());
  return p.health();
}

export function newProviderConfig(presetId: string, o: Partial<ProviderConfig> = {}): ProviderConfig { return configFromPreset(presetId, o); }

/** Pick the model for a task using the user's routing prefs. */
export function pickModel(task: TaskKind): { model: ModelInfo; reasons: string[] } | null {
  const { models, settings } = useApp.getState();
  const c = chooseModel(task, models, { privacy: settings.localOnly ? "local-only" : "any", optimise: settings.optimise, assignments: settings.assignments });
  return c ? { model: c.model, reasons: c.reasons } : null;
}

/** Run a one-shot prompt against whatever model suits the task. */
/** `steering` (optional) adjusts temperature, output budget, reasoning, persona, system prompt and notes — see steering.ts. */
/** `images` are sent as image parts (vision models); `model` overrides the routed choice for this one call (e.g. a vision model). */
export async function ask(task: TaskKind, prompt: string, o: { system?: string; json?: boolean; signal?: AbortSignal; onText?: (t: string) => void; maxTokens?: number; steering?: Steering; images?: ImageAttachment[]; model?: ModelInfo } = {}) {
  const pick = o.model ? { model: o.model, reasons: ["chosen for this request"] } : pickModel(task); if (!pick) throw new Error("No model is available. Connect a provider in AI Studio (or install a local model).");
  const { providers } = await loadProviders();
  const prov = providers.find((p) => p.id === pick.model.provider); if (!prov) throw new Error(`Provider ${pick.model.provider} is not available.`);
  let text = "";
  const r = await collect((async function* () { for await (const e of prov.chat(applySteering({ model: pick.model.id, system: o.system, messages: [{ role: "user", content: userContent(prompt, o.images) }], signal: o.signal, json: o.json, maxTokens: o.maxTokens ?? 4096 }, o.steering, pick.model, prov.kind))) { if (e.type === "text") o.onText?.((text += e.text)); yield e; } })());
  return { text: r.text, model: pick.model, usage: r.usage };
}

/**
 * Ask the code model for a replacement of ONE file. Returns a proposal (never writes anything) or the reason it cannot be trusted.
 * The output budget scales with the file so a long file is not silently cut off — and a cut-off reply is rejected by parseEditReply.
 */
export async function proposeEdit(req: EditRequest, o: { signal?: AbortSignal; onText?: (t: string) => void; images?: ImageAttachment[]; context?: string; model?: ModelInfo } = {}): Promise<(EditProposal & { model: ModelInfo }) | EditRejection> {
  const { system, prompt } = buildEditPrompt(req);
  const pick = o.model ? { model: o.model } : pickModel("code"); if (!pick) throw new Error("No model is available. Connect a provider in AI Studio (or start a local model).");
  const want = Math.ceil(req.content.length / 2.8) + 1500;
  // attached text files (already fenced as untrusted) go before the edit prompt; images ride along as image parts
  const r = await ask("code", o.context ? `${o.context}\n\n${prompt}` : prompt, { system, signal: o.signal, onText: o.onText, images: o.images, model: o.model, maxTokens: Math.max(4096, Math.min(want, pick.model.maxOutput ?? 16_000, 32_000)) });
  const parsed = parseEditReply(r.text, req.content);
  return parsed.ok ? { ...parsed, model: r.model } : parsed;
}

/* ---------------- workspace FS + runner for agents ---------------- */

/** The open project's workspace for an agent run: only the run's own changes are applied, always to the project it started in (see deltaFS). */
export function projectFS(runId?: string): WorkspaceFS & { flush(): Promise<void> } {
  const id = useApp.getState().project?.id;
  return deltaFS({
    current: () => { const p = useApp.getState().project; return p && p.id === id ? p.workspace.files : undefined; },
    apply: (fn) => (id ? useApp.getState().updateProject(id, (p) => ({ ...p, workspace: { ...p.workspace, files: fn(p.workspace.files) } }), runId) : undefined),
  });
}

/** Commands run only on the user's computer, in an approved folder, after explicit approval of EACH command. */
export function bridgeRunner(rootId: string): CommandRunner | undefined {
  const b = useApp.getState().bridge; if (!b) return undefined;
  return {
    async run(cmd, o) {
      const meta = await b.post<{ id: string }>("/bridge/jobs", { root: rootId, shell: true, command: cmd, timeoutMs: o.timeoutMs });
      let out = ""; let code = 1;
      const res = await b.raw("GET", `/bridge/jobs/${meta.id}/stream`, undefined, o.signal);
      await readSSE(res, (ev, d) => { if (ev === "line") out += d.text + "\n"; else if (ev === "end") code = d.code ?? (d.state === "done" ? 0 : 1); });
      return { code, output: out };
    },
  };
}

export async function runPlan(tasks: AgentTask[], o: { onUpdate: (t: AgentTask[]) => void; signal?: AbortSignal; rootId?: string; local?: LocalWorkspace; brief?: string; concurrency?: number; skip?: Set<string>; steering?: Steering; /** mission state + pinned references (1.6) */ grounding?: string; images?: ImageAttachment[]; references?: { name: string; text: string }[]; /** the tracked run (lib/planRun): file changes are attributed to it in History */ runId?: string }) {
  const { providers } = await loadProviders();
  const fs = o.local?.fs ?? projectFS(o.runId);
  const ctx: RunContext = {
    tools: { fs, writes: [], deletes: [], syntax: syntaxOf, extra: await mcpAgentTools(), runner: o.local?.runner ?? (o.rootId ? bridgeRunner(o.rootId) : undefined), approve: (cmd) => requestApproval({ kind: "command", title: "Run this command?", detail: "An AI agent wants to run a command in your project folder.", command: cmd, danger: /rm\s|sudo|curl[^|]*\|\s*(ba)?sh|chmod|mkfs|dd\s/.test(cmd) }, o.signal) },
    providerFor: (m) => providers.find((p) => p.id === m.provider),
    models: useApp.getState().models, prefs: { privacy: useApp.getState().settings.localOnly ? "local-only" : "any", optimise: useApp.getState().settings.optimise, assignments: useApp.getState().settings.assignments },
    projectBrief: o.brief, grounding: o.grounding, signal: o.signal, skills: await enabledSkills(), steering: o.steering, images: o.images, references: o.references,
  };
  const res = await executeGraph(tasks, ctx, { onUpdate: o.onUpdate, signal: o.signal, concurrency: o.concurrency ?? 3, skip: o.skip });
  await (fs as { flush(): void | Promise<void> }).flush();
  return res;
}
export { memoryFS };
