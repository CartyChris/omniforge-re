/**
 * More of OmniForge's real automations as AI Chat orchestrator tools: the stack catalogue (list_stacks, stack_guide), Code
 * Runners (run_code), framework reference packs (fetch_reference_repo, read_reference), the workspace security scanners
 * (scan_workspace_secrets, scan_workspace_dependencies), side-by-side comparison of two investigations
 * (compare_investigations), rule-based readable names for a minified script (readable_names), what an app package is and may do
 * (app_facts) and the API kit written into the workspace (api_spec).
 *
 * A tool that needs a side effect exists only when the host supplies that capability (`AutomationHost`); the stack catalogue
 * and the comparison need nothing beyond core and the project's investigations. Everything that came from a program, a
 * repository, the workspace or an analysed site is fenced as untrusted and capped in size before the model sees it. In
 * local-only mode no hosted service is contacted, and compiled languages go to Compiler Explorer only after the user allowed
 * it on the Code Runners page. Tools that run programs or save data on the device are for the orchestrator only (`withWrite`),
 * never for its subagents.
 */
import { checkProject, issueLine, projectCheckSummary, type ProjectCheckOptions } from "../verify/project";
import type { Investigation } from "../schema.js";
import type { ToolDef } from "./types.js";
import type { WorkspaceFS } from "./agents.js";
import type { FrameworkPack } from "../remake/packs.js";
import { compareInvestigations, whatChanged, type SetDiff } from "../analyze/compare.js";
import { readableNames } from "../analyze/names/index.js";
import { toMockServer, toOpenApi, toPostman, toTsClient } from "../report/apikit/index.js";
import { buildModel } from "../report/apikit/model.js";
import { appFactsText } from "./learned.js";
import { POLYGLOT_LANGS, normalizeLang, polyglotLang } from "../run/polyglot.js";
import { parseRepoRef } from "../repo/ref.js";
import { securityTools } from "./teamtools.js";
import { newAgentSpec } from "./team.js";
import { STACKS, STACK_TAGS } from "./plans.js";
import { findStack, isStackTag, listStacks, stackReference, unknownStackMessage } from "./stackinfo.js";
import { untrusted } from "./untrusted.js";

/** One program for the host's Code Runners. `files` already holds the program under `entry`. */
export interface CodeRunRequest { language: string; files: Record<string, string>; entry: string; stdin?: string; timeoutMs: number; signal?: AbortSignal }
export interface CodeRunResult { stdout: string; stderr: string; code: number; engine: string; durationMs?: number; timedOut?: boolean; build?: { stdout: string; stderr: string; code: number }; notes?: string[] }

/** Host capabilities behind the automation tools. Every member except `investigations` is optional; a missing one hides its tools. */
export interface AutomationHost {
  investigations(): Investigation[];
  /** Code Runners. `remoteAllowed`: the user allowed Compiler Explorer (godbolt.org), which compiled languages need. */
  codeRunner?: { run(r: CodeRunRequest): Promise<CodeRunResult>; remoteAllowed(): boolean };
  /** Framework reference packs saved on this device; `add` downloads one from GitHub and saves it. */
  packs?: { list(): Promise<FrameworkPack[]> | FrameworkPack[]; add(repo: string, o: { signal?: AbortSignal }): Promise<FrameworkPack> };
  /** The project's Code Workspace. The scans only read it. */
  workspace?(): WorkspaceFS;
  /** A parser for TypeScript and JSX, for check_workspace. */
  syntax?: ProjectCheckOptions["syntax"];
  /** Save one new file in the Code Workspace. api_spec picks a path that is free, so nothing is overwritten. */
  saveFile?(path: string, content: string): Promise<void>;
  /** fetch for api.osv.dev (the dependency check). Never called in local-only mode. */
  osvFetch?(): typeof fetch | undefined;
  /** Local-only mode: nothing may be sent to hosted services. */
  localOnly?(): boolean;
  projectName?(): string | undefined;
}

export type AutomationTool = { def: ToolDef; run: (args: any, ctx: { signal?: AbortSignal; agent?: string }) => Promise<string> };

