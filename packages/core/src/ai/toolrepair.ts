/**
 * Tool calls from models that do not follow the format exactly. Open models often write a call into their answer as text, or send
 * arguments that are almost JSON. Both are read here instead of being lost. A call is only accepted for a tool that was offered,
 * and arguments that stop half way are never completed: half a file must not be written as a whole one.
 */
import { uid } from "../util/index.js";
import type { ChatResult, Message, ToolCall, ToolDef } from "./types.js";

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Escapes raw line breaks and tabs inside strings, and drops commas before a closing bracket. Null when a string or bracket stays open. */
function tidyJson(s: string): string | null {
  let out = ""; let inString = false; const open: string[] = [];
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (inString) {
      if (c === "\\") { const n = s[i + 1]; if (n === undefined) return null; out += /["\\/bfnrtu]/.test(n) ? c + n : `\\\\${n}`; i++; continue; }
      if (c === '"') inString = false;
      out += c === "\n" ? "\\n" : c === "\r" ? "\\r" : c === "\t" ? "\\t" : c; continue;
    }
    if (c === '"') inString = true;
    else if (c === "{" || c === "[") open.push(c === "{" ? "}" : "]");
    else if (c === "}" || c === "]") { if (open.pop() !== c) return null; out = out.replace(/,\s*$/, ""); }
    out += c;
  }
  return inString || open.length ? null : out;
}

/** The arguments of a tool call. What cannot be read safely comes back as `{ _raw }`, which the agent loops answer with an error. */
export function parseToolArgs(raw: string | undefined): Record<string, unknown> {
  const s = (raw ?? "").trim();
  if (!s) return {};
  const t = s.replace(/^```(?:json)?\s*\n?/i, "").replace(/\n?```$/, "").trim();
  for (const c of [s, t, tidyJson(t)]) {
    if (c === null) continue;
    try { let v: unknown = JSON.parse(c); if (typeof v === "string") v = JSON.parse(v); if (isObject(v)) return v; } catch { /* try the next form */ }
  }
  return { _raw: raw };
}

const typed = (v: string, schema: unknown): unknown => {
  const type = isObject(schema) ? schema.type : undefined;
  if (type === "string" || type === undefined) return v.replace(/^\n/, "").replace(/\n$/, "");
  try { return JSON.parse(v.trim()); } catch { return v; }
};

/** Reads `{"name": …, "arguments": …}` (also `parameters` or `args`) as a call to one of the offered tools. */
function fromJson(src: string, tools: ToolDef[]): ToolCall[] {
  const t = tidyJson(src.trim()); if (!t) return [];
  let v: unknown; try { v = JSON.parse(t); } catch { return []; }
  return (Array.isArray(v) ? v : [v]).flatMap((c): ToolCall[] => {
    const f = isObject(c) ? (isObject(c.function) ? c.function : c) : undefined; const name = f?.name ?? f?.tool;
    if (!f || typeof name !== "string" || !tools.some((d) => d.name === name)) return [];
    const a = f.arguments ?? f.parameters ?? f.args ?? f.input ?? {};
    return [{ id: uid("txt"), name, args: isObject(a) ? a : parseToolArgs(String(a)) }];
  });
}

/** Tool calls written as text: Hermes/Qwen `<tool_call>`, Mistral `[TOOL_CALLS]`, Llama/Qwen-Coder `<function=…>`, or an answer that is only the JSON of a call. */
export function toolCallsInText(text: string, tools: ToolDef[], known: (raw: string) => boolean = () => false): { calls: ToolCall[]; text: string } {
  const none = { calls: [] as ToolCall[], text };
  if (!tools.length || !/<tool_call>|<function=|\[TOOL_CALLS\]|<\|python_tag\|>|^\s*(?:```(?:json|tool_call)?\s*)?[[{]/.test(text)) return none;
  const calls: ToolCall[] = []; let rest = text;
  const take = (re: RegExp, read: (m: RegExpMatchArray) => ToolCall[]) => { rest = rest.replace(re, (...a) => { const got = known(a[0] as string) ? [] : read(a.slice(0, -2) as unknown as RegExpMatchArray); calls.push(...got); return got.length ? "" : (a[0] as string); }); };
  const fn = (m: RegExpMatchArray): ToolCall[] => {
    const def = tools.find((d) => d.name === m[1]); if (!def) return [];
    const props = (isObject(def.parameters.properties) ? def.parameters.properties : {}) as Record<string, unknown>; const args: Record<string, unknown> = {};
    const body = m[2] ?? "";
    for (const p of body.matchAll(/<parameter=([\w.-]+)>([\s\S]*?)<\/parameter>/g)) args[p[1]!] = typed(p[2]!, props[p[1]!]);
    return [{ id: uid("txt"), name: def.name, args: Object.keys(args).length ? args : parseToolArgs(body) }];
  };
  take(/<function=([\w.-]+)>([\s\S]*?)<\/function>/g, fn);
  take(/<tool_call>([\s\S]*?)<\/tool_call>/g, (m) => fromJson(m[1]!, tools));
  take(/\[TOOL_CALLS\]\s*(\[[\s\S]*\])\s*$/g, (m) => fromJson(m[1]!, tools));
  take(/<\|python_tag\|>\s*(\{[\s\S]*\})\s*$/g, (m) => fromJson(m[1]!, tools));
  if (!calls.length) { const whole = text.trim().replace(/^```(?:json|tool_call)?\s*\n?/, "").replace(/\n?```$/, ""); if (/^[[{]/.test(whole) && !known(whole)) { const got = fromJson(whole, tools); if (got.length) return { calls: got, text: "" }; } }
  return calls.length ? { calls, text: rest.replace(/<\/?tool_call>/g, "").trim() } : none;
}

const squash = (s: string) => s.replace(/\s+/g, "");

/**
 * A result whose tool calls were written as text, with them read. Anything else comes back unchanged. Two cases are never read as calls:
 * text that stands in the conversation already (a page or file the model is quoting must not be able to run a tool), and text from a
 * model that made a proper tool call earlier in this conversation (it knows how, so this is prose).
 */
export function readTextTools(r: ChatResult, tools: ToolDef[] | undefined, messages: Message[]): ChatResult {
  if (r.toolCalls.length || !tools?.length || r.finish === "length") return r;
  if (messages.some((m) => m.toolCalls?.some((c) => !c.id.startsWith("txt")))) return r;
  let before: string | undefined;
  const known = (raw: string) => { before ??= squash(messages.filter((m) => m.role !== "assistant").map((m) => (typeof m.content === "string" ? m.content : m.content.map((p) => (p.type === "text" ? p.text : "")).join(""))).join("\n")); const q = squash(raw).replace(/^<tool_call>|<\/tool_call>$/g, ""); return before.includes(q); };
  const got = toolCallsInText(r.text, tools, known);
  return got.calls.length ? { ...r, text: got.text, toolCalls: got.calls, finish: "tool_calls" } : r;
}
