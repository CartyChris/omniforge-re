/**
 * Driving the machine without the page: the AI operator (a model with tools that run commands, type, press keys, look
 * at the screen and read and write files) and the deterministic testing recipes. Both are tracked runs (lib/runs.ts,
 * kind "computer"): they keep going when you leave Computer use, show in the top bar, stop with Stop, and every step is
 * written to the run journal (History).
 */
import { collect, modelKey, type Message, type ModelInfo, type Part, type ToolCall, type ToolDef } from "@omniforge/core";
import { loadProviders } from "../ai";
import { finishRun, runNote, runSteps, runText, startRun, type RunStep } from "../runs";
import { setKept } from "../kept";
import { useApp } from "../store";
import { clipMiddleText, keySequence } from "./markers";
import { runRecipe, type Recipe, type RecipeHost, type RecipeReport } from "./recipes";
import { aiSession, downloadGuestFile, execCommand, guestConnect, guestFetch, machine, pressGuestKey, runInTerminal, screenshotPng, uploadFile, useComputer } from "./machine";

export const OPERATOR_SCOPE = "computer:operator";
export const RECIPE_SCOPE = "computer:recipes";
export const DEFAULT_MAX_STEPS = 12;
export const MAX_STEPS_LIMIT = 50;

/** Models that can drive the machine: the AI Chat list (chat models, local-only respected) narrowed to tool callers. */
export function operatorModels(models: ModelInfo[], localOnly: boolean): ModelInfo[] {
  return models.filter((m) => m.capabilities.includes("chat") && m.capabilities.includes("tools") && !m.provider.startsWith("cli:") && (!localOnly || m.local));
}

const str = { type: "string" } as const;
export const OPERATOR_TOOLS: ToolDef[] = [
  { name: "run_command", description: "Run a shell command in the operator's terminal on the Linux machine and wait for it to finish. Returns its output (stdout and stderr as the terminal showed them) and its exit code. Do not start programs that wait for input or never end; run servers in the background with &.", parameters: { type: "object", properties: { command: { ...str, description: "a POSIX sh command line" }, timeout_seconds: { type: "number", description: "how long to wait (default 60, at most 600)" } }, required: ["command"], additionalProperties: false } },
  { name: "type_text", description: "Type text into the operator's terminal as if on a keyboard (no Enter is added). Use it for interactive programs; returns the visible screen afterwards.", parameters: { type: "object", properties: { text: str }, required: ["text"], additionalProperties: false } },
  { name: "press_key", description: "Press a key: enter, tab, escape, backspace, up/down/left/right, home, end, pageup, pagedown, f1–f10, a character, or a chord such as ctrl+c or alt+x. target \"terminal\" (default) sends it to the operator's terminal; \"screen\" sends it to the machine's keyboard device for a graphical program reading /dev/input. Returns the visible terminal screen afterwards.", parameters: { type: "object", properties: { key: str, target: { type: "string", enum: ["terminal", "screen"] } }, required: ["key"], additionalProperties: false } },
  { name: "screenshot", description: "Look at the machine: the framebuffer (/dev/fb0) as an image when a graphical program is drawing and you can see images, otherwise the operator's terminal screen as text.", parameters: { type: "object", properties: {}, additionalProperties: false } },
  { name: "read_file", description: "Read a file from the machine (text; at most 64 MB, long files are shortened in the middle).", parameters: { type: "object", properties: { path: { ...str, description: "absolute path" } }, required: ["path"], additionalProperties: false } },
  { name: "write_file", description: "Create or replace a file on the machine with this text (parent folders are created).", parameters: { type: "object", properties: { path: { ...str, description: "absolute path" }, content: str }, required: ["path", "content"], additionalProperties: false } },
];