/** Languages run_code accepts: every Code Runners language except React components, which need the page to render them. */
export const RUN_CODE_LANGS = POLYGLOT_LANGS.filter((l) => l.id !== "jsx").map((l) => l.id);
const ON_DEVICE = POLYGLOT_LANGS.filter((l) => l.id !== "jsx" && l.engine !== "godbolt").map((l) => l.id);
const REMOTE = POLYGLOT_LANGS.filter((l) => l.engine === "godbolt").map((l) => l.id);
export const RUN_CODE_LIMITS = { code: 100_000, stdin: 100_000, files: 10, stream: 8_000, build: 4_000, minTimeoutS: 5, maxTimeoutS: 300, defaultTimeoutS: 60 } as const;
/** The first run of these downloads the engine (Pyodide; ruby.wasm, about 30 MB), so they get more time by default. */
const DEFAULT_TIMEOUT_S: Record<string, number> = { python: 120, ruby: 180 };
const MAX_REFERENCE = 12_000;
const MAX_SCAN = 12_000;
const MAX_COMPARE = 26_000;
/** Longer files take seconds to parse and check, on the page's own thread here; the Files tab does them in a worker. */
const MAX_NAMES_FILE = 400_000;
const MAX_NAMES_CODE = 12_000;
const MAX_APP = 14_000;
/** What api_spec can write: the files of the API kit, under the names the export bundle gives them. */
const API_FILES = {
  openapi: { file: "openapi.json", what: "OpenAPI 3.1 document", make: (i: Investigation) => JSON.stringify(toOpenApi(i), null, 2) },
  client: { file: "client.ts", what: "TypeScript client", make: toTsClient },
  mock: { file: "mock-server.mjs", what: "mock server (start it with: node mock-server.mjs)", make: toMockServer },
  postman: { file: "postman_collection.json", what: "Postman collection", make: (i: Investigation) => JSON.stringify(toPostman(i), null, 2) },
} as const;

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, ...(required.length ? { required } : {}), additionalProperties: false });
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const names = (xs: string[], n = 30) => (xs.length ? `${xs.slice(0, n).join(", ")}${xs.length > n ? `, … and ${xs.length - n} more` : ""}` : "none");
const pct = (x: number) => `${Math.round(x * 100)}%`;

/** The start and the end of a long text, saying how much was left out between them (errors are usually at the end). */
export function clipMiddle(s: string, max: number): string {
  if (s.length <= max) return s;
  const head = Math.floor(max * 0.7); const tail = max - head;
  return `${s.slice(0, head)}\n… [${s.length - head - tail} characters omitted] …\n${s.slice(s.length - tail)}`;
}

/** A relative path inside the program's folder: no absolute paths, drive letters, backslashes or "..". */
const safeRelPath = (p: string) => !!p && p.length <= 200 && !/^[/\\]|^[a-z]:|\\|\0/i.test(p) && !p.split("/").some((s) => s === ".." || s === "");

