/**
 * Framework reference packs: a compact, size-capped digest of a GitHub repository (README, docs index, manifest + version,
 * public API surface from type definitions / entry files, a few small examples) that can ground any build. Packs are
 * fetched with the official GitHub REST API (repo, branch, recursive tree) and raw.githubusercontent.com for file bytes,
 * then retrieved per build with the same BM25 index Ask/Chat uses, and cited by file.
 */
import { buildIndex, search, type Chunk } from "../ai/retrieval.js";
import { untrusted } from "../ai/untrusted.js";
import { parseRepoRef } from "../repo/ref.js";

export type PackFileKind = "readme" | "docs" | "manifest" | "types" | "api" | "example";
export interface PackFile { path: string; kind: PackFileKind; text: string; bytes: number; truncated: boolean }
export interface FrameworkPack {
  id: string; // owner/repo
  repo: string;
  ref: string; // branch
  sha?: string; // commit
  version?: string;
  description?: string;
  license?: string;
  fetchedAt: string;
  files: PackFile[];
  /** exported names/signatures (one per line) */
  api: string[];
  bytes: number;
  skipped: { path: string; reason: string }[];
}
export interface TreeEntry { path: string; type: "blob" | "tree" | string; size?: number }
export interface PackLimits { maxBytes: number; maxFileChars: number; maxFiles: number; maxExamples: number; maxDocs: number; maxApiLines: number }
export const PACK_LIMITS: PackLimits = { maxBytes: 120_000, maxFileChars: 16_000, maxFiles: 14, maxExamples: 4, maxDocs: 3, maxApiLines: 220 };

const CODE = /\.(?:[cm]?[jt]sx?|py|rs|go|gd|lua|vue|svelte|rb|java|kt|swift|cs|dart)$/i;
const SKIP_DIR = /(?:^|\/)(?:node_modules|dist|build|out|vendor|\.github|\.git|__tests__|test|tests|spec|fixtures?|benchmarks?|coverage|\.changeset)(?:\/|$)/i;
const depth = (p: string) => p.split("/").length;
const base = (p: string) => p.split("/").pop()!;

