/**
 * Plugins (Claude Code plugin format) installed into this browser: their skills join the enabled skills, their commands appear in the
 * AI Chat `/` menu as `/plugin:command`, their agents are personas (see `pluginPersonas`), and their MCP servers join the agent MCP list
 * switched OFF, so each still needs the usual explicit approval. Plugins are untrusted: nothing in them is ever executed.
 */
import { MCP_PRESETS, parsePluginBundle, parseRepoRef, pluginsOf, readZip, type McpServerSpec, type PluginBundle, type PluginFileInput, type PluginSource, type SavedPrompt, type SkillPack } from "@omniforge/core";
import { db, ls } from "./storage";
import { audit } from "./audit";
import { fetchRepoSnapshot, type PickedFile } from "./analyze";

const KEY = "plugins:installed";
/** Mirror of the enabled plugins' commands, read synchronously by the chat composer. */
export const PLUGIN_PROMPTS_KEY = "omniforge.chat.pluginPrompts";
export type InstalledPlugin = Omit<PluginBundle, "marketplace"> & { id: string; enabled: boolean; installedAt: number };
export interface PluginPersona { id: string; name: string; plugin: string; description: string; prompt: string; model?: string; tools?: string[] }

let cache: InstalledPlugin[] | null = null; const subs = new Set<() => void>();
export async function installedPlugins(): Promise<InstalledPlugin[]> { return (cache ??= (await db.get<InstalledPlugin[]>(KEY)) ?? []); }
export const subscribePlugins = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
async function save(list: InstalledPlugin[]) {
  cache = list; await db.set(KEY, list);
  ls.set(PLUGIN_PROMPTS_KEY, promptsOf(list));
  subs.forEach((f) => f());
}
const enabled = (list: InstalledPlugin[]) => list.filter((p) => p.enabled);
const promptsOf = (list: InstalledPlugin[]): SavedPrompt[] => enabled(list).flatMap((p) => p.commands.map((c) => ({ name: `${p.plugin.name}:${c.name}`, text: c.template, description: c.description })));

/** Skills of enabled plugins (name collisions: built-in and imported skills win; see lib/skills). */
export async function pluginSkills(): Promise<(SkillPack & { origin: string })[]> { return enabled(await installedPlugins()).flatMap((p) => p.skills.map((s) => ({ ...s, origin: `Plugin: ${p.plugin.name}` }))); }
/** Slash prompts of enabled plugins, namespaced `plugin:command` (synchronous: read from the mirror). */
export const pluginPrompts = (): SavedPrompt[] => { const v = ls.get<SavedPrompt[]>(PLUGIN_PROMPTS_KEY, []); return Array.isArray(v) ? v.filter((p) => p && typeof p.name === "string" && typeof p.text === "string") : []; };
/** Agent personas of enabled plugins, for a persona/steering picker to offer. Their prompts are third-party text: show them before use. */
export async function pluginPersonas(): Promise<PluginPersona[]> {
  return enabled(await installedPlugins()).flatMap((p) => p.agents.map((a) => ({ id: `${p.plugin.name}:${a.name}`, name: a.name, plugin: p.plugin.name, description: a.description, prompt: a.prompt, model: a.model, tools: a.tools })));
}
/** Valid MCP servers of enabled plugins (never enabled for agents by installing; the user switches each on and approves its tools). */
export async function pluginMcpServers(): Promise<McpServerSpec[]> { return enabled(await installedPlugins()).flatMap((p) => p.mcpServers.flatMap((s) => (s.spec ? [s.spec] : []))); }

/* ------------------------------ preview ------------------------------ */

const MAX_UPLOAD = 20_000_000;
const decode = (u8: Uint8Array) => new TextDecoder("utf-8", { fatal: false }).decode(u8);
const textual = (path: string, u8: Uint8Array) => u8.byteLength <= 600_000 && !/\.(?:png|jpe?g|gif|webp|ico|pdf|zip|gz|tgz|woff2?|ttf|otf|mp[34]|wasm|exe|dll|so|dylib|bin)$/i.test(path);