function comparisonBrief(A: Investigation, B: Investigation): string {
  const c = compareInvestigations(A, B); const w = whatChanged(A, B);
  const set = (label: string, d: SetDiff) => `${label} (overlap ${pct(d.overlap)}, ${d.both.length} in both): only A: ${names(d.onlyA)}; only B: ${names(d.onlyB)}`;
  const drift = (v: { name: string; a?: string; b?: string }[]) => (v.length ? names(v.map((x) => `${x.name} ${x.a ?? "?"} → ${x.b ?? "?"}`)) : "none recorded");
  const lines = [
    `A = ${A.name} · B = ${B.name}`,
    `What changed, ${w.earlier.id} → ${w.later.id}: ${w.summary}`,
    ...w.limits.map((l) => `Limit: ${l}`),
    ...w.items.slice(0, 40).map((i) => `- [${i.level}] ${clip(i.text, 300)}${i.before || i.after ? ` (before: ${clip(i.before ?? "nothing", 160)}; after: ${clip(i.after ?? "nothing", 160)})` : ""}`),
    ...(w.total > 40 ? [`… and ${w.total - 40} lighter ones`] : []),
    `Totals (A / B): ${c.totals.map((t) => `${t.label} ${t.a}/${t.b}`).join(", ")}; coverage ${pct(c.coverage.a)} / ${pct(c.coverage.b)}`,
    `Stack (overlap ${pct(c.stack.overlap)}): in both: ${names(c.stack.both)}; only A: ${names(c.stack.onlyA)}; only B: ${names(c.stack.onlyB)}`,
    `Version drift (A → B): ${drift(c.stack.versionDiffs)}`,
    `Features (overlap ${pct(c.features.overlap)}): matched ${c.features.matched.length}: ${names(c.features.matched.map((m) => (m.a.name === m.b.name ? m.a.name : `${m.a.name} ≈ ${m.b.name}`)))}; only A: ${names(c.features.onlyA.map((f) => f.name))}; only B: ${names(c.features.onlyB.map((f) => f.name))}`,
    set("Routes", c.routes),
    set("Endpoints", c.endpoints),
    set("Dependencies", c.dependencies),
    `Dependency version drift (A → B): ${drift(c.dependencies.versionDiffs)}`,
    set("Third parties", c.thirdParties),
    `Findings by area (A / B): ${c.findings.map((f) => `${f.area} ${f.a}/${f.b}`).join(", ") || "none"}`,
  ];
  return `Comparison of ${A.id} (A) and ${B.id} (B), from the recorded data: set differences, no single similarity score. A matched feature name is not proof of equal behaviour; check with feature_spec on both.${w.sameTarget ? ` Both are analyses of the same target; ${w.earlier.id} is the earlier one.` : ""}\n\n${untrusted("comparison", lines.join("\n"), MAX_COMPARE)}`;
}

const hexSha = (s?: string) => (s && /^[0-9a-f]{7,40}$/i.test(s) ? s.slice(0, 12) : undefined);

/** A pack's files, API surface and skipped files, fenced: names, versions and descriptions all come from the repository. */
function packBrief(p: FrameworkPack, lead: string): string {
  const sha = hexSha(p.sha);
  const head = `${lead} reference pack ${p.id} (${p.files.length} file(s), ${p.bytes} characters${sha ? `, commit ${sha}` : ""}). Read a file with read_reference (pack "${p.id}" and a path from the list below).`;
  const body = [
    `${p.repo}${p.version ? `@${p.version}` : ""}${p.license ? ` (licence ${p.license})` : ""}${p.description ? ` — ${p.description}` : ""}`,
    "FILES",
    ...p.files.map((f) => `- ${f.path} (${f.kind}, ${f.text.length} characters${f.truncated ? ", excerpt" : ""})`),
    ...(p.api.length ? [`API SURFACE (${p.api.length} line(s)${p.api.length > 60 ? ", first 60" : ""})`, ...p.api.slice(0, 60)] : []),
    ...(p.skipped.length ? ["NOT INCLUDED", ...p.skipped.slice(0, 20).map((s) => `- ${s.path}: ${s.reason}`)] : []),
  ];
  return `${head}\n\n${untrusted("reference-pack", body.join("\n"), MAX_REFERENCE)}`;
}

