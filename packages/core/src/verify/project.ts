/**
 * Does this project hang together? A check of the files themselves, without installing or running anything, so it works in the browser
 * too. It looks for what makes a generated app fail on its first start: an import of a file, a name or a package that is not there, a
 * broken JSON or script file, a page that loads a script nobody wrote, an element the code looks up but no page has, a link to a page
 * that does not exist, and unfinished stubs. It only reports what it can show: anything that could be generated, aliased or provided by
 * a framework is left alone. Passing says the parts fit together, not that the app is correct.
 */
import { findStub } from "./stub.js";
import { detectLanguage, extractImports, normalizePath, routeFromFile } from "../analyze/source.js";
import { parseProgram } from "../analyze/parse-program.js";

export interface ProjectIssue { path: string; line?: number; severity: "error" | "warning"; kind: "missing-file" | "missing-export" | "missing-package" | "syntax" | "missing-element" | "dead-link" | "stub" | "empty"; message: string }
export interface ProjectCheck { files: number; imports: number; issues: ProjectIssue[]; errors: number; warnings: number }
export interface ProjectCheckOptions {
  /** Report only on these files (the whole project is still read to resolve them). */
  only?: string[];
  /** A real parser for what acorn cannot read (TypeScript, JSX): returns the error, or undefined when the file is fine or was not read. */
  syntax?: (path: string, code: string) => Promise<{ message: string; line?: number } | undefined>;
}

const SKIP = /(?:^|\/)(?:node_modules|dist|build|out|\.next|\.nuxt|\.svelte-kit|\.output|\.git|vendor|coverage|target|__pycache__)\//;
const SCRIPT = /\.(?:[mc]?[jt]sx?|vue|svelte|astro)$/i;
const RESOLVE = ["", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts", ".d.ts", ".vue", ".svelte", ".json", ".css", ".astro", "/index.ts", "/index.tsx", "/index.js", "/index.jsx", "/index.mjs", "/index.vue"];
const NODE = new Set("assert async_hooks buffer child_process cluster console constants crypto dgram diagnostics_channel dns domain events fs http http2 https inspector module net os path perf_hooks process punycode querystring readline repl stream string_decoder sys timers tls trace_events tty url util v8 vm wasi worker_threads zlib".split(" "));
/** Command in a package script → the package that brings it. */
const BINS: Record<string, string> = { vite: "vite", next: "next", tsc: "typescript", vitest: "vitest", jest: "jest", tsx: "tsx", "ts-node": "ts-node", nodemon: "nodemon", astro: "astro", nuxt: "nuxt", webpack: "webpack", parcel: "parcel", electron: "electron", expo: "expo", concurrently: "concurrently", "svelte-kit": "@sveltejs/kit", "react-router": "@react-router/dev", remix: "@remix-run/dev", ng: "@angular/cli", esbuild: "esbuild", rollup: "rollup", mocha: "mocha", playwright: "@playwright/test" };
const TEMPLATED = /\{\{|\{%|<%|<\?php/;

const dirOf = (p: string) => p.split("/").slice(0, -1).join("/");
const at = (code: string, i: number) => code.slice(0, i).split("\n").length;
const lineOf = (code: string, needle: string) => { const i = code.indexOf(needle); return i < 0 ? undefined : at(code, i); };
/** Comments blanked out (same length and lines), so text in them is not taken for code. Strings and template literals are left alone. */
function blank(code: string): string {
  return code.replace(/("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`)|(\/\*[\s\S]*?\*\/|(?<![:\w])\/\/[^\n]*)/g, (_m, str: string | undefined, com: string | undefined) => str ?? com!.replace(/[^\n]/g, " "));
}
/** The same, with text that only looks like code (template literals, strings of several words) blanked too: a program that writes programs is full of it. */
const codeOnly = (code: string) => blank(code).replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g, (m) => (m[0] === "`" || /\s|\\n/.test(m) ? m.replace(/[^\n]/g, " ") : m));
const readJson = (s: string | undefined): any => { if (s === undefined) return undefined; try { return JSON.parse(blank(s).replace(/,(\s*[}\]])/g, "$1")); } catch { return undefined; } };

/** What a script exports; null when it cannot be told from the text (CommonJS, re-exports of packages). */
function exportsOf(path: string, files: Record<string, string>, resolve: (from: string, spec: string) => string | null, depth = 0): Set<string> | null {
  const src = files[path]; if (src === undefined || depth > 6) return null;
  if (!/\.[mc]?[jt]sx?$/i.test(path)) return null;
  const code = blank(src); if (/\bmodule\.exports\b|\bexports\.\w|\bexport\s*=|\bdeclare\s+module\b/.test(code)) return null;
  const out = new Set<string>();
  for (const m of code.matchAll(/\bexport\s+(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\s*\*?|class|const\s+enum|enum|const|let|var|interface|type|namespace)\s+([A-Za-z_$][\w$]*)/g)) out.add(m[1]!);
  for (const m of code.matchAll(/\bexport\s+(?:const|let|var)\s+([^;\n]{1,2000})/g)) { for (const n of m[1]!.split("=")[0]!.matchAll(/([A-Za-z_$][\w$]*)\s*(?:[,}\]]|$)/g)) out.add(n[1]!); for (const n of m[1]!.matchAll(/,\s*([A-Za-z_$][\w$]*)\s*=/g)) out.add(n[1]!); }
  for (const m of code.matchAll(/\bexport\s+(?:type\s+)?\{([^}]*)\}/g)) for (const part of m[1]!.split(",")) { const n = part.trim().replace(/^type\s+/, "").split(/\s+as\s+/).pop()!.trim(); if (n) out.add(n); }
  if (/\bexport\s+default\b/.test(code)) out.add("default");
  for (const m of code.matchAll(/\bexport\s*\*\s*(?:as\s+([\w$]+)\s+)?from\s*["']([^"']+)["']/g)) {
    if (m[1]) { out.add(m[1]); continue; }
    const t = resolve(path, m[2]!); const sub = t ? exportsOf(t, files, resolve, depth + 1) : null; if (!sub) return null;
    for (const n of sub) if (n !== "default") out.add(n);
  }
  return out;
}

