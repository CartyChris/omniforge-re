/**
 * Chat with a subscription CLI (Claude Code, Codex, Gemini CLI, OpenCode) as if it were a model. The desktop bridge runs the
 * CLI's own non-interactive mode, read-only (Claude Code print mode with the default permission mode, so edits and shell
 * need an approval that print mode cannot give; Codex `--sandbox read-only`; Gemini `--approval-mode plan`; OpenCode with
 * edit/bash denied). The CLI keeps its own login — OmniForge never reads or reuses its tokens.
 *
 * A CLI run is one-shot: the whole conversation is flattened into one prompt. CLIs take text only, so images are listed as
 * omitted rather than silently dropped (the composer also warns before sending).
 */
import type { ChatRequest, Message } from "./types.js";

const textOf = (m: Message) => (typeof m.content === "string" ? m.content : m.content.filter((p) => p.type === "text").map((p) => (p as { text: string }).text).join("\n"));
const imagesOf = (m: Message) => (typeof m.content === "string" ? 0 : m.content.filter((p) => p.type === "image").length);

export function cliChatPrompt(req: Pick<ChatRequest, "system" | "messages">): string {
  const parts: string[] = [];
  if (req.system) parts.push(`[System]\n${req.system}\n`);
  for (const m of req.messages) {
    const n = imagesOf(m);
    parts.push(`[${m.role}]\n${textOf(m)}${n ? `\n[${n} image${n > 1 ? "s" : ""} omitted: this CLI chat takes text only]` : ""}`);
  }
  return parts.filter(Boolean).join("\n\n");
}

/** A CLI chat "model" as listed in the model picker: text in, text out, no images, no OmniForge tool calls. */
export const CLI_CHAT_CAPABILITIES = ["chat", "code", "reasoning"] as const;
