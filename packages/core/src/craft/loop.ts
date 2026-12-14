/**
 * Craft loop, part 2: Study → Build → Check → Refine, up to N rounds.
 *
 * The same four-step workflow Craft Anything popularised: study the original, have a model (or coding agent) build it, check
 * the build against the original, and send the differences back for another round, until it is alike enough, runs out of
 * rounds, or stops improving. The best round is kept (a later round can be worse), and every round's score is reported.
 *
 * Pure orchestration: the caller supplies how to build (a model call, a plan run, a CLI agent) and how to read a build's page,
 * so it runs the same in the browser, the desktop app and tests.
 */
import { likeness, refineInstructions, studyBrief, type Likeness, type PageFingerprint } from "./likeness.js";

export type CraftFiles = Record<string, string>;
export type CraftEvent =
  | { type: "study"; brief: string }
  | { type: "build"; round: number; prompt: string }
  | { type: "built"; round: number; files: string[] }
  | { type: "check"; round: number; likeness: Likeness }
  | { type: "done"; reason: CraftResult["stoppedBecause"]; best: number; score: number };

export interface CraftRound { round: number; score: number; likeness: Likeness; files: CraftFiles }
export interface CraftResult { rounds: CraftRound[]; best: CraftRound | null; stoppedBecause: "target" | "rounds" | "no-progress" | "aborted" | "failed"; error?: string }

export interface CraftOptions {
  url: string;
  /** what the user asked for ("Recreate this website in plain HTML", "… as a single file") */
  request: string;
  original: PageFingerprint;
  /** build (round 1) or rebuild (later rounds) from the prompt; returns the project's files after the round */
  build: (prompt: string, round: number, signal?: AbortSignal) => Promise<CraftFiles>;
  /** read a build's page: its fingerprint (the caller picks the entry HTML, inlines CSS, or renders it) */
  read: (files: CraftFiles) => PageFingerprint | Promise<PageFingerprint>;
  /** refinement rounds after the first build (0–6, like Craft Anything's default range) */
  rounds?: number;
  /** stop once the build is this alike (0–100) */
  target?: number;
  onEvent?: (e: CraftEvent) => void;
  signal?: AbortSignal;
}

export const MAX_CRAFT_ROUNDS = 6;

export function firstBuildPrompt(o: Pick<CraftOptions, "url" | "request" | "original">): string {
  return [
    o.request.trim() || "Recreate this website.",
    "",
    "Study of the original (measured from its HTML and CSS):",
    studyBrief(o.original, o.url),
    "",
    "Build it so it matches the original's content, section order, navigation, colours and fonts. Recreate layout, style and behaviour; do not copy logos or photos (use placeholders) unless the user says they own them.",
    "Return every file in full, each in a fenced block whose info string is its path (```html index.html).",
  ].join("\n");
}

export async function craftLoop(o: CraftOptions): Promise<CraftResult> {
  const extra = Math.max(0, Math.min(MAX_CRAFT_ROUNDS, Math.floor(o.rounds ?? 2)));
  const target = o.target ?? 92;
  const rounds: CraftRound[] = [];
  const best = () => rounds.reduce<CraftRound | null>((b, r) => (!b || r.score > b.score ? r : b), null);
  const finish = (stoppedBecause: CraftResult["stoppedBecause"], error?: string): CraftResult => {
    const b = best();
    o.onEvent?.({ type: "done", reason: stoppedBecause, best: b?.round ?? 0, score: b?.score ?? 0 });
    return { rounds, best: b, stoppedBecause, ...(error ? { error } : {}) };
  };
  o.onEvent?.({ type: "study", brief: studyBrief(o.original, o.url) });
  let prompt = firstBuildPrompt(o);
  let flat = 0;
  for (let round = 1; round <= extra + 1; round++) {
    if (o.signal?.aborted) return finish("aborted");
    o.onEvent?.({ type: "build", round, prompt });
    let files: CraftFiles;
    try { files = await o.build(prompt, round, o.signal); }
    catch (e) { return finish(o.signal?.aborted ? "aborted" : "failed", (e as Error).message); }
    o.onEvent?.({ type: "built", round, files: Object.keys(files).sort() });
    const l = likeness(o.original, await o.read(files));
    o.onEvent?.({ type: "check", round, likeness: l });
    const prev = best();
    rounds.push({ round, score: l.score, likeness: l, files });
    if (l.score >= target) return finish("target");
    // two rounds in a row that gain less than a point: more rounds won't help
    flat = prev && l.score < prev.score + 1 ? flat + 1 : 0;
    if (flat >= 2) return finish("no-progress");
    prompt = refineInstructions(round, l);
  }
  return finish("rounds");
}

/** The page to compare in a build: index.html (or the first HTML file), with the build's own CSS files. */
export function buildPage(files: CraftFiles): { html: string; css: string[]; entry?: string } {
  const paths = Object.keys(files).sort();
  const entry = paths.find((p) => /(^|\/)index\.html?$/i.test(p)) ?? paths.find((p) => /\.html?$/i.test(p));
  return { html: entry ? files[entry]! : "", css: paths.filter((p) => /\.css$/i.test(p)).map((p) => files[p]!), entry };
}