export async function checkProject(all: Record<string, string>, o: ProjectCheckOptions = {}): Promise<ProjectCheck> {
  const files: Record<string, string> = Object.fromEntries(Object.entries(all).filter(([p, c]) => typeof c === "string" && !SKIP.test(p)));
  const paths = Object.keys(files); const known = new Set(paths); const lower = new Map(paths.map((p) => [p.toLowerCase(), p]));
  const only = o.only ? new Set(o.only) : undefined; const wanted = (p: string) => !only || only.has(p);
  const issues: ProjectIssue[] = []; const add = (i: ProjectIssue) => { if (wanted(i.path) && !issues.some((x) => x.path === i.path && x.message === i.message)) issues.push(i); };
  let imports = 0;

  /* ---- where the projects are, and their aliases ---- */
  const manifests = new Map<string, any>(); for (const p of paths) if (/(?:^|\/)package\.json$/.test(p)) manifests.set(dirOf(p), readJson(files[p]));
  const roots = [...new Set([...manifests.keys(), ...paths.filter((p) => /(?:^|\/)(?:tsconfig|jsconfig)[\w.]*\.json$/.test(p)).map(dirOf), ""])].sort((a, b) => b.length - a.length);
  const inside = (p: string, root: string) => !root || p.startsWith(`${root}/`);
  const rootsOf = (p: string) => roots.filter((r) => inside(p, r));
  const aliases = new Map<string, { from: string; to: string[]; exact: boolean }[]>(); const bases = new Map<string, string[]>(); // baseUrl folders
  for (const r of roots) {
    const list: { from: string; to: string[]; exact: boolean }[] = [];
    for (const p of paths) {
      if (dirOf(p) !== r) continue;
      if (/^(?:tsconfig|jsconfig)[\w.]*\.json$/.test(p.split("/").pop()!)) { const c = readJson(files[p])?.compilerOptions; if (typeof c?.baseUrl === "string") bases.set(r, [...(bases.get(r) ?? []), normalizePath(`${r}/${c.baseUrl}`)]); for (const [k, v] of Object.entries((c?.paths ?? {}) as Record<string, string[]>)) if (Array.isArray(v)) list.push({ from: k.replace(/\*$/, ""), exact: !k.endsWith("*"), to: v.map((x) => normalizePath(`${r}/${c.baseUrl ?? "."}/${String(x).replace(/\*$/, "")}`)) }); }
      // vite/webpack aliases: '@': …'./src' — the folder is read from the last quoted path of the entry
      if (/^(?:vite|vitest|webpack|astro|nuxt|svelte|electron\.vite)[\w.]*\.config\.[mc]?[jt]s$/.test(p.split("/").pop()!)) { for (const m of files[p]!.matchAll(/["']?([@~#$][\w@~$-]*\/?|\w[\w-]*)["']?\s*:\s*(?:[\w.]+\([^)\n]*?["']([^"'\n]+)["'][^)\n]*\)+|["'](\.{0,2}\/[^"'\n]+)["'])/g)) { const t = (m[2] ?? m[3]!).replace(/^\.?\//, ""); list.push({ from: m[1]!.replace(/\/?$/, "/"), exact: false, to: [normalizePath(`${r}/${t}`)] }, { from: m[1]!.replace(/\/$/, ""), exact: true, to: [normalizePath(`${r}/${t}`)] }); } }
    }
    aliases.set(r, list);
  }
  const probe = (base: string): string | null => {
    for (const e of RESOLVE) if (known.has(base + e)) return base + e;
    for (const [re, to] of [[/\.([mc]?)js$/, ".$1ts"], [/\.js$/, ".tsx"], [/\.jsx$/, ".tsx"]] as const) { const s = base.replace(re, to); if (s !== base && known.has(s)) return s; }
    return null;
  };
  /** The places a specifier may point to; null when it is not a path into this project. */
  const candidates = (from: string, spec: string): string[] | null => {
    const s = spec.replace(/[?#].*$/, ""); if (!s) return null;
    if (/^\.{1,2}(?:\/|$)/.test(s)) return (s.match(/(?:^|\/)\.\.(?=\/|$)/g)?.length ?? 0) > from.split("/").length - 1 ? null : [normalizePath(`${dirOf(from)}/${s}`)]; // above the top folder: not ours to judge
    const own = rootsOf(from);
    const hit = own.flatMap((r) => (aliases.get(r) ?? []).filter((a) => (a.exact ? s === a.from : s.startsWith(a.from) && a.from !== "")).flatMap((a) => a.to.map((t) => normalizePath(a.exact ? t : `${t}/${s.slice(a.from.length)}`))));
    if (hit.length) return hit;
    if (/^(?:@|~|~~)\//.test(s)) { const rest = s.replace(/^[@~]+\//, ""); return own.flatMap((r) => ["src", "", "app"].map((d) => normalizePath(`${r}/${d}/${rest}`))); }
    if (s.startsWith("$lib/") || s === "$lib") return own.map((r) => normalizePath(`${r}/src/lib/${s.slice(5)}`));
    if (s.startsWith("/")) return own.flatMap((r) => [normalizePath(`${r}${s}`), normalizePath(`${r}/public${s}`), normalizePath(`${r}/static${s}`)]);
    const based = own.flatMap((r) => bases.get(r) ?? []).map((d) => normalizePath(`${d}/${s}`)).filter((c) => probe(c)); // “components/Button” under a baseUrl; anything else is a package
    if (based.length) return based;
    return null;
  };
  const resolve = (from: string, spec: string): string | null => { for (const c of candidates(from, spec) ?? []) { const t = probe(c); if (t) return t; } return null; };
  const virtual = (s: string) => /^(?:virtual:|astro:|node:|bun:|jsr:|npm:|https?:|data:|blob:|\$app\/|\$env\/|#|\.\/\$types|cloudflare:)/.test(s) || /(?:^|\/)(?:\$types|\+types\/|\.next|\.react-router|\.astro|\.nuxt|\.svelte-kit|generated|__generated__|routeTree\.gen)/.test(s);
  const missing = (from: string, spec: string): string => {
    for (const c of candidates(from, spec) ?? []) for (const e of RESOLVE) { const real = lower.get((c + e).toLowerCase()); if (real) return `imports “${spec}”, but the file is called ${real} (upper and lower case differ)`; }
    return `imports “${spec}”, but there is no such file`;
  };
  const memo = new Map<string, Set<string> | null>();
  const exported = (t: string) => { let v = memo.get(t); if (v === undefined) memo.set(t, (v = exportsOf(t, files, resolve))); return v; };
  const importMaps = new Set(paths.filter((p) => /\.html?$/i.test(p)).flatMap((p) => [...files[p]!.matchAll(/<script[^>]+type=["']importmap["'][^>]*>([\s\S]*?)<\/script>/gi)].flatMap((m) => Object.keys(readJson(m[1])?.imports ?? {}))));
  const workspaceNames = new Set([...manifests.values()].map((m) => m?.name).filter(Boolean));

  const wants = (p: string, code: string, lang: string) => {
    const clean = codeOnly(code); const own = rootsOf(p).find((r) => manifests.has(r)); const pkg = own === undefined ? undefined : manifests.get(own);
    const deps = pkg ? { ...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies, ...pkg.optionalDependencies } : undefined;
    // a monorepo's shared packages are often listed at its top
    const up = new Set(rootsOf(p).filter((r) => manifests.has(r)).flatMap((r) => { const m = manifests.get(r); return Object.keys({ ...m?.dependencies, ...m?.devDependencies }); }));
    for (const spec of extractImports(lang, clean)) {
      imports++;
      if (virtual(spec) || /[{}$*<>\s]/.test(spec.replace(/^\$lib/, ""))) continue;
      const line = lineOf(code, spec);
      if (/^\.\.\//.test(spec) && !candidates(p, spec)) continue;
      if (candidates(p, spec)) { if (!resolve(p, spec)) { const asset = spec.startsWith("/") || /\.(?:svg|png|jpe?g|gif|webp|avif|ico|woff2?|ttf|mp[34]|webm|glb|gltf|hdr|wasm)(?:\?|$)/i.test(spec); add({ path: p, line, severity: asset ? "warning" : "error", kind: "missing-file", message: missing(p, spec) }); } continue; }
      if (!deps || pkg?.workspaces || known.has(own ? `${own}/pnpm-workspace.yaml` : "pnpm-workspace.yaml")) continue;
      const name = spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0]!;
      if (NODE.has(name) || name in deps || up.has(name) || `@types/${name.replace(/^@/, "").replace("/", "__")}` in deps || workspaceNames.has(name) || [...importMaps].some((k) => spec === k || (k.endsWith("/") && spec.startsWith(k))) || name === pkg?.name || name === "vscode") continue;
      if (!/^(?:@[\w.-]+\/)?[\w.-]+$/.test(name)) continue;
      add({ path: p, line, severity: "error", kind: "missing-package", message: `uses the package “${name}”, which ${own ? `${own}/` : ""}package.json does not list` });
    }
    // names taken from our own files
    for (const m of clean.matchAll(/\bimport\s+(type\s+)?(?:([A-Za-z_$][\w$]*)\s*,?\s*)?(?:\{([^}]*)\})?\s*from\s*["']([^"']+)["']/g)) {
      if (!m[2] && !m[3]) continue; const t = resolve(p, m[4]!); if (!t) continue; const have = exported(t); if (!have) continue;
      if (m[2] && m[2] !== "type" && !have.has("default")) add({ path: p, line: at(clean, m.index), severity: "error", kind: "missing-export", message: `imports a default from ${t}, which has no default export${have.has(m[2]) ? ` (it exports “${m[2]}” by name: use { ${m[2]} })` : ""}` });
      for (const part of (m[3] ?? "").split(",")) { if ((m[1] || /^\s*type\s/.test(part)) && /js$/.test(t)) continue; /* its types are in a .d.ts */ const n = part.trim().replace(/^type\s+/, "").split(/\s+as\s+/)[0]!.trim(); if (n && !have.has(n)) add({ path: p, line: at(clean, m.index), severity: "error", kind: "missing-export", message: `imports “${n}” from ${t}, which does not export it${have.size ? ` (it exports ${[...have].slice(0, 8).join(", ")})` : ""}` }); }
    }
  };
  const readable = (p: string, code: string, type: "module" | "script", offset = 0) => {
    const read = (sourceType: "module" | "script") => { try { parseProgram(code, { sourceType }); return undefined; } catch (e) { return e as Error; } };
    const e = read(type); if (e && read(type === "module" ? "script" : "module")) {
      const m = /^(.*?)(?:\s*\((\d+):\d+\))?$/.exec(e.message.split("\n")[0]!);
      add({ path: p, line: m?.[2] ? Number(m[2]) + offset : undefined, severity: "error", kind: "syntax", message: `cannot be read as JavaScript: ${m?.[1] ?? e.message}` });
    }
  };

  /* ---- file by file ---- */
  const quoted = new Map<string, number>(); // how often each short quoted word appears, to tell whether an id exists anywhere
  for (const p of paths) if (/\.(?:html?|[mc]?[jt]sx?|vue|svelte|astro|php|erb|ejs|hbs|jinja2?)$/i.test(p)) for (const m of files[p]!.replace(/getElementById\(\s*["'`][^"'`]*["'`]\s*\)|querySelector(?:All)?\(\s*["'`][^"'`]*["'`]\s*\)|href=["']#[^"']*["']|\bfor=["'][^"']*["']|aria-\w+=["'][^"']*["']/g, "").matchAll(/["'`]([\w:.-]{1,80})["'`]/g)) quoted.set(m[1]!, (quoted.get(m[1]!) ?? 0) + 1);
  const made = (id: string) => quoted.has(id) || paths.some((p) => /\.html?$/i.test(p) && new RegExp(`\\bid=${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[\\s>]`).test(files[p]!));
  const lookups = (p: string, code: string, offset = 0) => {
    if (!paths.some((x) => /\.html?$/i.test(x))) return;
    for (const m of codeOnly(code).matchAll(/getElementById\(\s*["']([\w:.-]+)["']\s*\)(\s*\?\.|\s*(?:&&|\|\||\?\?))?/g)) if (!m[2] && !made(m[1]!)) add({ path: p, line: at(code, m.index) + offset, severity: "error", kind: "missing-element", message: `looks up the element “${m[1]}”, which no page has` });
  };
  for (const p of paths) {
    const code = files[p]!; if (!wanted(p) || code.length > 400_000 || /\.min\.(?:js|css)$/.test(p)) continue;
    const lang = detectLanguage(p, code);
    if (!code.trim()) { if (SCRIPT.test(p) || /\.(?:html?|css|json)$/i.test(p)) { if (!/(?:^|\/)(?:__init__\.py|\.gitkeep)$/.test(p)) add({ path: p, severity: "warning", kind: "empty", message: "is empty" }); } continue; }
    if (/\.json$/i.test(p) && !/(?:^|\/)(?:tsconfig|jsconfig|\.eslintrc|\.babelrc|devcontainer|settings|launch|tasks|extensions)[\w.]*\.?json$/i.test(p)) { try { JSON.parse(code); } catch (e) { add({ path: p, severity: "error", kind: "syntax", message: `is not valid JSON: ${(e as Error).message.split("\n")[0]!.slice(0, 160)}` }); } }
    const stub = /\.(?:md|txt|json|ya?ml|csv|svg|lock)$/i.test(p) ? undefined : findStub(code);
    if (stub) add({ path: p, line: lineOf(code, stub), severity: "warning", kind: "stub", message: `has unfinished code: “${stub.slice(0, 80)}”` });
    if (SCRIPT.test(p)) {
      wants(p, code, lang); lookups(p, code);
      let read = false;
      if (o.syntax && /\.[mc]?[jt]sx?$/i.test(p) && !/\.d\.ts$/.test(p)) { read = true; const bad = await o.syntax(p, code); if (bad) add({ path: p, line: bad.line, severity: "error", kind: "syntax", message: `cannot be read: ${bad.message.slice(0, 200)}` }); }
      if (!read && /\.[mc]?js$/i.test(p) && !/<\/?[A-Za-z][\w.]*[\s/>]|^\s*\/\/\s*@flow|\bimport\s+type\b/m.test(code)) readable(p, code, "module");
    }
    if (/\.html?$/i.test(p) && !TEMPLATED.test(code)) {
      const plain = code.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, " "));
      for (const m of plain.matchAll(/<(script|link|img|source|video|audio|iframe)\b[^>]*?\b(?:src|href)=["']([^"'#?]+)[^"']*["'][^>]*>/gi)) {
        const spec = m[2]!.trim(); if (/^(?:[a-z][a-z\d+.-]*:|\/\/|\{|%)/i.test(spec) || (m[1]!.toLowerCase() === "link" && !/rel=["']?[^"'>]*(?:stylesheet|icon|manifest|modulepreload)/i.test(m[0]))) continue;
        imports++; const here = spec.startsWith("/") ? spec : `./${spec}`;
        if (!resolve(p, decodeURIComponent(here.replace(/%(?![\da-f]{2})/gi, "%25")))) add({ path: p, line: at(plain, m.index), severity: /script/i.test(m[1]!) || /stylesheet/i.test(m[0]) ? "error" : "warning", kind: "missing-file", message: `loads “${spec}”, but there is no such file` });
      }
      for (const m of plain.matchAll(/<a\b[^>]*?\bhref=["']((?!\/\/|[a-z]+:)[^"'#?]+\.html?)[^"']*["']/gi)) if (!resolve(p, m[1]!.startsWith("/") ? m[1]! : `./${m[1]}`)) add({ path: p, line: at(plain, m.index), severity: "warning", kind: "dead-link", message: `links to ${m[1]}, which does not exist` });
      for (const m of plain.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
        const type = /\btype=["']?([^"'\s>]+)/i.exec(m[1]!)?.[1]?.toLowerCase(); if (/\bsrc=/i.test(m[1]!) || !m[2]!.trim() || (type && type !== "module" && !/javascript/.test(type))) continue;
        const offset = at(plain, m.index + m[0].indexOf(">")) - 1; readable(p, m[2]!, type === "module" ? "module" : "script", offset); lookups(p, m[2]!, offset); if (type === "module") wants(p, m[2]!, "JavaScript");
      }
    }
    if (/\.(?:css|scss|sass|less)$/i.test(p)) for (const m of code.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " ")).matchAll(/@import\s+(?:url\()?["'](\.{1,2}\/[^"']+)["']/g)) { imports++; const t = candidates(p, m[1]!)![0]!; const parts = t.split("/"); const last = parts.pop()!; if (!["", ".css", ".scss", ".sass", ".less"].some((e) => known.has(t + e) || known.has([...parts, `_${last}${e}`].join("/")))) add({ path: p, line: at(code, m.index), severity: "error", kind: "missing-file", message: `imports “${m[1]}”, but there is no such file` }); }
    if (/(?:^|\/)package\.json$/.test(p)) {
      const pkg = manifests.get(dirOf(p)); if (!pkg) continue; const has = new Set(rootsOf(p).filter((r) => manifests.has(r)).flatMap((r) => { const m = manifests.get(r); return Object.keys({ ...m?.dependencies, ...m?.devDependencies }); }));
      for (const [name, cmd] of Object.entries((pkg.scripts ?? {}) as Record<string, unknown>)) for (const part of String(cmd).split(/&&|\|\||;|\|/)) { const bin = part.trim().replace(/^(?:cross-env\s+)?(?:[A-Z_]+=\S+\s+)*/, "").split(/\s+/)[0]!; const need = BINS[bin]; if (need && !has.has(need) && !(bin === "remix" && has.has("@react-router/dev"))) add({ path: p, line: lineOf(files[p]!, `"${name}"`), severity: "error", kind: "missing-package", message: `the script “${name}” runs ${bin}, but the package “${need}” is not listed` }); }
    }
  }

  /* ---- links to pages nobody made ---- */
  for (const root of roots) {
    const mine = paths.filter((p) => rootsOf(p)[0] === root); const pages = mine.map((p) => routeFromFile(root ? p.slice(root.length + 1) : p)).filter((r): r is string => r !== null);
    const declared = mine.filter((p) => /\.[jt]sx?$/.test(p)).flatMap((p) => [...files[p]!.matchAll(/<Route\b[^>]*?\bpath=\{?["'`]([^"'`]+)["'`]|\bpath:\s*["'`]([^"'`]*)["'`]\s*,\s*(?:element|Component|component|lazy|children|loader)/g)].map((m) => m[1] ?? m[2] ?? ""));
    const routes = pages.length ? pages : declared; if (!routes.length || (declared.length && !declared.some((d) => d.startsWith("/")))) continue;
    if (!pages.length && declared.some((d) => !d.startsWith("/") && d !== "*")) continue; // nested relative routes: not worked out here
    const pats = routes.filter((r) => r !== "*").map((r) => new RegExp(`^${r.replace(/\/$/, "").split("/").map((s) => (/^\[\[?\.\.\./.test(s) || s.endsWith("*") ? ".*" : /^(?:\[|:)/.test(s) ? "[^/]+" : s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))).join("/")}/?$`));
    for (const p of mine) if (/\.[jt]sx$/.test(p) && wanted(p)) for (const m of blank(files[p]!).matchAll(/<(?:Link|NavLink|Navigate|A)\b[^>]*?\b(?:to|href)=\{?["'](\/[^"'#?]*)[^"']*["']/g)) {
      const to = m[1]!; if (to.startsWith("/api/") || /\.\w{2,5}$/.test(to) || pats.some((r) => r.test(to === "/" ? "" : to) || r.test(to))) continue;
      add({ path: p, line: at(files[p]!, m.index), severity: "warning", kind: "dead-link", message: `links to ${to}, but there is no page for it` });
    }
  }
  const order = { error: 0, warning: 1 }; issues.sort((a, b) => order[a.severity] - order[b.severity] || a.path.localeCompare(b.path) || (a.line ?? 0) - (b.line ?? 0));
  return { files: paths.filter(wanted).length, imports, issues, errors: issues.filter((i) => i.severity === "error").length, warnings: issues.filter((i) => i.severity === "warning").length };
}

export const issueLine = (i: ProjectIssue) => `${i.path}${i.line ? `:${i.line}` : ""} ${i.message}`;
/** One line for people: what was looked at and what was found. */
export const projectCheckSummary = (c: ProjectCheck) => `${c.files} file${c.files === 1 ? "" : "s"} and ${c.imports} import${c.imports === 1 ? "" : "s"} checked: ${c.errors ? `${c.errors} problem${c.errors === 1 ? "" : "s"}` : "everything fits together"}${c.warnings ? `, ${c.warnings} thing${c.warnings === 1 ? "" : "s"} to look at` : ""}`;
