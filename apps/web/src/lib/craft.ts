/**
 * Craft loop (in the app) and Craft Anything (the user's own desktop install).
 *
 * The in-app loop is the workflow Craft Anything (github.com/storytold/craft-anything, MIT OR Apache-2.0) runs: study the
 * original page, have a model build it, measure how alike the build is (text, headings, section order, navigation, colours,
 * fonts, controls, media — from HTML and CSS, not pixels), send the differences back, and keep the best round. Every round's
 * files go into the workspace through the run journal, so History can show, diff and rewind each round.
 *
 * The desktop path starts the real `craft-anything-cli rebuild` through the bridge; its output streams back live.
 */
import { buildPage, chatWithContinuation, craftLoop, extractFiles, pageFingerprint, type CraftEvent, type CraftFiles, type CraftResult, type ModelInfo, type PageFingerprint } from "@omniforge/core";
import { useApp } from "./store";
import { loadProviders, pickModel } from "./ai";
import { fetchBinary } from "./binary";
import { readSSE } from "./bridge";
import { asRun, finishRun, runNote, runText, startRun } from "./runs";

/** A relative, safe file path (no absolute paths, no "..", no drive letters). */
export const safePath = (p: string): string | null => {
  const s = p.replace(/\\/g, "/").replace(/^\.\/+/, "").trim();
  if (!s || s.startsWith("/") || /^[a-z]:/i.test(s) || s.split("/").some((x) => x === ".." || x === "")) return null;
  return s.length <= 200 ? s : null;
};

