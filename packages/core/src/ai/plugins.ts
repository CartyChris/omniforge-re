/**
 * Plugins in the Claude Code plugin format, parsed into OmniForge skills, slash commands, agent personas and MCP servers.
 *
 * A plugin is a folder:
 *   .claude-plugin/plugin.json   manifest (name, version, description; optional custom component paths and `mcpServers`)
 *   skills/<name>/SKILL.md       Agent Skills (parsed by the existing skill parser)
 *   commands/*.md                slash commands: optional front matter (`description`, `argument-hint`) and a prompt template body
 *   agents/*.md                  subagent personas: front matter `name`, `description` (optional `model`, `tools`) and a system-prompt body
 *   .mcp.json / mcp.json         MCP servers, each validated with `mcpServerProblem` (shells and inline-code launchers refused)
 * A `.claude-plugin/marketplace.json` lists several plugins in subfolders. A tree with no manifest but with SKILL.md files is a
 * skills-only plugin.
 *
 * Everything here is UNTRUSTED DATA: names and descriptions are sanitised, bodies are scanned for instruction-like text, hooks and
 * scripts are never run (nothing in this module executes code), and paths that escape the plugin folder are refused.
 */
import YAML from "yaml";
import { safeEntryPath } from "../analyze/archive.js";
import { scanInjection } from "./untrusted.js";
import { parseSkillBundle, type SkillPack } from "./skills.js";
import { describeMcpServer, mcpServerProblem, type McpServerSpec } from "./cliagent.js";

export interface PluginSource { kind: "upload" | "github"; url?: string; ref?: string; sha?: string }
export interface PluginInfo { name: string; version?: string; description?: string; author?: string; source: PluginSource; /** subfolder of the upload/repo the plugin came from ("" = root) */ root?: string }
export interface PluginCommand { name: string; description: string; argumentHint?: string; /** prompt template; `$ARGUMENTS` / `$1` become `{arg}` */ template: string; path: string; flags: string[] }
export interface PluginAgent { name: string; description: string; prompt: string; model?: string; tools?: string[]; path: string; flags: string[] }
/** An MCP server declared by the plugin. `spec` is set only when it passed validation; `problem` says why it was refused. */
export interface PluginMcpServer { name: string; display: string; spec?: McpServerSpec; problem?: string }
export interface PluginProblem { path: string; problem: string }
export interface PluginBundle {
  plugin: PluginInfo;
  skills: SkillPack[];
  commands: PluginCommand[];
  agents: PluginAgent[];
  mcpServers: PluginMcpServer[];
  problems: PluginProblem[];
  /** Set when the tree is a marketplace: the plugins it lists (this bundle's own components are then empty). */
  marketplace?: PluginBundle[];
}

export type PluginFileInput = { path: string; text?: string; content?: string };

export const PLUGIN_LIMITS = { maxFiles: 2_000, maxFileBytes: 512_000, maxTotalBytes: 8_000_000, maxCommands: 100, maxAgents: 50, maxMcpServers: 20, maxPlugins: 30 } as const;
const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Single-line display text: no control, zero-width or bidi-override characters, collapsed whitespace, capped length. */
export function sanitizeText(s: unknown, max = 300): string {
  if (typeof s !== "string") return "";
  // eslint-disable-next-line no-control-regex
  const t = s.replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁠-⁩﻿]/g, " ").replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}
/** A kebab-case identifier made from untrusted text ("" when nothing usable is left). */
export function slugName(s: unknown, max = 64): string {
  return sanitizeText(s, 200).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, max).replace(/-+$/, "");
}

function frontMatter(src: string): { meta: Record<string, unknown>; body: string } {
  const m = /^﻿?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/.exec(src);
  if (!m) return { meta: {}, body: src.trim() };
  let meta: unknown; try { meta = YAML.parse(m[1]!, { maxAliasCount: 10 }); } catch { meta = {}; }
  return { meta: meta && typeof meta === "object" && !Array.isArray(meta) ? (meta as Record<string, unknown>) : {}, body: m[2]!.trim() };
}
function json(text: string | undefined): Record<string, unknown> | null {
  if (text === undefined) return null;
  try { const v = JSON.parse(text.replace(/^﻿/, "")); return v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null; } catch { return null; }
}