/** Which files of a repository go into its pack. Pure and deterministic (tested on a recorded tree). */
export function selectPackPaths(tree: TreeEntry[], o: { manifestTypes?: string[]; entryHints?: string[]; limits?: Partial<PackLimits> } = {}): { path: string; kind: PackFileKind }[] {
  const L = { ...PACK_LIMITS, ...o.limits };
  const blobs = tree.filter((t) => t.type === "blob" && (t.size ?? 0) <= 1_000_000);
  const has = new Set(blobs.map((b) => b.path));
  const out: { path: string; kind: PackFileKind }[] = []; const taken = new Set<string>();
  const add = (path: string | undefined, kind: PackFileKind) => { if (path && has.has(path) && !taken.has(path) && out.length < L.maxFiles) { taken.add(path); out.push({ path, kind }); } };
  // README at the root
  add(blobs.filter((b) => depth(b.path) === 1 && /^readme(?:\.\w+)?$/i.test(b.path)).sort((a, b) => (/\.md$/i.test(a.path) ? 0 : 1) - (/\.md$/i.test(b.path) ? 0 : 1))[0]?.path, "readme");
  // manifests at the root
  for (const m of ["package.json", "Cargo.toml", "pyproject.toml", "go.mod", "deno.json", "jsr.json", "setup.cfg", "pubspec.yaml", "project.godot"]) add(m, "manifest");
  // type definitions named by the manifest, then shallow .d.ts files
  for (const t of o.manifestTypes ?? []) add(t.replace(/^\.\//, ""), "types");
  const dts = blobs.filter((b) => /\.d\.[cm]?ts$/.test(b.path) && !SKIP_DIR.test(b.path) && depth(b.path) <= 3).sort((a, b) => depth(a.path) - depth(b.path) || (/(?:^|\/)(?:index|types|main)\.d\./.test(b.path) ? 1 : 0) - (/(?:^|\/)(?:index|types|main)\.d\./.test(a.path) ? 1 : 0) || a.path.localeCompare(b.path));
  for (const d of dts.slice(0, 2)) add(d.path, "types");
  // public API entry files
  const entries = [...(o.entryHints ?? []), "src/index.ts", "src/index.js", "src/main.ts", "src/lib.rs", "lib/index.js", "lib/index.ts", "index.ts", "index.js", "mod.ts", "src/mod.ts", "src/main.js"];
  for (const e of entries) { if (out.filter((x) => x.kind === "api").length >= 2) break; add(e.replace(/^\.\//, ""), "api"); }
  if (!out.some((x) => x.kind === "api")) add(blobs.find((b) => /(?:^|\/)__init__\.py$/.test(b.path) && depth(b.path) <= 3 && !SKIP_DIR.test(b.path))?.path, "api");
  // docs: an index first, then getting-started/guide/api pages
  const docs = blobs.filter((b) => /^(?:docs?|documentation|guide)\//i.test(b.path) && /\.mdx?$/i.test(b.path)).sort((a, b) => {
    const r = (p: string) => (/(?:^|\/)(?:readme|index)\.mdx?$/i.test(p) ? 0 : /intro|getting|start|install|quick|guide|usage|api|tutorial|overview/i.test(base(p)) ? 1 : 2);
    return r(a.path) - r(b.path) || depth(a.path) - depth(b.path) || a.path.localeCompare(b.path);
  });
  for (const d of docs.slice(0, L.maxDocs)) add(d.path, "docs");
  // examples: small code files, one per example folder, most top-level first
  const ex = blobs.filter((b) => /^(?:examples?|demos?|samples?|starter)\//i.test(b.path) && CODE.test(b.path) && !/\.d\.ts$|config\.|eslint|vite-env/.test(b.path) && (b.size ?? 0) > 200 && (b.size ?? 0) <= 12_000)
    .sort((a, b) => (/(?:main|index|app|game|scene)\.\w+$/i.test(base(b.path)) ? 1 : 0) - (/(?:main|index|app|game|scene)\.\w+$/i.test(base(a.path)) ? 1 : 0) || depth(a.path) - depth(b.path) || a.path.localeCompare(b.path));
  const folders = new Set<string>(); let n = 0;
  for (const e of ex) { const f = e.path.split("/").slice(0, 2).join("/"); if (folders.has(f) || n >= L.maxExamples) continue; folders.add(f); const before = out.length; add(e.path, "example"); if (out.length > before) n++; }
  return out;
}

/** Exported names and signatures from a type-definition / entry file (TS/JS, Rust, Python, GDScript). */
export function extractApi(path: string, text: string, max = 120): string[] {
  const out: string[] = [];
  const push = (l: string) => { const t = l.trim().replace(/\s*\{\s*$/, "").replace(/\s+/g, " ").slice(0, 200); if (t && !out.includes(t)) out.push(t); };
  const lines = text.split("\n");
  if (/\.(?:[cm]?[jt]sx?|d\.ts)$/.test(path)) {
    for (const l of lines) if (/^\s*export\s+(?:declare\s+)?(?:default\s+)?(?:async\s+)?(?:function\*?|class|const|let|var|interface|type|enum|namespace|abstract\s+class)\s+[\w$]+/.test(l) || /^\s*export\s+(?:\*|\{[^}]*\})\s+from\s+/.test(l) || /^\s*declare\s+(?:function|class|namespace|module|const)\s/.test(l)) push(l);
  } else if (/\.rs$/.test(path)) { for (const l of lines) if (/^\s*pub\s+(?:fn|struct|enum|trait|mod|use|type|const)\s/.test(l)) push(l); }
  else if (/\.py$/.test(path)) { for (const l of lines) if (/^(?:def|class|async def)\s+[A-Za-z]\w*/.test(l) || /^from\s+\.\S*\s+import\s/.test(l)) push(l); }
  else if (/\.gd$/.test(path)) { for (const l of lines) if (/^(?:func|class_name|signal|@export)\s/.test(l)) push(l); }
  return out.slice(0, max);
}

/** `export * from './x'` / `export { a } from "./x"` relative targets in an entry file, resolved against the tree. */
export function reexportTargets(path: string, text: string, has: (p: string) => boolean): string[] {
  const dir = path.split("/").slice(0, -1);
  const out: string[] = [];
  for (const m of text.matchAll(/export\s+(?:\*|\{[^}]*\})\s+from\s+["'](\.{1,2}\/[^"']+)["']/g)) {
    const parts = [...dir]; for (const seg of m[1]!.split("/")) { if (seg === "..") parts.pop(); else if (seg !== ".") parts.push(seg); }
    const p = parts.join("/"); const c = [p, `${p}.ts`, `${p}.js`, `${p}.tsx`, `${p}/index.ts`, `${p}/index.js`, p.replace(/\.js$/, ".ts")].find(has);
    if (c && !out.includes(c)) out.push(c);
  }
  return out;
}

function manifestInfo(path: string, text: string): { version?: string; types: string[]; entries: string[]; description?: string; license?: string } {
  if (path === "package.json") {
    try {
      const j = JSON.parse(text) as Record<string, any>;
      const types = new Set<string>(); const entries = new Set<string>();
      for (const k of ["types", "typings"]) if (typeof j[k] === "string") types.add(j[k]);
      const walk = (v: unknown) => { if (typeof v === "string") { if (/\.d\.[cm]?ts$/.test(v)) types.add(v); } else if (v && typeof v === "object") for (const x of Object.values(v)) walk(x); };
      walk(j.exports);
      for (const k of ["module", "main", "source"]) if (typeof j[k] === "string") entries.add(j[k]);
      return { version: typeof j.version === "string" ? j.version : undefined, types: [...types].filter((t) => !t.includes("*")), entries: [...entries], description: j.description, license: typeof j.license === "string" ? j.license : undefined };
    } catch { return { types: [], entries: [] }; }
  }
  const v = /^\s*version\s*=\s*["']([^"']+)["']/m.exec(text)?.[1];
  const lic = /^\s*license\s*=\s*["']([^"']+)["']/m.exec(text)?.[1];
  const desc = /^\s*description\s*=\s*["']([^"']+)["']/m.exec(text)?.[1];
  return { version: v, types: [], entries: [], description: desc, license: lic };
}

/** Keep the parts of a file that teach the API: signature lines for type definitions, a head excerpt otherwise. */
function digest(kind: PackFileKind, path: string, text: string, maxChars: number): { text: string; truncated: boolean } {
  if (kind === "types" && text.length > maxChars) {
    const keep = text.split("\n").filter((l) => /^\s*(?:export|declare|interface|type|class|function|namespace|\/\*\*|\*|[\w$]+\??\s*[(:<])/.test(l)).join("\n");
    return { text: keep.slice(0, maxChars), truncated: true };
  }
  if (kind === "manifest" && path === "package.json") {
    try { const j = JSON.parse(text); const pick = Object.fromEntries(["name", "version", "description", "license", "type", "main", "module", "types", "exports", "peerDependencies", "dependencies"].filter((k) => j[k] !== undefined).map((k) => [k, j[k]])); const s = JSON.stringify(pick, null, 1); return { text: s.slice(0, maxChars), truncated: s.length > maxChars || s.length < text.length }; } catch { /* raw */ }
  }
  return { text: text.slice(0, maxChars), truncated: text.length > maxChars };
}

export interface FetchPackOptions { fetch?: typeof fetch; token?: string; api?: string; raw?: string; limits?: Partial<PackLimits>; signal?: AbortSignal; now?: () => string; onProgress?: (msg: string) => void }

/** Build a reference pack from any GitHub repository (owner/repo or URL, optionally /tree/<ref>). */
export async function fetchFrameworkPack(input: string, o: FetchPackOptions = {}): Promise<FrameworkPack> {
  const ref = parseRepoRef(input);
  if (ref.host !== "github") throw new Error("Framework packs are built from GitHub repositories (owner/repo).");
  const L = { ...PACK_LIMITS, ...o.limits };
  const f = o.fetch ?? fetch; const apiBase = o.api ?? "https://api.github.com"; const raw = o.raw ?? "https://raw.githubusercontent.com";
  const headers: Record<string, string> = { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" };
  if (o.token) headers.authorization = `Bearer ${o.token}`;
  const getJson = async <T>(path: string): Promise<T> => {
    const r = await f(`${apiBase}${path}`, { headers, signal: o.signal });
    if (r.status === 404) throw new Error(o.token ? `GitHub: ${ref.owner}/${ref.repo} not found (or your token cannot read it).` : `GitHub: ${ref.owner}/${ref.repo} not found. If it is private, connect GitHub in Integrations.`);
    if (r.status === 403 || r.status === 429) { const t = await r.text(); throw new Error(/rate limit/i.test(t) ? "GitHub API rate limit reached — connect a GitHub token in Integrations, or try again later." : `GitHub refused the request (HTTP ${r.status}).`); }
    if (!r.ok) throw new Error(`GitHub ${path.split("?")[0]} → HTTP ${r.status}`);
    return r.json() as Promise<T>;
  };
  const full = `${ref.owner}/${ref.repo}`;
  o.onProgress?.(`Reading ${full}…`);
  const meta = await getJson<{ default_branch?: string; description?: string | null; license?: { spdx_id?: string } | null }>(`/repos/${full}`);
  const branch = ref.ref ?? meta.default_branch ?? "main";
  const br = await getJson<{ commit?: { sha?: string } }>(`/repos/${full}/branches/${encodeURIComponent(branch)}`).catch(() => ({ commit: undefined }));
  const sha = br.commit?.sha;
  const treeRes = await getJson<{ tree: TreeEntry[]; truncated?: boolean }>(`/repos/${full}/git/trees/${encodeURIComponent(sha ?? branch)}?recursive=1`);
  const tree = (treeRes.tree ?? []).filter((t) => !ref.subdir || t.path.startsWith(`${ref.subdir}/`)).map((t) => (ref.subdir ? { ...t, path: t.path.slice(ref.subdir.length + 1) } : t));
  const has = (p: string) => tree.some((t) => t.type === "blob" && t.path === p);
  const skipped: { path: string; reason: string }[] = [];
  if (treeRes.truncated) skipped.push({ path: "(tree)", reason: "GitHub truncated the file list for this very large repository; selection used the part it returned" });
  for (const t of tree) if (t.type === "blob" && (t.size ?? 0) > 1_000_000 && (/\.d\.ts$/.test(t.path) || /^readme/i.test(t.path))) skipped.push({ path: t.path, reason: "larger than 1 MB" });

  const getRaw = async (p: string): Promise<string | null> => {
    const r = await f(`${raw}/${full}/${sha ?? encodeURIComponent(branch)}/${(ref.subdir ? `${ref.subdir}/` : "") + p.split("/").map(encodeURIComponent).join("/")}`, { headers: o.token ? { authorization: `Bearer ${o.token}` } : {}, signal: o.signal });
    if (!r.ok) { skipped.push({ path: p, reason: `HTTP ${r.status}` }); return null; }
    return r.text();
  };
  // manifest first: it names the type definitions and entry points
  let info: ReturnType<typeof manifestInfo> = { types: [], entries: [] };
  const manifestPath = ["package.json", "Cargo.toml", "pyproject.toml", "deno.json", "jsr.json"].find(has);
  const texts = new Map<string, string>();
  if (manifestPath) { const t = await getRaw(manifestPath); if (t !== null) { texts.set(manifestPath, t); info = manifestInfo(manifestPath, t); } }
  const entryHints = info.entries.map((e) => e.replace(/^\.\//, "")).filter((e) => !/^(?:dist|build|lib\/cjs)\//.test(e));
  const picked = selectPackPaths(tree, { manifestTypes: info.types.map((t) => t.replace(/^\.\//, "")), entryHints, limits: L });
  const files: PackFile[] = []; const api: string[] = []; let bytes = 0;
  const addFile = (path: string, kind: PackFileKind, text: string) => {
    const d = digest(kind, path, text, L.maxFileChars);
    if (bytes + d.text.length > L.maxBytes) { const room = L.maxBytes - bytes; if (room < 600) { skipped.push({ path, reason: "pack size cap reached" }); return; } d.text = d.text.slice(0, room); d.truncated = true; }
    files.push({ path, kind, text: d.text, bytes: text.length, truncated: d.truncated }); bytes += d.text.length;
    if (kind === "types" || kind === "api") for (const a of extractApi(path, text)) if (api.length < L.maxApiLines && !api.includes(a)) api.push(a);
  };
  const queue = [...picked];
  for (let i = 0; i < queue.length; i++) {
    const { path, kind } = queue[i]!;
    o.onProgress?.(`Fetching ${path}…`);
    const text = texts.get(path) ?? (await getRaw(path));
    if (text === null) continue;
    addFile(path, kind, text);
    // follow one level of re-exports from an entry file (e.g. src/index.ts → ./vanilla.ts, ./react.ts)
    if (kind === "api" && depth(path) <= 2) for (const t of reexportTargets(path, text, has).slice(0, 4)) if (!queue.some((q) => q.path === t) && queue.length < L.maxFiles + 4) queue.push({ path: t, kind: "api" });
  }
  let version = info.version;
  if (!version) {
    try { const tags = await getJson<{ name: string }[]>(`/repos/${full}/tags?per_page=1`); version = tags[0]?.name; } catch { /* optional */ }
  }
  return { id: full.toLowerCase(), repo: full, ref: branch, sha, version, description: meta.description ?? info.description, license: meta.license?.spdx_id && meta.license.spdx_id !== "NOASSERTION" ? meta.license.spdx_id : info.license, fetchedAt: (o.now ?? (() => new Date().toISOString()))(), files, api, bytes, skipped };
}

/* ---------------- grounding: retrieve the relevant passages for a build ---------------- */

export interface PackCite { pack: string; path: string; kind: PackFileKind; label: string }

const windows = (text: string, size: number, overlap: number) => { const out: { at: number; text: string }[] = []; if (text.length <= size) return [{ at: 0, text }]; for (let i = 0; i < text.length; i += size - overlap) { out.push({ at: i, text: text.slice(i, i + size) }); if (i + size >= text.length) break; } return out; };
const tag = (p: FrameworkPack) => `${p.repo}${p.version ? `@${p.version}` : ""}`;

export function packChunks(p: FrameworkPack): (Chunk & { pack: string; path: string; packKind: PackFileKind })[] {
  const out: (Chunk & { pack: string; path: string; packKind: PackFileKind })[] = [];
  for (const f of p.files) for (const [i, w] of windows(f.text, 1_400, 200).entries()) out.push({ id: `${p.id}:${f.path}#${i}`, kind: "file", label: `${tag(p)} ${f.path}${i ? ` (part ${i + 1})` : ""}`, text: `${f.kind} ${f.path}\n${w.text}`, pack: p.id, path: f.path, packKind: f.kind });
  return out;
}

/**
 * The passages of the attached packs most relevant to `query`, within `budget` characters (fenced as untrusted data),
 * plus each pack's header (version, licence, API surface) and the list of files cited.
 */
export function packContext(packs: FrameworkPack[], query: string, o: { budget?: number; k?: number } = {}): { text: string; cites: PackCite[] } {
  if (!packs.length) return { text: "", cites: [] };
  const budget = o.budget ?? 12_000;
  const headerBudget = Math.floor(budget * 0.3 / packs.length);
  const parts: string[] = []; let used = 0;
  for (const p of packs) {
    const h = `### ${tag(p)}${p.license ? ` (${p.license})` : ""}${p.description ? ` — ${p.description}` : ""}\nAPI surface:\n${p.api.join("\n")}`.slice(0, headerBudget);
    parts.push(h); used += h.length;
  }
  const chunks = packs.flatMap(packChunks);
  const ix = buildIndex(chunks);
  const hits = search(ix, query, o.k ?? 24);
  // a pack the query never mentions still contributes its README/manifest so the model sees how it is used
  for (const p of packs) if (!hits.some((h) => (h.chunk as ReturnType<typeof packChunks>[number]).pack === p.id)) { const c = chunks.find((x) => x.pack === p.id && (x.packKind === "readme" || x.packKind === "manifest")); if (c) hits.push({ chunk: c, score: 0 }); }
  const cites: PackCite[] = [];
  for (const { chunk } of hits) {
    const c = chunk as ReturnType<typeof packChunks>[number];
    const block = `--- [pack:${c.pack}/${c.path}] ${c.label}\n${c.text.trim()}`;
    if (used + block.length > budget) { if (used > budget * 0.7) break; continue; }
    parts.push(block); used += block.length;
    if (!cites.some((x) => x.pack === c.pack && x.path === c.path)) cites.push({ pack: c.pack, path: c.path, kind: c.packKind, label: `${tag(packs.find((p) => p.id === c.pack)!)} ${c.path}` });
  }
  const text = `FRAMEWORK REFERENCE PACKS (real files from the framework repositories; use these APIs and versions instead of guessing; when a passage informs your code, mention its [pack:…] tag in SPEC.md under "References")\n${untrusted("framework-packs", parts.join("\n\n"), budget + 200)}`;
  return { text, cites };
}