/** The stylesheets a page links (absolute URLs, same order, at most `max`). */
export function linkedStylesheets(html: string, base: string, max = 5): string[] {
  const out: string[] = [];
  for (const m of html.matchAll(/<link\b[^>]*>/gi)) {
    const tag = m[0];
    if (!/\brel\s*=\s*["']?[^"'>]*\bstylesheet\b/i.test(tag)) continue;
    const href = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag); const h = href?.[1] ?? href?.[2] ?? href?.[3];
    if (!h) continue;
    try { const u = new URL(h, base); if (/^https?:$/.test(u.protocol) && !out.includes(u.href)) out.push(u.href); } catch { /* not a URL */ }
    if (out.length >= max) break;
  }
  return out;
}

export interface Study { url: string; html: string; css: string[]; fingerprint: PageFingerprint; skipped: string[] }

/** Fetch the original page and its stylesheets (robots.txt respected; private addresses refused unless the desktop app fetches). */
export async function studyPage(url: string, signal?: AbortSignal): Promise<Study> {
  const page = await fetchBinary(url, signal);
  const html = new TextDecoder().decode(page.bytes); const base = page.source ?? url;
  if (!/<html|<body|<div|<main|<h1/i.test(html)) throw new Error("That address did not return a web page (no HTML found).");
  const css: string[] = []; const skipped: string[] = [];
  for (const href of linkedStylesheets(html, base)) {
    try { css.push(new TextDecoder().decode((await fetchBinary(href, signal)).bytes).slice(0, 400_000)); }
    catch (e) { skipped.push(`${href}: ${(e as Error).message}`); }
  }
  return { url: base, html, css, fingerprint: pageFingerprint(html, css), skipped };
}

const MAX_CONTEXT = 150_000;
/** The current files, for a refine round (largest last, cut to fit). */
export function filesForPrompt(files: CraftFiles): string {
  let out = ""; const paths = Object.keys(files).sort((a, b) => files[a]!.length - files[b]!.length);
  for (const p of paths) {
    const block = `\n\`\`\`${p.split(".").pop() ?? ""} ${p}\n${files[p]}\n\`\`\`\n`;
    if (out.length + block.length > MAX_CONTEXT) { out += `\n(${p} is too long to repeat here; keep it unless the instructions say otherwise)\n`; continue; }
    out += block;
  }
  return out;
}

/** Merge a model's reply (path-named code fences) into the files. */
export function mergeReply(files: CraftFiles, reply: string): { files: CraftFiles; changed: string[] } {
  const next = { ...files }; const changed: string[] = [];
  const found = extractFiles(reply);
  for (const f of found) { const p = safePath(f.path); if (!p) continue; if (next[p] !== f.content) changed.push(p); next[p] = f.content; }
  // one unnamed HTML block is the page itself
  if (!found.some((f) => /\.html?$/i.test(f.path))) {
    const m = /```html?\s*\n([\s\S]*?)\n```/i.exec(reply);
    if (m && /<html|<body/i.test(m[1]!)) { if (next["index.html"] !== m[1]) changed.push("index.html"); next["index.html"] = m[1]!; }
  }
  return { files: next, changed };
}

export interface CraftRunOptions { url: string; request: string; rounds: number; target: number; folder: string; model?: ModelInfo; onEvent?: (e: CraftEvent | { type: "text"; round: number; text: string } | { type: "studied"; study: Study }) => void; signal?: AbortSignal }

/** Run the loop: a run in the registry (top bar, History), each round's files written to `folder` in the workspace. */
export async function runCraft(o: CraftRunOptions): Promise<CraftResult & { runId: string }> {
  const pick = o.model ? { model: o.model } : pickModel("code");
  if (!pick) throw new Error("No model is available. Connect a provider in AI Studio (or install a local model).");
  const model = pick.model;
  const { providers } = await loadProviders();
  const provider = providers.find((p) => p.id === model.provider); if (!provider) throw new Error(`Provider ${model.provider} is not available.`);
  const run = startRun({ scope: `craft:${o.folder}`, kind: "plan", title: `Craft loop · ${o.url.replace(/^https?:\/\//, "").slice(0, 60)}`, route: "/remake", projectId: useApp.getState().project?.id, model: `${model.provider}/${model.id}`, detail: o.request.slice(0, 4000), persist: { craft: true, url: o.url, rounds: o.rounds, target: o.target, folder: o.folder } });
  const signal = AbortSignal.any([run.abort.signal, ...(o.signal ? [o.signal] : [])]);
  let current: CraftFiles = {}; let status: "done" | "stopped" | "error" = "done"; let failure: string | undefined;
  const write = (files: CraftFiles) => asRun(run.id, () => useApp.getState().mutate((p) => {
    const ws = { ...p.workspace.files };
    for (const k of Object.keys(ws)) if (k.startsWith(`${o.folder}/`)) delete ws[k];
    for (const [k, v] of Object.entries(files)) ws[`${o.folder}/${k}`] = v;
    return { ...p, workspace: { ...p.workspace, files: ws } };
  }));
  const save = (files: CraftFiles, label: string) => { write(files); runNote(run.id, label); };
  try {
    runNote(run.id, `Studying ${o.url}`);
    const study = await studyPage(o.url, signal);
    o.onEvent?.({ type: "studied", study });
    if (study.skipped.length) runNote(run.id, `Stylesheets not fetched: ${study.skipped.join("; ").slice(0, 500)}`);
    let log = "";
    const result = await craftLoop({
      url: study.url, request: o.request, original: study.fingerprint, rounds: o.rounds, target: o.target, signal,
      onEvent: (e) => { o.onEvent?.(e); if (e.type === "check") runNote(run.id, `Check ${e.round}: ${e.likeness.score}% alike`); },
      build: async (prompt, round) => {
        const full = round === 1 ? prompt : `${prompt}\n\nThe current files:\n${filesForPrompt(current)}\nReply with the COMPLETE new content of every file you change, each in a code fence whose info line names its path (for example \`\`\`html index.html). Files you do not repeat are kept.`;
        let text = "";
        for await (const e of chatWithContinuation(provider, { model: model.id, system: "You rebuild web pages faithfully as original code. Reply with files in path-named code fences.", messages: [{ role: "user", content: full }], signal, maxTokens: Math.min(model.maxOutput ?? 8192, 32_000) })) {
          if (e.type === "text") { text += e.text; o.onEvent?.({ type: "text", round, text }); runText(run.id, `${log}${text}`); }
        }
        log += `\n\n--- round ${round} ---\n${text}`;
        const merged = mergeReply(current, text);
        if (!Object.keys(merged.files).some((p) => /\.html?$/i.test(p))) throw new Error(`Round ${round} returned no HTML file to compare.`);
        current = merged.files; save(current, `Round ${round}: ${merged.changed.join(", ") || "no changes"}`);
        return current;
      },
      read: (files) => { const pg = buildPage(files); return pageFingerprint(pg.html, pg.css); },
    });
    // the workspace keeps the best round (History still has every round, to diff or rewind to)
    if (result.best && result.best.files !== current) save(result.best.files, `Kept the best round: ${result.best.round} (${result.best.score}% alike)`);
    if (result.stoppedBecause === "aborted") status = "stopped";
    if (result.stoppedBecause === "failed") { status = "error"; failure = result.error; }
    return { ...result, runId: run.id };
  } catch (e) {
    status = signal.aborted ? "stopped" : "error"; failure = (e as Error).message;
    throw e;
  } finally { finishRun(run.id, status, failure); }
}

/* ---------------- Craft Anything on the desktop (the user's own install) ---------------- */

export interface CraftAnythingStatus { status: "available" | "not-installed" | "needs-configuration"; path?: string; version?: string; detail?: string; checks?: { name: string; ok: boolean; detail?: string }[]; install: { url: string; steps: string[] } }

export async function craftAnythingStatus(light = false): Promise<CraftAnythingStatus | null> {
  const b = useApp.getState().bridge; if (!b) return null;
  return b.json<CraftAnythingStatus>("GET", `/bridge/craft/status${light ? "?light=1" : ""}`);
}

/** Start `craft-anything-cli rebuild`; lines stream to `onLine` until it ends. */
export async function runCraftAnything(o: { target: string; request: string; rounds: number; mode: "clean-room" | "deep"; buildWith?: string; root?: string; onLine: (text: string) => void; signal?: AbortSignal }): Promise<{ id: string; state: string; code?: number | null }> {
  const b = useApp.getState().bridge; if (!b) throw new Error("Craft Anything runs through the desktop app.");
  const meta = await b.json<{ id: string }>("POST", "/bridge/craft/rebuild", { target: o.target, request: o.request, rounds: o.rounds, mode: o.mode, buildWith: o.buildWith, root: o.root });
  const onAbort = () => void b.json("POST", `/bridge/jobs/${meta.id}/cancel`).catch(() => {});
  o.signal?.addEventListener("abort", onAbort, { once: true });
  let end: { state: string; code?: number | null } = { state: "running" };
  try {
    const res = await b.raw("GET", `/bridge/jobs/${meta.id}/stream`, undefined, o.signal);
    await readSSE(res, (ev, d) => { if (ev === "line") o.onLine(String(d.text)); else if (ev === "end") end = { state: d.state, code: d.code }; }, o.signal);
  } finally { o.signal?.removeEventListener("abort", onAbort); }
  return { id: meta.id, ...end };
}