/** Normalise paths, refuse unsafe ones and enforce size limits. */
function normalise(files: PluginFileInput[], problems: PluginProblem[]): Map<string, string> {
  const out = new Map<string, string>(); let total = 0;
  for (const f of files) {
    const raw = String(f?.path ?? ""); const text = typeof f?.text === "string" ? f.text : typeof f?.content === "string" ? f.content : "";
    const p = safeEntryPath(raw);
    if (!p || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(raw)) { problems.push({ path: sanitizeText(raw, 200), problem: "Unsafe path (absolute or containing “..”) — refused" }); continue; }
    if (text.length > PLUGIN_LIMITS.maxFileBytes) { problems.push({ path: p, problem: `Larger than ${PLUGIN_LIMITS.maxFileBytes / 1000} KB — skipped` }); continue; }
    if (out.size >= PLUGIN_LIMITS.maxFiles) { problems.push({ path: p, problem: "File-count limit reached — skipped" }); continue; }
    if (total + text.length > PLUGIN_LIMITS.maxTotalBytes) { problems.push({ path: p, problem: "Total size limit reached — skipped" }); continue; }
    out.set(p, text); total += text.length;
  }
  return out;
}

/** If every file sits under one top folder with no manifest/skill at the real root (a zip of a folder), strip that folder. */
function stripLoneRoot(files: Map<string, string>): Map<string, string> {
  const paths = [...files.keys()]; if (!paths.length) return files;
  const top = paths[0]!.split("/")[0]!;
  if (!paths.every((p) => p.startsWith(`${top}/`))) return files;
  return new Map(paths.map((p) => [p.slice(top.length + 1), files.get(p)!]));
}

/** A component path from a manifest, relative to the plugin root; null when unsafe. */
function compPath(v: unknown): string | null {
  if (typeof v !== "string") return null;
  if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(v) || /^[\\/]/.test(v) || /^[a-z]:/i.test(v)) return null;
  return safeEntryPath(v.replace(/^\.\//, "")) ?? (v.replace(/^\.\/?/, "") === "" ? "" : null);
}
const asList = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined ? [] : [v]);

/** Files of the plugin rooted at `root` ("" or "dir/"), re-keyed relative to it. */
function sub(files: Map<string, string>, root: string): Map<string, string> {
  if (!root) return files;
  const out = new Map<string, string>(); for (const [p, t] of files) if (p.startsWith(root)) out.set(p.slice(root.length), t);
  return out;
}

