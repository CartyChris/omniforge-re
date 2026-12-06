/** Pure helpers for the AI Chat composer and sidebar: slash commands, saved prompts, chat ordering and Markdown export. */

export interface SlashCommand { name: string; args?: string; description: string; template: string }
export interface SavedPrompt { name: string; text: string; /** shown in the menu instead of the start of the text (plugin commands) */ description?: string }
export type SlashItem = { kind: "command"; name: string; args?: string; description: string; template: string } | { kind: "prompt"; name: string; description: string; template: string };

export const SLASH_COMMANDS: SlashCommand[] = [
  { name: "analyze", args: "<url>", description: "Analyse a website and list its features", template: "Analyse {arg} and list its features with evidence" },
  { name: "repo", args: "<owner/repo>", description: "Analyse a GitHub repository", template: "Analyse github.com/{arg} and explain the architecture" },
  { name: "compare", description: "Compare your two latest investigations", template: "Compare my two latest investigations using subagents" },
  { name: "rebuild", description: "Rebuild a flow from an investigation", template: "Rebuild the main flow of my latest investigation in Next.js" },
  { name: "explain", description: "Explain a concept or piece of code", template: "Explain {arg} step by step, with a short example" },
  { name: "sbom", description: "List dependencies, versions and licences", template: "List the dependencies (SBOM) of my latest investigation with versions, licences and known vulnerabilities" },
];

/** `/name rest` on a single line → `{ query, arg }`; anything else → null. */
export function parseSlash(text: string): { query: string; arg: string } | null {
  const m = /^\/([\w:-]*)(?:[ \t]+([^\n]*))?$/.exec(text);
  if (!m) return null;
  return { query: m[1]!.toLowerCase(), arg: (m[2] ?? "").trim() };
}

/** Commands and saved prompts matching what follows the `/`. With an argument typed, only an exact name matches. */
export function matchSlash(text: string, saved: SavedPrompt[] = []): SlashItem[] {
  const p = parseSlash(text);
  if (!p) return [];
  const all: SlashItem[] = [
    ...SLASH_COMMANDS.map((c) => ({ kind: "command" as const, ...c })),
    ...saved.map((s) => ({ kind: "prompt" as const, name: s.name, description: (s.description ?? s.text).replace(/\s+/g, " ").slice(0, 80), template: s.text })),
  ];
  const hasArg = /[ \t]/.test(text);
  return all.filter((i) => (hasArg ? i.name.toLowerCase() === p.query : i.name.toLowerCase().startsWith(p.query)));
}

/** Fill a template's `{arg}` with the typed argument, or with the argument hint so the user can see what to type. */
export function applyTemplate(item: Pick<SlashItem, "template"> & { args?: string }, arg = ""): string {
  return item.template.replace(/\{arg\}/g, arg.trim() || item.args || "");
}

/** Text after choosing an item for the composer's current `/…` text. */
export function expandSlash(text: string, item: SlashItem): string {
  return applyTemplate(item, parseSlash(text)?.arg ?? "");
}

/** A short, unique, slash-friendly name for a saved prompt. */
export function promptName(text: string, taken: string[] = []): string {
  const base = text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").split("-").slice(0, 4).join("-").slice(0, 32) || "prompt";
  const names = new Set([...taken, ...SLASH_COMMANDS.map((c) => c.name)]);
  let name = base; for (let i = 2; names.has(name); i++) name = `${base}-${i}`;
  return name;
}

/** Pinned first (keeping the given order), then filtered by title or message text. */
export function orderChats<T extends { title: string; pinned?: boolean; messages: { content: string }[] }>(chats: T[], query = ""): T[] {
  const q = query.trim().toLowerCase();
  const hit = (c: T) => !q || c.title.toLowerCase().includes(q) || c.messages.some((m) => m.content.toLowerCase().includes(q));
  const shown = chats.filter(hit);
  return [...shown.filter((c) => c.pinned), ...shown.filter((c) => !c.pinned)];
}

/** A conversation as a Markdown document. */
export function chatToMarkdown(chat: { title: string; messages: { role: string; content: string; model?: string; at?: string }[] }): string {
  const parts = [`# ${chat.title}`];
  for (const m of chat.messages) {
    if (m.role !== "user" && m.role !== "assistant") continue;
    parts.push(`## ${m.role === "user" ? "You" : `Assistant${m.model ? ` (${m.model})` : ""}`}${m.at ? ` · ${m.at}` : ""}\n\n${m.content}`);
  }
  return parts.join("\n\n") + "\n";
}

/** A safe file name for an exported chat. */
export const chatFileName = (title: string) => `${title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "chat"}.md`;