const SYSTEM = (distro: string) => `You operate a real Linux machine (${distro === "base" ? "a BusyBox shell" : distro === "alpine" ? "Alpine Linux" : "Debian"}, aarch64, running in the user's browser) to carry out the user's task, usually testing something.
Work in small, checkable steps with the tools: run a command, read its output and exit code, then decide the next step. Prefer non-interactive commands. The machine has no internet unless the user configured a relay.
When you are done, reply without calling a tool: say what you did and what you found, quoting the evidence (outputs, exit codes). If something failed or could not be checked, say so plainly.`;

export interface ToolOutcome { ok: boolean; text: string; image?: { mediaType: string; data: string } }

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const argStr = (a: Record<string, unknown>, k: string) => { const v = a[k]; if (typeof v !== "string") throw new Error(`"${k}" must be a string.`); return v; };

/** Run one operator tool against the machine. Never throws for a guest failure: the model reads it in the result. */
export async function runOperatorTool(call: Pick<ToolCall, "name" | "args">, o: { vision: boolean; signal?: AbortSignal }): Promise<ToolOutcome> {
  if (!machine()) return { ok: false, text: "The machine is not running (it was powered off)." };
  const a = call.args ?? {};
  if ("_raw" in a) return { ok: false, text: "Error: the arguments were not valid JSON (possibly cut off), so nothing was done. Try again with shorter arguments." };
  try {
    switch (call.name) {
      case "run_command": {
        const sess = await aiSession();
        const secs = Math.min(600, Math.max(1, Number(a.timeout_seconds) || 60));
        const r = await runInTerminal(sess, argStr(a, "command"), { timeoutMs: secs * 1000, signal: o.signal });
        if (r.exitCode === null) return { ok: false, text: `${r.timedOut ? `Still running after ${secs} s (it keeps running in the terminal; press ctrl+c to stop it).` : "The terminal closed."}\nOutput so far:\n${r.output}` };
        return { ok: r.exitCode === 0, text: `exit code: ${r.exitCode}\n${r.output || "(no output)"}` };
      }
      case "type_text": {
        const sess = await aiSession(); sess.send(argStr(a, "text")); await pause(400);
        return { ok: true, text: `Typed. Screen:\n${sess.screenText()}` };
      }
      case "press_key": {
        const key = argStr(a, "key");
        if (a.target === "screen") {
          const sent = await pressGuestKey(key);
          return sent ? { ok: true, text: `Pressed ${key} on the keyboard device.` } : { ok: false, text: `Not sent: ${useComputer.getState().input.keyboard ? `"${key}" is not a key I know` : "no program is reading the keyboard device"}.` };
        }
        const seq = keySequence(key); if (seq === null) return { ok: false, text: `"${key}" is not a key I know.` };
        const sess = await aiSession(); sess.send(seq); await pause(400);
        return { ok: true, text: `Pressed ${key}. Screen:\n${sess.screenText()}` };
      }
      case "screenshot": {
        const shot = screenshotPng();
        if (shot && o.vision) return { ok: true, text: `The framebuffer (${shot.width}×${shot.height}) is attached as an image.`, image: { mediaType: "image/png", data: shot.dataUrl.slice(shot.dataUrl.indexOf(",") + 1) } };
        const sess = await aiSession();
        const why = shot ? "you cannot see images, so here is the terminal instead" : "no program is drawing on the framebuffer";
        return { ok: true, text: `(${why})\nTerminal screen:\n${sess.screenText() || "(empty)"}` };
      }
      case "read_file": {
        const bytes = await downloadGuestFile(argStr(a, "path"));
        if (bytes.subarray(0, 8192).includes(0)) return { ok: true, text: `${a.path} is a binary file of ${bytes.length} bytes.` };
        return { ok: true, text: clipMiddleText(new TextDecoder().decode(bytes), 20_000) || "(empty file)" };
      }
      case "write_file": {
        const path = argStr(a, "path"); const i = path.lastIndexOf("/");
        if (i < 0 || i === path.length - 1) return { ok: false, text: "Give an absolute file path." };
        const bytes = new TextEncoder().encode(argStr(a, "content"));
        const at = await uploadFile(path.slice(0, i) || "/", path.slice(i + 1), bytes);
        return { ok: true, text: `Wrote ${bytes.length} bytes to ${at}.` };
      }
      default: return { ok: false, text: `There is no tool called ${call.name}.` };
    }
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    return { ok: false, text: `Error: ${(e as Error).message}` };
  }
}