function parseCommand(path: string, text: string, prefixDir: string): PluginCommand | PluginProblem {
  const rel = path.slice(prefixDir.length).replace(/\.md$/i, "");
  const name = rel.split("/").map((s) => slugName(s, 40)).filter(Boolean).join(":");
  if (!name) return { path, problem: "Command file name has no usable characters" };
  const fm = frontMatter(text);
  if (!fm.body) return { path, problem: "Command has no prompt text" };
  const firstLine = fm.body.split("\n").find((l) => l.trim())?.replace(/^#+\s*/, "") ?? "";
  const description = sanitizeText(fm.meta.description, 200) || sanitizeText(firstLine, 120) || name;
  const argumentHint = sanitizeText(fm.meta["argument-hint"], 80) || undefined;
  const template = fm.body.replace(/\$ARGUMENTS\b/g, "{arg}").replace(/\$1\b/g, "{arg}").slice(0, 20_000);
  const flags = scanInjection(`${description}\n${fm.body}`);
  if (/!`[^`]+`/.test(fm.body)) flags.push("contains !`command` lines (never executed by OmniForge)");
  return { name, description, argumentHint, template, path, flags };
}

function parseAgent(path: string, text: string): PluginAgent | PluginProblem {
  const fm = frontMatter(text);
  const fileName = path.split("/").pop()!.replace(/\.md$/i, "");
  const name = slugName(fm.meta.name, 64) || slugName(fileName, 64);
  if (!name) return { path, problem: "Agent has no usable name" };
  const description = sanitizeText(fm.meta.description, 400);
  if (!description) return { path, problem: "Agent front matter is missing `description`" };
  if (!fm.body) return { path, problem: "Agent has no system prompt (body)" };
  const tools = (typeof fm.meta.tools === "string" ? fm.meta.tools.split(",") : Array.isArray(fm.meta.tools) ? fm.meta.tools : []).map((t) => sanitizeText(t, 60)).filter(Boolean).slice(0, 40);
  return { name, description, prompt: fm.body.slice(0, 50_000), model: sanitizeText(fm.meta.model, 60) || undefined, tools: tools.length ? tools : undefined, path, flags: scanInjection(`${description}\n${fm.body}`) };
}

/** MCP server entries (`{ mcpServers: {...} }` or a bare `{ name: {...} }` map) → validated servers. */
function parseMcp(doc: Record<string, unknown>, where: string): PluginMcpServer[] {
  const map = (doc.mcpServers && typeof doc.mcpServers === "object" && !Array.isArray(doc.mcpServers) ? doc.mcpServers : doc) as Record<string, unknown>;
  const out: PluginMcpServer[] = [];
  for (const [rawName, v] of Object.entries(map).slice(0, PLUGIN_LIMITS.maxMcpServers)) {
    const name = sanitizeText(rawName, 60).toLowerCase().replace(/_/g, "-");
    const e = (v && typeof v === "object" && !Array.isArray(v) ? v : {}) as Record<string, unknown>;
    let spec: McpServerSpec | undefined; let problem: string | null = null;
    if (typeof e.url === "string") spec = { name, url: e.url };
    else if (typeof e.command === "string") spec = { name, command: e.command, args: Array.isArray(e.args) ? (e.args as unknown[]).map((a) => (typeof a === "string" ? a : JSON.stringify(a))) : [] };
    else problem = "Neither a `command` nor a `url` — refused";
    const display = spec ? describeMcpServer(spec) : `${name}: (invalid)`;
    if (spec) problem = mcpServerProblem(spec);
    if (!problem && spec && "command" in spec && [spec.command, ...(spec.args ?? [])].some((a) => /\$\{/.test(a))) problem = "Refers to ${…} variables such as ${CLAUDE_PLUGIN_ROOT}; OmniForge never writes plugin files to disk, so this server cannot be started — refused";
    if (!problem && e.env && typeof e.env === "object" && Object.keys(e.env).length) problem = "Sets environment variables (`env`), which OmniForge does not pass to servers — refused; add it by hand if you need it";
    out.push({ name, display: sanitizeText(display, 400), ...(problem ? { problem: `${where}: ${problem}` } : { spec }) });
  }
  return out;
}

/** Parse ONE plugin whose files are relative to its root. */
function parseOne(files: Map<string, string>, source: PluginSource, sourceLabel: string, root: string, fallback: { name?: string; version?: string; description?: string }, problems: PluginProblem[]): PluginBundle {
  const at = (p: string) => `${root}${p}`;
  const manifestText = files.get(".claude-plugin/plugin.json");
  const manifest = manifestText !== undefined ? json(manifestText) : null;
  if (manifestText !== undefined && !manifest) problems.push({ path: at(".claude-plugin/plugin.json"), problem: "plugin.json is not a JSON object" });
  const m = manifest ?? {};
  let name = slugName(m.name) || slugName(fallback.name);
  if (typeof m.name === "string" && !NAME.test(m.name)) problems.push({ path: at(".claude-plugin/plugin.json"), problem: `Plugin name “${sanitizeText(m.name, 80)}” is not kebab-case; using “${name}”` });
  if (!name) { name = "plugin"; problems.push({ path: at(".claude-plugin/plugin.json"), problem: "No plugin name; using “plugin”" }); }
  const author = m.author && typeof m.author === "object" ? sanitizeText((m.author as Record<string, unknown>).name, 100) : sanitizeText(m.author, 100);
  const plugin: PluginInfo = { name, version: sanitizeText(m.version, 40) || sanitizeText(fallback.version, 40) || undefined, description: sanitizeText(m.description, 500) || sanitizeText(fallback.description, 500) || undefined, author: author || undefined, source, root: root.replace(/\/$/, "") };
  if (m.hooks !== undefined || files.has("hooks/hooks.json")) problems.push({ path: at("hooks"), problem: "Hooks are ignored: OmniForge never runs plugin code" });

  // component folders: defaults plus any custom paths from the manifest (files or folders)
  const dirs = (key: string, def: string): string[] => {
    const out = [def];
    for (const v of asList(m[key])) { const p = compPath(v); if (p === null) problems.push({ path: at(".claude-plugin/plugin.json"), problem: `Unsafe ${key} path “${sanitizeText(v, 120)}” — refused` }); else out.push(p); }
    return out;
  };
  const pick = (roots: string[], ext: RegExp) => [...files.keys()].filter((p) => ext.test(p) && roots.some((r) => p === r || (p.startsWith(r.endsWith("/") || !r ? r : `${r}/`))));

  // skills: skills/**/SKILL.md (and any custom skill folders); a manifest-less tree uses every SKILL.md
  const skillRoots = manifest ? dirs("skills", "skills") : [""];
  const skillFiles = [...files].filter(([p]) => skillRoots.some((r) => !r || p.startsWith(`${r.replace(/\/$/, "")}/`))).map(([path, content]) => ({ path, content }));
  const sk = skillFiles.some((f) => /(?:^|\/)SKILL\.md$/.test(f.path)) ? parseSkillBundle(skillFiles, `${sourceLabel}${root ? `/${root.replace(/\/$/, "")}` : ""}`) : { skills: [], problems: [] };
  problems.push(...sk.problems.map((p) => ({ path: sanitizeText(p.path, 200), problem: p.problem })));

  const commands: PluginCommand[] = [];
  const cmdRoots = dirs("commands", "commands");
  for (const p of pick(cmdRoots, /\.md$/i).sort()) {
    if (commands.length >= PLUGIN_LIMITS.maxCommands) { problems.push({ path: at(p), problem: "Too many commands — skipped" }); break; }
    const dir = cmdRoots.filter((r) => r && p.startsWith(`${r}/`)).sort((a, b) => b.length - a.length)[0];
    const c = parseCommand(p, files.get(p)!, dir ? `${dir}/` : p.slice(0, p.lastIndexOf("/") + 1));
    if ("problem" in c) problems.push({ ...c, path: at(c.path) });
    else if (commands.some((x) => x.name === c.name)) problems.push({ path: at(p), problem: `Duplicate command “${c.name}”` });
    else commands.push({ ...c, path: at(c.path) });
  }
  const agents: PluginAgent[] = [];
  for (const p of pick(dirs("agents", "agents"), /\.md$/i).sort()) {
    if (agents.length >= PLUGIN_LIMITS.maxAgents) { problems.push({ path: at(p), problem: "Too many agents — skipped" }); break; }
    const a = parseAgent(p, files.get(p)!);
    if ("problem" in a) problems.push({ ...a, path: at(a.path) });
    else if (agents.some((x) => x.name === a.name)) problems.push({ path: at(p), problem: `Duplicate agent “${a.name}”` });
    else agents.push({ ...a, path: at(a.path) });
  }

  const mcpServers: PluginMcpServer[] = [];
  const addMcp = (doc: Record<string, unknown> | null, where: string) => { if (!doc) { problems.push({ path: at(where), problem: "Not a JSON object" }); return; } for (const s of parseMcp(doc, at(where))) if (!mcpServers.some((x) => x.name === s.name)) mcpServers.push(s); };
  for (const f of [".mcp.json", "mcp.json"]) if (files.has(f)) addMcp(json(files.get(f)), f);
  if (typeof m.mcpServers === "string") { const p = compPath(m.mcpServers); if (p === null) problems.push({ path: at(".claude-plugin/plugin.json"), problem: "Unsafe mcpServers path — refused" }); else if (files.has(p) && p !== ".mcp.json" && p !== "mcp.json") addMcp(json(files.get(p)), p); }
  else if (m.mcpServers && typeof m.mcpServers === "object") addMcp({ mcpServers: m.mcpServers }, ".claude-plugin/plugin.json");

  return { plugin, skills: sk.skills, commands, agents, mcpServers, problems: [] };
}

/**
 * Parse a plugin (or a marketplace of plugins) from a flat file list. Nothing is executed. `source` says where the files came from;
 * `name` is used when the plugin has no manifest (e.g. the repository name).
 */
export function parsePluginBundle(input: PluginFileInput[], source: PluginSource, o: { name?: string; subdir?: string } = {}): PluginBundle {
  const problems: PluginProblem[] = [];
  let files = normalise(input, problems);
  const subdir = o.subdir ? compPath(o.subdir.replace(/^\/+|\/+$/g, "")) : "";
  const label = source.url ?? "upload";
  const empty = (): PluginBundle => ({ plugin: { name: slugName(o.name) || "plugin", source }, skills: [], commands: [], agents: [], mcpServers: [], problems });
  if (subdir === null) { problems.push({ path: sanitizeText(o.subdir, 200), problem: "Unsafe subfolder — refused" }); return empty(); }
  if (subdir) { files = sub(files, `${subdir}/`); if (!files.size) { problems.push({ path: subdir, problem: "No files in that subfolder" }); return empty(); } }
  if (!files.has(".claude-plugin/plugin.json") && !files.has(".claude-plugin/marketplace.json") && ![...files.keys()].some((p) => p === "SKILL.md")) files = stripLoneRoot(files);

  const market = files.get(".claude-plugin/marketplace.json");
  if (market !== undefined && !files.has(".claude-plugin/plugin.json")) {
    const mk = json(market);
    if (!mk || !Array.isArray(mk.plugins)) { problems.push({ path: ".claude-plugin/marketplace.json", problem: "marketplace.json has no `plugins` list" }); return empty(); }
    const base = mk.metadata && typeof mk.metadata === "object" ? compPath((mk.metadata as Record<string, unknown>).pluginRoot) ?? "" : "";
    const children: PluginBundle[] = [];
    for (const entry of (mk.plugins as unknown[]).slice(0, PLUGIN_LIMITS.maxPlugins)) {
      const e = (entry && typeof entry === "object" ? entry : {}) as Record<string, unknown>;
      const ename = sanitizeText(e.name, 80) || "(unnamed)";
      const src = typeof e.source === "string" ? e.source : e.source && typeof e.source === "object" && typeof (e.source as Record<string, unknown>).path === "string" ? (e.source as Record<string, unknown>).path as string : null;
      if (src === null || /^[a-z]+:\/\//i.test(src)) { problems.push({ path: `marketplace: ${ename}`, problem: "Plugin lives in another repository or URL; install that repository directly" }); continue; }
      const rel = compPath(src); const full = rel === null ? null : [base, rel].filter(Boolean).join("/");
      if (full === null) { problems.push({ path: `marketplace: ${ename}`, problem: `Unsafe plugin path “${sanitizeText(src, 120)}” — refused` }); continue; }
      const root = full ? `${full}/` : "";
      const childProblems: PluginProblem[] = [];
      const child = parseOne(sub(files, root), source, label, root, { name: typeof e.name === "string" ? e.name : undefined, version: typeof e.version === "string" ? e.version : undefined, description: typeof e.description === "string" ? e.description : undefined }, childProblems);
      child.problems = childProblems;
      if (!child.skills.length && !child.commands.length && !child.agents.length && !child.mcpServers.length) childProblems.push({ path: root || ".", problem: "Plugin folder has no skills, commands, agents or MCP servers" });
      children.push(child);
    }
    return { plugin: { name: slugName(mk.name) || slugName(o.name) || "marketplace", description: sanitizeText(mk.description ?? (mk.metadata as Record<string, unknown> | undefined)?.description, 500) || undefined, source, root: subdir || "" }, skills: [], commands: [], agents: [], mcpServers: [], problems, marketplace: children };
  }

  const hasManifest = files.has(".claude-plugin/plugin.json");
  if (!hasManifest && ![...files.keys()].some((p) => /(?:^|\/)SKILL\.md$/.test(p)) && ![...files.keys()].some((p) => /^(?:commands|agents)\/.+\.md$/i.test(p)) && !files.has(".mcp.json")) {
    problems.push({ path: subdir || ".", problem: "Not a plugin: no .claude-plugin/plugin.json, marketplace.json or SKILL.md found" });
    return empty();
  }
  const b = parseOne(files, source, label, subdir ? `${subdir}/` : "", { name: o.name }, problems);
  b.problems = problems;
  return b;
}

/** The plugins to install from a parsed tree: the marketplace's entries, or the single plugin. */
export const pluginsOf = (b: PluginBundle): PluginBundle[] => b.marketplace ?? [b];

/** Counts for previews and summaries. */
export const pluginSummary = (b: PluginBundle) => ({ skills: b.skills.length, commands: b.commands.length, agents: b.agents.length, mcp: b.mcpServers.filter((s) => s.spec).length, refusedMcp: b.mcpServers.filter((s) => !s.spec).length });
