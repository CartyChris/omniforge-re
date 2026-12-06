/** Slash commands and the saved-prompt library for AI Chat. Pure parsing/templating lives in @omniforge/core (unit-tested there). */
import { promptName, type SavedPrompt } from "@omniforge/core";
import { ls } from "./storage";
export { pluginPrompts } from "./plugins";

export { SLASH_COMMANDS, applyTemplate, chatFileName, chatToMarkdown, expandSlash, matchSlash, orderChats, parseSlash, promptName, type SavedPrompt, type SlashItem } from "@omniforge/core";

const KEY = "omniforge.chat.prompts";
export const loadPrompts = (): SavedPrompt[] => { const v = ls.get<SavedPrompt[]>(KEY, []); return Array.isArray(v) ? v.filter((p) => p && typeof p.name === "string" && typeof p.text === "string") : []; };
export const savePrompts = (ps: SavedPrompt[]) => ls.set(KEY, ps);
/** Save `text` as a prompt; returns the stored list and the new prompt's name. */
export function addPrompt(text: string): { prompts: SavedPrompt[]; name: string } {
  const cur = loadPrompts(); const name = promptName(text, cur.map((p) => p.name));
  const prompts = [...cur, { name, text: text.trim() }]; savePrompts(prompts);
  return { prompts, name };
}