const stepLabel = (c: Pick<ToolCall, "name" | "args">) => {
  const a = c.args ?? {};
  const v = c.name === "run_command" ? a.command : c.name === "type_text" ? a.text : c.name === "press_key" ? a.key : a.path;
  return typeof v === "string" ? `${c.name}: ${v.length > 80 ? `${v.slice(0, 80)}…` : v}` : c.name;
};

export interface OperatorResult { runId: string; status: "done" | "error" | "stopped"; text: string; steps: RunStep[]; detail?: string; model: string; goal: string; at: number }
export const LAST_OPERATOR_KEY = "computer.operator.last";

/** Start the AI operator on `goal`. Returns at once; the run continues in the background. */
export function startOperator(o: { goal: string; model: ModelInfo; maxSteps?: number }): string {
  const goal = o.goal.trim(); if (!goal) throw new Error("Say what the operator should do.");
  if (!machine()) throw new Error("Boot the machine first.");
  const maxSteps = Math.min(MAX_STEPS_LIMIT, Math.max(1, Math.round(o.maxSteps ?? DEFAULT_MAX_STEPS)));
  const run = startRun({ scope: OPERATOR_SCOPE, kind: "computer", title: `Computer: ${goal.length > 60 ? `${goal.slice(0, 60)}…` : goal}`, route: "/computer", model: modelKey(o.model), detail: goal });
  setKept<OperatorResult | null>(LAST_OPERATOR_KEY, null);
  void drive(run.id, run.abort.signal, goal, o.model, maxSteps);
  return run.id;
}

async function drive(id: string, signal: AbortSignal, goal: string, model: ModelInfo, maxSteps: number) {
  let text = ""; let steps: RunStep[] = [];
  const setSteps = (f: (s: RunStep[]) => RunStep[]) => { steps = f(steps); runSteps(id, () => steps); };
  const finish = (status: OperatorResult["status"], detail?: string) => {
    finishRun(id, status, detail);
    setKept<OperatorResult | null>(LAST_OPERATOR_KEY, { runId: id, status, text, steps, detail, model: model.name ?? model.id, goal, at: Date.now() });
  };
  try {
    const { providers } = await loadProviders();
    const provider = providers.find((p) => p.id === model.provider);
    if (!provider) throw new Error(`The provider of ${model.name ?? model.id} is not available (is the vault locked, or local-only mode on?).`);
    const vision = model.capabilities.includes("vision");
    const distro = useComputer.getState().booted?.distro ?? "base";
    const messages: Message[] = [{ role: "user", content: goal }];
    runNote(id, `machine: ${distro}; step limit ${maxSteps}`);
    for (let turn = 0; ; turn++) {
      if (signal.aborted) { finish("stopped", "Stopped."); return; }
      const res = await collect(provider.chat({ model: model.id, system: SYSTEM(distro), messages, tools: OPERATOR_TOOLS, signal, maxTokens: 4096 }));
      if (res.text) { text = text ? `${text}\n\n${res.text}` : res.text; runText(id, text); }
      if (!res.toolCalls.length && !res.text.trim()) { finish("error", res.finish === "length" ? "The model used up its reply length without answering or calling a tool." : "The model sent an empty reply: no answer and no tool call. Run it again or pick another model."); return; }
      if (!res.toolCalls.length) { finish("done", res.finish === "length" ? "The model's reply was cut off (length limit)." : undefined); return; }
      if (steps.length >= maxSteps) { finish("stopped", `Stopped at the step limit (${maxSteps} tool calls).`); return; }
      messages.push({ role: "assistant", content: res.text, toolCalls: res.toolCalls });
      if (!machine()) { finish("error", "The machine was powered off while the operator was working."); return; }
      const images: Part[] = [];
      for (const call of res.toolCalls) {
        if (steps.length >= maxSteps) { messages.push({ role: "tool", toolCallId: call.id, name: call.name, content: "Not run: the step limit was reached." }); continue; }
        if (signal.aborted) { finish("stopped", "Stopped."); return; } // a file tool does not notice Stop itself
        const sid = `${turn}-${call.id || steps.length}`;
        setSteps((s) => [...s, { kind: "tool", id: sid, label: stepLabel(call), status: "running", args: JSON.stringify(call.args) }]);
        const out = await runOperatorTool(call, { vision, signal });
        setSteps((s) => s.map((x) => (x.id === sid ? { ...x, status: out.ok ? "ok" : "failed", detail: out.text.split("\n")[0]?.slice(0, 140), output: clipMiddleText(out.text, 20_000) } : x)));
        messages.push({ role: "tool", toolCallId: call.id, name: call.name, content: out.text });
        if (out.image) images.push({ type: "image", mediaType: out.image.mediaType, data: out.image.data });
      }
      if (images.length) messages.push({ role: "user", content: [{ type: "text", text: "The screenshot you asked for:" }, ...images] });
    }
  } catch (e) {
    if (signal.aborted || (e as Error).name === "AbortError") finish("stopped", "Stopped.");
    else finish("error", (e as Error).message);
  }
}