/** Preview a plugin uploaded as a .zip, a folder (webkitdirectory / drag-drop) or loose files. Nothing is installed yet. */
export async function previewUpload(files: (File | PickedFile)[]): Promise<PluginBundle> {
  const entries: PluginFileInput[] = []; let total = 0;
  for (const x of files) {
    const f = x instanceof File ? x : x.file; const path = x instanceof File ? ((f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name) : x.path;
    total += f.size; if (total > MAX_UPLOAD) throw new Error("Plugin uploads are limited to 20 MB.");
    if (/\.zip$/i.test(f.name)) { const z = readZip(new Uint8Array(await f.arrayBuffer()), { maxTotalBytes: MAX_UPLOAD }); for (const e of z.entries) if (textual(e.path, e.data)) entries.push({ path: e.path, text: decode(e.data) }); }
    else if (textual(path, new Uint8Array(0)) && f.size <= 600_000) entries.push({ path, text: await f.text() });
  }
  const name = files.length === 1 ? (files[0] instanceof File ? files[0].name : files[0]!.path).replace(/\.zip$/i, "") : undefined;
  return parsePluginBundle(entries, { kind: "upload" }, { name });
}

/** Download a public GitHub repository through the app's server (SSRF-guarded) and preview it as a plugin; records the commit sha. */
export async function previewGithub(input: string, subdir = "", signal?: AbortSignal): Promise<PluginBundle> {
  const ref = parseRepoRef(input.trim());
  if (ref.host !== "github") throw new Error("Enter a GitHub repository (owner/repo or https://github.com/owner/repo).");
  const snap = await fetchRepoSnapshot(input.trim(), { signal });
  const entries = snap.files.filter((f) => textual(f.path, f.data)).map((f) => ({ path: f.path, text: decode(f.data) }));
  const source: PluginSource = { kind: "github", url: ref.webUrl, ...(snap.ref.ref ?? ref.ref ? { ref: snap.ref.ref ?? ref.ref } : snap.defaultBranch ? { ref: snap.defaultBranch } : {}), ...(snap.sha ? { sha: snap.sha } : {}) };
  return parsePluginBundle(entries, source, { name: ref.repo, subdir: subdir.trim().replace(/^\/+|\/+$/g, "") }); // a /tree/<ref>/<dir> URL is already narrowed by the snapshot
}

/* ------------------------------ install / manage ------------------------------ */

/** Install every plugin in a previewed bundle (a marketplace installs each listed plugin). Re-installing a name replaces it. */
export async function installPlugins(b: PluginBundle): Promise<InstalledPlugin[]> {
  const add = pluginsOf(b).map(({ marketplace: _m, ...p }) => ({ ...p, problems: [...(b.marketplace ? b.problems : []), ...p.problems], id: p.plugin.name, enabled: true, installedAt: Date.now() }));
  const names = new Set(add.map((p) => p.id));
  await save([...(await installedPlugins()).filter((p) => !names.has(p.id)), ...add]);
  for (const p of add) void audit("plugin installed", `${p.plugin.name}${p.plugin.version ? `@${p.plugin.version}` : ""} from ${p.plugin.source.kind === "github" ? `${p.plugin.source.url}${p.plugin.source.sha ? `@${p.plugin.source.sha.slice(0, 12)}` : ""}` : "upload"}: ${p.skills.length} skill(s), ${p.commands.length} command(s), ${p.agents.length} agent(s), ${p.mcpServers.filter((s) => s.spec).length} MCP server(s)`);
  return add;
}
export async function setPluginEnabled(id: string, on: boolean) {
  await save((await installedPlugins()).map((p) => (p.id === id ? { ...p, enabled: on } : p)));
  if (!on) await dropAgentMcp(id);
  void audit(on ? "plugin enabled" : "plugin disabled", id);
}
export async function removePlugin(id: string) {
  await dropAgentMcp(id);
  await save((await installedPlugins()).filter((p) => p.id !== id));
  void audit("plugin removed", id);
}
/** A disabled or removed plugin's MCP servers are switched off for agents too. */
async function dropAgentMcp(id: string) {
  const p = (await installedPlugins()).find((x) => x.id === id); if (!p) return;
  const own = new Set([...MCP_PRESETS.map((s) => s.server.name), ...((await db.get<McpServerSpec[]>("agent:mcp")) ?? []).map((s) => s.name)]); // a user's own server of the same name stays
  const names = new Set(p.mcpServers.map((s) => s.name).filter((n) => !own.has(n))); const cur = (await db.get<string[]>("mcp:agents")) ?? [];
  if (cur.some((n) => names.has(n))) await db.set("mcp:agents", cur.filter((n) => !names.has(n)));
}