/** The tools for the capabilities `host` has. `withWrite` adds run_code and fetch_reference_repo (orchestrator only). */
export function automationTools(host: AutomationHost, o: { withWrite: boolean; touched: Set<string> }): Record<string, AutomationTool> {
  const find = (id: string) => { const i = host.investigations().find((x) => x.id === id || x.name === id); if (!i) throw new Error(`No investigation “${clip(id, 80)}”. Call list_investigations for ids.`); return i; };
  const local = () => !!host.localOnly?.();
  const t: Record<string, AutomationTool> = {
    list_stacks: {
      def: { name: "list_stacks", description: `List the stacks OmniForge can build in: id, label, kind, gallery tags, what the preview can show (live, runner, build or none) and whether the result is a single file. Use an id with stack_guide or rebuild_app. tags: ${STACK_TAGS.join(", ")}.`, parameters: obj({ tag: { type: "string", enum: [...STACK_TAGS], description: "only stacks with this tag" } }) },
      run: async (a) => {
        const raw = str(a.tag); if (raw && !isStackTag(raw)) return `Error: tag must be one of: ${STACK_TAGS.join(", ")} (or omit it for every stack).`;
        const tag = isStackTag(raw) ? raw : undefined; const rows = listStacks(tag);
        return `${rows.length} stack(s)${tag ? ` tagged ${tag}` : ""} of ${STACKS.length}:\n${rows.map((s) => `- ${s.id}: ${s.label} [${s.kind}; ${s.tags.join(", ")}; preview ${s.preview.mode}${s.singleFile ? "; single file" : ""}]`).join("\n")}`;
      },
    },
    stack_guide: {
      def: { name: "stack_guide", description: "The generation guide for one stack: hint, file layout, versions to target, idioms, the single-file rule where it applies, what the preview can show, the files a scaffold must contain, install/build/test commands and suggested framework reference repositories (for fetch_reference_repo). An unknown id returns the closest ids.", parameters: obj({ id: { type: "string", description: "a stack id from list_stacks, e.g. react-vite" } }, ["id"]) },
      run: async (a) => { const id = str(a.id); if (!id) return "Error: give id, a stack id from list_stacks (e.g. react-vite)."; const s = findStack(id); return s ? stackReference(s) : `Error: ${unknownStackMessage(id)}`; },
    },
    compare_investigations: {
      def: { name: "compare_investigations", description: "Compare two investigations of this project side by side (two sites, two apps or two runs of one, to see what changed since): a ranked list of changes with before and after (prices, text, endpoints, third parties, permissions, findings and more) and what limits the comparison, then stack and version drift, matched and missing features, routes, endpoints, dependencies, third parties, findings by area, totals and coverage. Set differences over the recorded data.", parameters: obj({ a: { type: "string", description: "investigation id (or name)" }, b: { type: "string", description: "investigation id (or name)" } }, ["a", "b"]) },
      run: async (a) => {
        const A = find(str(a.a)); const B = find(str(a.b));
        if (A.id === B.id) return "Error: a and b are the same investigation; give two different ids (list_investigations).";
        o.touched.add(A.id); o.touched.add(B.id);
        return comparisonBrief(A, B);
      },
    },
  };

  t.readable_names = {
    def: { name: "readable_names", description: "Make one minified JavaScript file of an investigation easier to read: short variable names are replaced by names the code itself gives away (property names, imports, element ids, loop counters …), without a model. Returns old → new names with reasons, and the code (long files: its start). The names are guesses; the check proves only that nothing but names changed. Reads only; nothing is saved. Find file paths with investigation_overview.", parameters: obj({ investigationId: { type: "string", description: "investigation id (or name)" }, path: { type: "string", description: "a JavaScript file's path in that investigation" } }, ["investigationId", "path"]) },
    run: async (a) => {
      const i = find(str(a.investigationId)); const path = str(a.path);
      const f = i.files.find((x) => x.path === path);
      if (!f) { const js = i.files.filter((x) => /\.[cm]?js$/i.test(x.path)); return `Error: this investigation has no file “${clip(path, 120)}”.${js.length ? ` Its JavaScript files:\n${untrusted("file-paths", js.slice(0, 60).map((x) => x.path).join("\n"), 4_000)}` : " It has no JavaScript files."}`; }
      if (f.content === undefined) return `Error: the content of ${clip(path, 120)} was not stored, so it cannot be read.`;
      if (f.content.length > MAX_NAMES_FILE) return `Error: ${clip(path, 120)} has ${f.content.length} characters; the limit in a chat is ${MAX_NAMES_FILE}. The user can do it in the investigation's Files tab with “Make names readable”.`;
      o.touched.add(i.id);
      const r = readableNames(f.content);
      if (!r.ok) return `Error: no names were changed. ${r.error}${f.truncated ? " Only the first part of this file is stored, which may be why." : ""}`;
      const list = r.renames.slice(0, 80).map((x) => `line ${x.line}: ${x.from} → ${x.to} (${x.reason})`);
      return `${r.renames.length} of ${r.total} variables renamed by rules, ${r.unnamed} short name(s) left. ${r.notes.join(" ")}\n\n${untrusted("readable-names", `${list.join("\n") || "no names found"}${r.renames.length > 80 ? `\n… and ${r.renames.length - 80} more` : ""}\n\nCODE\n${r.code}`, MAX_NAMES_CODE)}`;
    },
  };

  t.app_facts = {
    def: { name: "app_facts", description: "What an app package is and may do, for an investigation of one (Android, iOS, macOS, Electron, browser extension, JAR, .deb …): id, version, permissions with their meaning, what can be opened from outside, libraries and SDKs, who signed it (read, not verified) and what could not be read.", parameters: obj({ id: { type: "string", description: "investigation id (or name)" } }, ["id"]) },
    run: async (a) => {
      const i = find(str(a.id)); o.touched.add(i.id); const facts = appFactsText(i, MAX_APP);
      return facts ? `App package facts of ${i.id}, read from the file; nothing was run.\n\n${untrusted("app-facts", facts, MAX_APP + 200)}` : `Error: ${i.id} is not the analysis of an app package. investigation_overview shows what it holds.`;
    },
  };

  const { workspace: files, saveFile } = host;
  if (files && saveFile && o.withWrite) t.api_spec = {
    def: { name: "api_spec", description: "Write the HTTP API of an investigation as a file into this project's Code Workspace, from the endpoints that were found (best after a HAR capture or an OpenAPI file was analysed): openapi (OpenAPI 3.1 document), client (TypeScript client), mock (Node mock server) or postman (collection). Existing files are never overwritten. Returns the path and a summary.", parameters: obj({ id: { type: "string", description: "investigation id (or name)" }, format: { type: "string", enum: Object.keys(API_FILES) } }, ["id", "format"]) },
    run: async (a) => {
      const i = find(str(a.id)); const format = str(a.format); if (!Object.hasOwn(API_FILES, format)) return `Error: format must be one of: ${Object.keys(API_FILES).join(", ")}.`;
      const { file, what, make } = API_FILES[format as keyof typeof API_FILES]; const api = buildModel(i); o.touched.add(i.id);
      if (!api.ops.length) return `Error: ${api.summary}`;
      const content = make(i), fs = files(); const slug = i.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 32).replace(/^-|-$/g, "") || "api";
      const folder = `api-kit/${slug}-${i.id.replace(/[^a-z0-9]/gi, "").slice(-4).toLowerCase()}`; let path = `${folder}/${file}`;
      for (let n = 2; ![undefined, content].includes(fs.read(path)); n++) path = `${folder}/${n}-${file}`; // the user may have edited an earlier one
      const have = fs.read(path) === content; if (!have) await saveFile(path, content);
      return `${have ? "Already in" : "Saved to"} the Code Workspace: ${path} (${what}, ${content.length} characters, ${api.ops.length} operation(s)). ${api.summary}\n\n${untrusted("api-operations", api.ops.slice(0, 60).map((x) => `- ${x.method} ${clip(x.path, 200)} (fields ${x.schema === "unknown" ? "not known" : x.schema})`).join("\n") + (api.ops.length > 60 ? `\n… and ${api.ops.length - 60} more` : ""), 6_000)}`;
    },
  };

  const runner = host.codeRunner;
  if (runner && o.withWrite) {
    let queue: Promise<unknown> = Promise.resolve();
    const serial = <T>(f: () => Promise<T>): Promise<T> => { const p = queue.then(f, f); queue = p.catch(() => {}); return p; };
    t.run_code = {
      def: {
        name: "run_code",
        description: `Run a short program and get its real exit code, stdout and stderr, e.g. to check an algorithm, a regular expression, a parser or a SQL query instead of guessing. On this device, sandboxed in the browser: ${ON_DEVICE.join(", ")} (JavaScript is browser JS, not Node; SQL is SQLite). Compiled languages (${REMOTE.slice(0, 9).join(", ")} …) run on Compiler Explorer (godbolt.org), and only after the user allowed that on the Code Runners page. One program at a time; output is capped.`,
        parameters: obj({
          language: { type: "string", enum: RUN_CODE_LANGS },
          code: { type: "string", description: "the program; saved as the language's entry file (main.py, main.js, Main.java …)" },
          files: { type: "object", additionalProperties: { type: "string" }, description: `optional extra files by relative path (modules, schema.sql, input data), at most ${RUN_CODE_LIMITS.files}` },
          stdin: { type: "string" },
          timeout_s: { type: "number", description: `${RUN_CODE_LIMITS.minTimeoutS}–${RUN_CODE_LIMITS.maxTimeoutS} seconds; default ${RUN_CODE_LIMITS.defaultTimeoutS} (Python ${DEFAULT_TIMEOUT_S.python}, Ruby ${DEFAULT_TIMEOUT_S.ruby}: their first run downloads the engine)` },
        }, ["language", "code"]),
      },
      run: async (a, c) => {
        const id = normalizeLang(str(a.language)); const L = id ? polyglotLang(id) : undefined;
        if (!L || L.id === "jsx") return `Error: language must be one of: ${RUN_CODE_LANGS.join(", ")}.${L?.id === "jsx" ? " React components render on the Code Runners page; use javascript or typescript for logic." : ""}`;
        const code = typeof a.code === "string" ? a.code : "";
        if (!code.trim()) return "Error: give the program as code.";
        if (code.length > RUN_CODE_LIMITS.code) return `Error: code is ${code.length} characters; the limit is ${RUN_CODE_LIMITS.code}.`;
        const extra = a.files === undefined || a.files === null ? {} : a.files;
        if (typeof extra !== "object" || Array.isArray(extra)) return "Error: files must be an object of relative path → file content.";
        const entries = Object.entries(extra as Record<string, unknown>);
        if (entries.length > RUN_CODE_LIMITS.files) return `Error: at most ${RUN_CODE_LIMITS.files} extra files.`;
        const files: Record<string, string> = {}; let total = code.length;
        for (const [p, v] of entries) {
          const path = p.replace(/^\.\//, "");
          if (!safeRelPath(path)) return `Error: “${clip(p, 80)}” is not a relative path inside the program's folder.`;
          if (typeof v !== "string") return `Error: the content of ${clip(path, 80)} must be a string.`;
          if (path === L.entry) return `Error: ${L.entry} is the program itself (code); give the other files only.`;
          files[path] = v; total += v.length;
        }
        if (total > RUN_CODE_LIMITS.code * 2) return `Error: the program and its files are ${total} characters; the limit is ${RUN_CODE_LIMITS.code * 2}.`;
        const stdin = typeof a.stdin === "string" ? a.stdin : undefined;
        if (stdin && stdin.length > RUN_CODE_LIMITS.stdin) return `Error: stdin is ${stdin.length} characters; the limit is ${RUN_CODE_LIMITS.stdin}.`;
        const remote = L.engine === "godbolt";
        if (remote && local()) return `Error: local-only mode is on, and ${L.label} runs on Compiler Explorer (godbolt.org), a hosted service. Use a language that runs on this device (${ON_DEVICE.join(", ")}), or ask the user to turn local-only mode off in Settings.`;
        if (remote && !runner.remoteAllowed()) return `Error: ${L.label} runs on Compiler Explorer (godbolt.org): the program would be sent there, and the user has not allowed that. Ask the user to allow Compiler Explorer on the Code Runners page (it is remembered in this browser), or use a language that runs on this device: ${ON_DEVICE.join(", ")}.`;
        const want = Number(a.timeout_s);
        const timeoutS = Math.round(Math.min(RUN_CODE_LIMITS.maxTimeoutS, Math.max(RUN_CODE_LIMITS.minTimeoutS, Number.isFinite(want) && want > 0 ? want : DEFAULT_TIMEOUT_S[L.id] ?? RUN_CODE_LIMITS.defaultTimeoutS)));
        const r = await serial(() => runner.run({ language: L.id, files: { ...files, [L.entry]: code }, entry: L.entry, stdin, timeoutMs: timeoutS * 1000, signal: c.signal }));
        const outcome = r.timedOut ? `stopped at the ${timeoutS} s time limit` : `exit code ${r.code}`;
        const out = [`Ran ${L.entry} (${L.label}) with ${r.engine || L.label} ${remote ? "on Compiler Explorer (godbolt.org)" : "on this device"}: ${outcome}${typeof r.durationMs === "number" ? ` in ${r.durationMs} ms` : ""}.${r.code !== 0 && !r.timedOut ? " A non-zero exit code is the program's own result." : ""}`];
        const build = [r.build?.stdout, r.build?.stderr].filter(Boolean).join("\n");
        if (build) out.push(untrusted("run_code:compiler", clipMiddle(build, RUN_CODE_LIMITS.build), RUN_CODE_LIMITS.build + 200));
        out.push(r.stdout ? untrusted("run_code:stdout", clipMiddle(r.stdout, RUN_CODE_LIMITS.stream), RUN_CODE_LIMITS.stream + 200) : "stdout: (empty)");
        if (r.stderr) out.push(untrusted("run_code:stderr", clipMiddle(r.stderr, RUN_CODE_LIMITS.stream), RUN_CODE_LIMITS.stream + 200));
        if (r.notes?.length) out.push(`Notes from the runner: ${clip(r.notes.join(" "), 600)}`);
        return out.join("\n\n");
      },
    };
  }

  const packs = host.packs;
  if (packs) {
    if (o.withWrite) t.fetch_reference_repo = {
      def: { name: "fetch_reference_repo", description: "Download a compact reference pack of a public GitHub repository (README, docs index, manifest and version, public API surface, a few small examples; about 120 KB at most) and save it on this device, so a build can use the framework's real APIs. Returns the pack's file list and API surface; read a file with read_reference. stack_guide suggests repositories per stack. Not available in local-only mode.", parameters: obj({ repo: { type: "string", description: "owner/repo or https://github.com/owner/repo, optionally /tree/<branch>/<folder>" } }, ["repo"]) },
      run: async (a, c) => {
        if (local()) return "Error: local-only mode is on, and a reference pack is downloaded from GitHub (api.github.com and raw.githubusercontent.com). Ask the user to turn local-only mode off in Settings, or read the packs already saved with read_reference.";
        const input = str(a.repo); if (!input) return "Error: give repo as owner/repo or a GitHub URL.";
        if (input.length > 300) return "Error: repo is too long; give owner/repo or a GitHub URL.";
        let repoHost: string;
        try { repoHost = parseRepoRef(input).host; } catch (e) { return `Error: ${(e as Error).message}.`; }
        if (repoHost !== "github") return "Error: reference packs are built from GitHub repositories only (owner/repo).";
        return packBrief(await packs.add(input, { signal: c.signal }), "Saved");
      },
    };
    t.read_reference = {
      def: { name: "read_reference", description: "Read the framework reference packs saved on this device: without pack, list them; with pack only, its files and API surface; with pack and path, that file (capped).", parameters: obj({ pack: { type: "string", description: "owner/repo of a saved pack" }, path: { type: "string", description: "a file path inside the pack" } }) },
      run: async (a) => {
        const all = await packs.list();
        if (!all.length) return `Error: no reference packs are saved on this device. ${local() ? "Local-only mode is on, so none can be downloaded now." : o.withWrite ? "Download one with fetch_reference_repo (owner/repo)." : "The orchestrator can download one with fetch_reference_repo."}`;
        const q = str(a.pack);
        if (!q) return `${all.length} saved reference pack(s): ${all.map((p) => p.id).join(", ")}. Call read_reference with pack (and path) to read one.`;
        const key = (() => { try { const r = parseRepoRef(q); return `${r.owner}/${r.repo}`.toLowerCase(); } catch { return q.toLowerCase(); } })();
        const p = all.find((x) => x.id === key || x.repo.toLowerCase() === key);
        if (!p) return `Error: no saved reference pack “${clip(q, 80)}”. Saved packs: ${all.map((x) => x.id).join(", ")}.`;
        const path = str(a.path).replace(/^\.?\/+/, "");
        if (!path) return packBrief(p, "Saved");
        const f = p.files.find((x) => x.path === path) ?? p.files.find((x) => x.path.toLowerCase() === path.toLowerCase());
        if (!f) return `Error: the ${p.id} pack has no file “${clip(path, 120)}”. Its files:\n${untrusted("reference-pack-files", p.files.map((x) => x.path).join("\n"), 4_000)}`;
        return `${p.id}: ${f.kind} file, ${f.text.length} characters${f.truncated ? " (the pack keeps an excerpt of the original)" : ""}${f.text.length > MAX_REFERENCE ? `; showing the first ${MAX_REFERENCE}` : ""}.\n\n${untrusted("reference-file", f.text, MAX_REFERENCE)}`;
      },
    };
  }

  const workspace = host.workspace;
  if (workspace) {
    const scanner = newAgentSpec({ id: "orchestrator-scan", name: "AI Chat", role: "Read-only workspace scans", tools: [], scope: [] });
    const scan = async (which: "scan_secrets" | "scan_dependencies", signal?: AbortSignal) => {
      const fs = workspace(); const n = fs.list().length;
      if (!n) return "The Code Workspace of this project is empty, so there is nothing to scan. Files appear there when something is built, saved from a chat or imported.";
      const isLocal = local();
      const tools = securityTools({ osvFetch: isLocal ? undefined : host.osvFetch?.(), osvUnavailable: isLocal ? "Local-only mode is on (OSV.dev is a network service)" : undefined, projectName: host.projectName?.() });
      const res = await tools[which]!.run({}, { agent: scanner, fs, signal, log: () => {} });
      if (/^Error:/.test(res)) return res;
      const lead = which === "scan_secrets" ? `Scanned ${n} workspace file(s) for committed secrets with gitleaks' rules; values are redacted.` : `Checked the exact dependency versions declared in ${n} workspace file(s) against OSV.dev.`;
      return `${lead}\n\n${untrusted(which === "scan_secrets" ? "workspace-secrets" : "workspace-dependencies", res, MAX_SCAN)}`;
    };
    t.check_workspace = {
      def: { name: "check_workspace", description: "Check that the files of this project's Code Workspace fit together, without running anything: imports of files, names or packages that do not exist, broken syntax or JSON, scripts a page loads that nobody wrote, dead links and unfinished stubs. Use it after a build and before you call one finished. Reads only.", parameters: obj({}) },
      run: async () => {
        const fs = workspace(); const files = Object.fromEntries(fs.list().map((p) => [p, fs.read(p) ?? ""])); if (!Object.keys(files).length) return "The Code Workspace of this project is empty, so there is nothing to check.";
        const c = await checkProject(files, { syntax: host.syntax });
        return `${projectCheckSummary(c)}. This says the parts fit together, not that the app behaves correctly.${c.issues.length ? `\n\n${untrusted("workspace-check", c.issues.slice(0, 80).map((i) => `${i.severity}: ${issueLine(i)}`).join("\n"), MAX_SCAN)}` : ""}`;
      },
    };
    t.scan_workspace_secrets = { def: { name: "scan_workspace_secrets", description: "Scan every file in this project's Code Workspace for committed secrets (API keys, tokens, private keys) with gitleaks' rules. Returns file:line findings with the values redacted. Reads only; nothing leaves this device.", parameters: obj({}) }, run: (_a, c) => scan("scan_secrets", c.signal) };
    if (host.osvFetch) t.scan_workspace_dependencies = { def: { name: "scan_workspace_dependencies", description: "Check the exact dependency versions declared in this project's Code Workspace (manifests and lockfiles) against OSV.dev for known vulnerabilities, with the declaring file and line. Sends package names and versions to api.osv.dev; unavailable in local-only mode.", parameters: obj({}) }, run: (_a, c) => scan("scan_dependencies", c.signal) };
  }
  return t;
}
