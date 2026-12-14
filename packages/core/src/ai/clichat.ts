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

/**
 * How files reach the user from a CLI chat. The CLI runs read-only, so it cannot (and must not) save files itself; OmniForge
 * saves every fenced code block whose info line is a relative filename into the project workspace and previews it.
 */
export const CLI_CHAT_RULES = `[OmniForge AI Chat rules]
You are answering inside OmniForge's AI Chat through a command-line agent that runs read-only.
- Deliver every file as a fenced code block whose info line is the file's relative path, with the complete content, for example:
\`\`\`ChatGPT-Classic.html
<!doctype html>
<html>…</html>
\`\`\`
- OmniForge saves each such block into the project workspace and shows it in the preview: that is how files are delivered here. Several files are several blocks (e.g. \`\`\`src/app.js).
- Do not try to write, save or move files yourself, and never write outside the working folder (no Desktop, home-directory or absolute paths).
- Never say you cannot deliver or save a file: put it in a fenced code block as above.`;

export function cliChatPrompt(req: Pick<ChatRequest, "system" | "messages">): string {
  const parts: string[] = [];
  if (req.system) parts.push(`[System]\n${req.system}\n`);
  parts.push(`${CLI_CHAT_RULES}\n`);
  for (const m of req.messages) {
    const n = imagesOf(m);
    parts.push(`[${m.role}]\n${textOf(m)}${n ? `\n[${n} image${n > 1 ? "s" : ""} omitted: this CLI chat takes text only]` : ""}`);
  }
  return parts.filter(Boolean).join("\n\n");
}

/** A CLI chat "model" as listed in the model picker: text in, text out, no images, no OmniForge tool calls. */
export const CLI_CHAT_CAPABILITIES = ["chat", "code", "reasoning"] as const;