/* ------------------------------------------------------------------ recipes */

export function recipeHost(signal?: AbortSignal): RecipeHost {
  const b = useComputer.getState().booted;
  return {
    distro: b?.distro ?? "base", network: !!b?.network,
    exec: (command, o) => execCommand(command, { user: o?.user, input: o?.input, timeoutMs: o?.timeoutMs, signal }),
    fetch: (url) => guestFetch(url, signal),
    connect: (port, data) => guestConnect(port, data, signal),
    now: () => Date.now(),
  };
}

export const REPORTS_KEY = "computer.reports";

/** Run a recipe as a tracked run; its report is kept for the page (and exported from there). */
export async function runRecipeTracked(r: Recipe, params: Record<string, string>): Promise<RecipeReport> {
  if (!machine()) throw new Error("Boot the machine first.");
  const run = startRun({ scope: `${RECIPE_SCOPE}:${r.id}`, kind: "computer", title: `Recipe: ${r.title}`, route: "/computer", detail: r.summary });
  try {
    const report = await runRecipe(r, recipeHost(run.abort.signal), params, {
      signal: run.abort.signal,
      onStep: (s, i) => runSteps(run.id, (prev) => [...prev, { kind: "tool", id: String(i), label: s.label, status: s.status === "pass" ? "ok" : "failed", detail: s.assertions.map((x) => `${x.pass ? "✓" : "✗"} ${x.label}`).join("; ") || s.error, args: s.command, output: clipMiddleText([s.stdout, s.stderr && `stderr:\n${s.stderr}`, s.error && `error: ${s.error}`].filter(Boolean).join("\n"), 8000) }]),
    });
    setKept<RecipeReport[]>(REPORTS_KEY, (prev) => [report, ...(prev ?? [])].slice(0, 50));
    runText(run.id, `${report.status.toUpperCase()}: ${report.title}${report.skippedReason ? ` (${report.skippedReason})` : ""}`);
    finishRun(run.id, run.abort.signal.aborted ? "stopped" : report.status === "fail" ? "error" : "done", report.status === "skipped" ? `skipped: ${report.skippedReason}` : report.status);
    return report;
  } catch (e) {
    finishRun(run.id, run.abort.signal.aborted ? "stopped" : "error", (e as Error).message);
    throw e;
  }
}

/** The model AI Chat would use, when it can drive the machine. */
export function defaultOperatorModel(): ModelInfo | undefined {
  const { models, settings } = useApp.getState();
  return operatorModels(models, settings.localOnly)[0];
}
