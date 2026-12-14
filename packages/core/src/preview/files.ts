/**
 * Turn an AI answer (Markdown with fenced code blocks) into real files, decide how to preview them, and build one
 * self-contained HTML document a sandboxed frame can run.
 */

export interface GeneratedFile { path: string; lang: string; content: string; /** true for the still-open last block while streaming */ partial?: boolean }
export type PreviewKind = "html" | "react" | "vue" | "svelte" | "markdown" | "svg" | "image" | "json" | "csv" | "mermaid" | "code-only" | "python" | "node" | "other-runtime";

const LANG_ALIAS: Record<string, string> = { htm: "html", xhtml: "html", javascript: "js", mjs: "js", cjs: "js", node: "js", typescript: "ts", "javascript react": "jsx", "typescript react": "tsx", python: "py", python3: "py", py3: "py", markdown: "md", yml: "yaml", shell: "sh", bash: "sh", zsh: "sh", console: "sh", golang: "go", rust: "rs", ruby: "rb", "c++": "cpp", csharp: "cs", kotlin: "kt", scss: "scss", sass: "scss", jsonc: "json", json5: "json", vue: "vue", svelte: "svelte", svg: "svg", xml: "xml", csv: "csv", mermaid: "mermaid", mmd: "mermaid", text: "txt", plaintext: "txt", plain: "txt", sql: "sql", dockerfile: "dockerfile", toml: "toml", java: "java", swift: "swift", php: "php" };
const DEFAULT_NAME: Record<string, string> = { html: "index.html", css: "style.css", scss: "style.scss", js: "script.js", ts: "main.ts", jsx: "App.jsx", tsx: "App.tsx", py: "main.py", md: "README.md", json: "data.json", yaml: "config.yaml", sh: "run.sh", go: "main.go", rs: "main.rs", rb: "main.rb", java: "Main.java", kt: "Main.kt", swift: "main.swift", php: "index.php", cs: "Program.cs", c: "main.c", cpp: "main.cpp", vue: "App.vue", svelte: "App.svelte", svg: "image.svg", xml: "data.xml", csv: "data.csv", mermaid: "diagram.mmd", sql: "schema.sql", toml: "config.toml", dockerfile: "Dockerfile", txt: "notes.txt" };
const EXT_LANG: Record<string, string> = { htm: "html", html: "html", css: "css", scss: "scss", js: "js", mjs: "js", cjs: "js", ts: "ts", jsx: "jsx", tsx: "tsx", py: "py", md: "md", json: "json", yaml: "yaml", yml: "yaml", sh: "sh", go: "go", rs: "rs", rb: "rb", java: "java", kt: "kt", swift: "swift", php: "php", cs: "cs", c: "c", cpp: "cpp", vue: "vue", svelte: "svelte", svg: "svg", xml: "xml", csv: "csv", mmd: "mermaid", sql: "sql", toml: "toml", txt: "txt" };

const FILE_RE = /^[\w@.\-/ ]*?[\w@\-]+\.[A-Za-z0-9]{1,10}$|^(?:Dockerfile|Makefile)$/;
const clean = (s: string) => s.trim().replace(/^[`*_"'[(]+|[`*_"'\]):]+$/g, "").trim();
const looksLikePath = (s: string) => { const c = clean(s); return c.length > 0 && c.length < 160 && !/\s{2}|^https?:/.test(c) && !/\s/.test(c) && FILE_RE.test(c) ? c.replace(/^\.\//, "") : null; };
const langOf = (raw: string) => { const l = raw.toLowerCase(); return LANG_ALIAS[l] ?? l; };
export const langFromPath = (path: string) => EXT_LANG[path.split(".").pop()!.toLowerCase()] ?? (/dockerfile$/i.test(path) ? "dockerfile" : "txt");

/** The filename in a fence info string: ```html index.html, ```tsx title="src/App.tsx", ```js file=game.js, ```src/x.ts */
function nameFromInfo(info: string): { lang: string; name: string | null } {
  const attr = /(?:title|file|filename|name|path)\s*=\s*["']?([^"'\s]+)["']?/i.exec(info);
  const words = info.replace(/(?:title|file|filename|name|path)\s*=\s*["']?[^"'\s]+["']?/gi, " ").trim().split(/\s+/).filter(Boolean);
  let lang = words[0] ?? ""; let name = attr ? looksLikePath(attr[1]!) : null;
  // ```lang:path or ```path alone
  if (/^[\w+#-]+:[\w./@-]+\.\w+$/.test(lang)) { const [l, p] = lang.split(":"); lang = l!; name ??= looksLikePath(p!); }
  if (!name) for (const w of words.slice(1)) { const p = looksLikePath(w); if (p) { name = p; break; } }
  if (!name && lang && looksLikePath(lang) && /[./]/.test(lang)) { name = looksLikePath(lang); lang = langFromPath(name!); }
  return { lang: langOf(lang), name };
}

/** A filename on the line just before the fence: **index.html**, ### src/app.js, File: x, `x`:, 1. `x` */
function nameFromLine(line: string): string | null {
  const t = line.trim(); if (!t || t.length > 200) return null;
  const m = /^(?:#{1,6}\s*|[-*+]\s+|\d+[.)]\s+)?(?:\*\*|__)?(?:(?:file(?:name)?|path|create|save (?:as|to)|in)\s*:?\s*)?(?:\*\*|__)?[`"']?([\w@.\-/]+\.[A-Za-z0-9]{1,10}|Dockerfile|Makefile)[`"']?(?:\*\*|__)?\s*(?:\([^)]*\))?\s*:?\s*(?:\*\*|__)?$/i.exec(t);
  return m ? looksLikePath(m[1]!) : null;
}

/** A filename in the block's first line: // file: x, # x.py, <!-- index.html -->, /* style.css *\/ */
function nameFromFirstLine(line: string): string | null {
  const m = /^\s*(?:\/\/|#|--|;|<!--|\/\*)\s*(?:file(?:name)?\s*:\s*|path\s*:\s*)?([\w@.\-/]+\.[A-Za-z0-9]{1,10})\s*(?:-->|\*\/)?\s*$/i.exec(line);
  return m ? looksLikePath(m[1]!) : null;
}

/** Fenced code blocks → files. With `partial`, an unclosed final block is returned too (flagged `partial`). */
export function extractFiles(markdown: string, opts: { partial?: boolean } = {}): GeneratedFile[] {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const out: GeneratedFile[] = []; const used = new Map<string, number>();
  let i = 0;
  while (i < lines.length) {
    const open = /^(\s{0,3})(`{3,}|~{3,})\s*(.*)$/.exec(lines[i]!);
    if (!open) { i++; continue; }
    const fence = open[2]!; const info = open[3]!.trim();
    let j = i + 1; const body: string[] = []; let closed = false;
    for (; j < lines.length; j++) {
      const c = new RegExp(`^\\s{0,3}${fence[0] === "`" ? "`" : "~"}{${fence.length},}\\s*$`).exec(lines[j]!);
      if (c) { closed = true; break; }
      body.push(lines[j]!);
    }
    if (!closed && !opts.partial) break;
    let { lang, name } = nameFromInfo(info);
    if (!name) { for (let k = i - 1; k >= Math.max(0, i - 2); k--) { if (!lines[k]!.trim()) continue; name = nameFromLine(lines[k]!); break; } }
    if (!name && body.length) { const n = nameFromFirstLine(body[0]!); if (n) { name = n; body.shift(); } }
    else if (name && body.length && nameFromFirstLine(body[0]!) === name) body.shift();
    if (!lang && name) lang = langFromPath(name);
    if (!lang) lang = sniffLang(body.join("\n"));
    const skip = !name && /^(?:sh|console|txt|diff|patch|output|log)$/.test(lang) && lang !== "txt" ? true : false;
    if (!skip && (body.length || !closed)) {
      let path = name ?? DEFAULT_NAME[lang] ?? `file.${lang.replace(/[^a-z0-9]/gi, "") || "txt"}`;
      if (!name && lang === "jsx" && /\bReactDOM|createRoot\b/.test(body.join("\n"))) path = "index.jsx";
      const n = used.get(path) ?? 0;
      if (n && name) { const k = out.findIndex((f) => f.path === path); if (k >= 0) out.splice(k, 1); } // the same file repeated: the later version wins
      else if (n) path = path.replace(/(\.[^.]+)?$/, `-${n + 1}$1`);
      used.set(name ?? path, n + 1);
      out.push({ path, lang, content: body.join("\n") + (closed && body.length ? "\n" : ""), ...(closed ? {} : { partial: true }) });
    }
    i = closed ? j + 1 : lines.length;
  }
  return out;
}

function sniffLang(s: string): string {
  const t = s.trimStart();
  if (/^<!doctype html|^<html[\s>]/i.test(t)) return "html";
  if (/^<svg[\s>]/i.test(t)) return "svg";
  if (/^\s*[{[]/.test(t)) { try { JSON.parse(t); return "json"; } catch { /* not JSON */ } }
  if (/^(?:graph|flowchart|sequenceDiagram|classDiagram|erDiagram|gantt|pie|stateDiagram)\b/.test(t)) return "mermaid";
  return "";
}

const has = (files: GeneratedFile[], re: RegExp) => files.some((f) => re.test(f.path));
/** Which renderer fits a set of generated files. */
export function detectPreview(files: GeneratedFile[]): PreviewKind {
  if (!files.length) return "code-only";
  const all = files.map((f) => f.content).join("\n");
  const pkg = files.find((f) => /(?:^|\/)package\.json$/.test(f.path))?.content ?? "";
  if (has(files, /\.vue$/) || /"vue"\s*:/.test(pkg)) return "vue";
  if (has(files, /\.svelte$/) || /"svelte"\s*:/.test(pkg)) return "svelte";
  // JSX frameworks the React previewer cannot run (Solid, Qwik, Preact, Lit): show the code rather than a broken React preview
  if (/"(?:solid-js|@builder\.io\/qwik|preact|lit)"\s*:/.test(pkg) && !/"react"\s*:/.test(pkg)) return "code-only";
  if (has(files, /\.[jt]sx$/) || /"react"\s*:/.test(pkg)) { if (!has(files, /\.html?$/) || !/<script[^>]*src=["'][^"']*\.[jt]sx["']/.test(all) || /"react"\s*:/.test(pkg)) return "react"; }
  if (has(files, /\.html?$/)) return "html";
  if (/"(?:express|fastify|koa|hono|next)"\s*:/.test(pkg) || (has(files, /\.[cm]?[jt]s$/) && /\brequire\(["'](?:node:)?(?:fs|http|path|child_process)["']\)|from ["']node:/.test(all))) return "node";
  if (has(files, /\.py$/)) return "python";
  if (has(files, /\.(?:go|rs|rb|java|kt|swift|php|cs|c|cpp)$/)) return "other-runtime";
  if (has(files, /\.svg$/)) return "svg";
  if (has(files, /\.(?:png|jpe?g|gif|webp)$/)) return "image";
  if (has(files, /\.mmd$/) || files.some((f) => f.lang === "mermaid")) return "mermaid";
  if (has(files, /\.md$/)) return "markdown";
  if (has(files, /\.json$/)) return "json";
  if (has(files, /\.csv$/)) return "csv";
  if (has(files, /\.(?:css|[cm]?[jt]s)$/) && !has(files, /\.py$/)) return "html"; // bare CSS/JS: wrapped into a page
  return "code-only";
}

/** Posts console calls and errors to the parent frame as `{ source: "omniforge-preview", type: "console" | "error", level, args }`. */
export const CONSOLE_BRIDGE = `<script>(function(){var P=window.parent;if(!P||P===window)return;function s(v){try{if(v instanceof Error)return v.stack||String(v);if(typeof v==="object")return JSON.stringify(v,null,0).slice(0,2000);return String(v)}catch(e){return String(v)}}function post(m){try{m.source="omniforge-preview";P.postMessage(m,"*")}catch(e){}}["log","info","warn","error","debug"].forEach(function(l){var o=console[l];console[l]=function(){var a=[].slice.call(arguments);post({type:"console",level:l,args:a.map(s)});return o&&o.apply(console,a)}});window.addEventListener("error",function(e){post({type:"error",level:"error",args:[String(e.message||"Error")+(e.lineno?" (line "+e.lineno+")":"")]})});window.addEventListener("unhandledrejection",function(e){post({type:"error",level:"error",args:["Unhandled rejection: "+s(e.reason)]})});})();</script>`;

const normPath = (base: string, rel: string) => {
  const parts = (rel.startsWith("/") ? [] : base.split("/").slice(0, -1));
  for (const seg of rel.replace(/^\//, "").split(/[?#]/)[0]!.split("/")) { if (seg === "..") parts.pop(); else if (seg && seg !== ".") parts.push(seg); }
  return parts.join("/");
};
const isLocal = (u: string) => !/^(?:[a-z][\w+.-]*:|\/\/|#)/i.test(u);
const b64 = (s: string) => {
  const g = globalThis as unknown as { btoa?: (s: string) => string; Buffer?: { from(s: string, e: string): { toString(e: string): string } } };
  if (g.Buffer) return g.Buffer.from(s, "utf8").toString("base64");
  const bytes = new TextEncoder().encode(s); let bin = ""; for (let k = 0; k < bytes.length; k += 0x8000) bin += String.fromCharCode(...bytes.subarray(k, k + 0x8000));
  return g.btoa!(bin);
};
const IMPORT_RE = /(\bimport\s*(?:[\w*{}\s,$]+\s*from\s*)?|\bexport\s*(?:\*|\{[^}]*\})\s*from\s*|\bimport\s*\(\s*)(["'])([^"'\n]+)\2/g;
const MODULE_PREFIX = "@omniforge-preview/";

/**
 * One self-contained HTML document from the generated files: local stylesheets and scripts are inlined, ES modules that
 * import each other go through an import map of data: URLs, and a console/error bridge is injected first.
 */
/**
 * consoleBridge (default true): inject the console/error bridge the Live Preview listens to; false for a page to download and
 * open on its own.
 */
export function buildHtmlDocument(files: GeneratedFile[] | Record<string, string>, entry?: string, opts: { consoleBridge?: boolean } = {}): string {
  const list: GeneratedFile[] = Array.isArray(files) ? files : Object.entries(files).map(([path, content]) => ({ path, content, lang: langFromPath(path) }));
  const map = new Map(list.map((f) => [f.path.replace(/^\.?\//, ""), f.content]));
  const get = (p: string) => map.get(p) ?? map.get(decodeURIComponent(p));
  const htmlPath = entry && map.has(entry) ? entry : list.find((f) => /(?:^|\/)index\.html?$/i.test(f.path))?.path ?? list.find((f) => /\.html?$/i.test(f.path))?.path;
  let html: string; let base = "";
  if (htmlPath) { html = get(htmlPath) ?? ""; base = htmlPath; }
  else {
    // CSS/JS without a page: wrap them
    const css = list.filter((f) => /\.s?css$/.test(f.path)).map((f) => `<link rel="stylesheet" href="${f.path}">`).join("\n");
    const js = list.filter((f) => /\.[cm]?js$/.test(f.path)).map((f) => `<script${/^\s*(?:import|export)\s/m.test(f.content) ? ' type="module"' : ""} src="${f.path}"></script>`).join("\n");
    const svg = list.find((f) => /\.svg$/.test(f.path))?.content ?? "";
    html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${css}</head><body>${svg}${js}</body></html>`;
  }
  // modules: every local JS file imported by a module gets a data: URL under a bare specifier
  const modules = new Map<string, string>(); const visiting = new Set<string>();
  const rewrite = (src: string, from: string): string => src.replace(IMPORT_RE, (m, pre: string, q: string, spec: string) => {
    if (!/^\.{0,2}\//.test(spec)) return m;
    // "./util", "./util.js", or a TypeScript module the single-file finalizer transpiled in place ("./util.ts", NodeNext "./util.js")
    const p = normPath(from, spec); const key = [p, `${p}.js`, `${p}.mjs`, `${p}.ts`, p.replace(/\.m?js$/, ".ts")].find((k) => get(k) !== undefined);
    const target = key === undefined ? undefined : get(key);
    if (key === undefined || target === undefined) return m;
    addModule(key, target);
    return `${pre}${q}${MODULE_PREFIX}${key}${q}`;
  });
  const addModule = (path: string, src: string) => {
    if (modules.has(path) || visiting.has(path)) return; visiting.add(path);
    const code = rewrite(src, path); modules.set(path, `data:text/javascript;base64,${b64(code)}`);
  };
  // a local file that isn't generated (yet: it may still be streaming) must not become a request to whatever origin runs the preview
  const missing = (ref: string) => `<!-- omniforge preview: ${ref.replace(/--/g, "")} is not generated yet -->`;
  const esc = (s: string, tag: string) => s.replace(new RegExp(`</${tag}`, "gi"), `<\\/${tag}`);
  html = html
    .replace(/<link\b[^>]*>/gi, (m) => {
      if (!/rel\s*=\s*["']?stylesheet/i.test(m)) return m;
      const h = /href\s*=\s*["']([^"']+)["']/i.exec(m)?.[1]; if (!h || !isLocal(h)) return m;
      const css = get(normPath(base, h)); return css !== undefined ? `<style>${esc(css, "style")}</style>` : missing(h);
    })
    .replace(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi, (m, attrs: string, inner: string) => {
      const src = /\ssrc\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1]; const isModule = /type\s*=\s*["']?module/i.test(attrs);
      if (src) {
        if (!isLocal(src)) return m;
        const p = normPath(base, src); const js = get(p); if (js === undefined) return missing(src);
        const a = attrs.replace(/\ssrc\s*=\s*["'][^"']*["']/i, "");
        return `<script${a}>${esc(isModule ? rewrite(js, p) : js, "script")}</script>`;
      }
      return isModule ? `<script${attrs}>${esc(rewrite(inner, base), "script")}</script>` : m;
    });
  let head = opts.consoleBridge === false ? "" : CONSOLE_BRIDGE;
  if (modules.size) head = `<script type="importmap">${JSON.stringify({ imports: Object.fromEntries([...modules].map(([k, v]) => [MODULE_PREFIX + k, v])) })}</script>` + head;
  if (/<head[^>]*>/i.test(html)) html = html.replace(/<head[^>]*>/i, (h) => h + head);
  else if (/<html[^>]*>/i.test(html)) html = html.replace(/<html[^>]*>/i, (h) => `${h}<head>${head}</head>`);
  else html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${head}</head><body>${html}</body></html>`;
  return html;
}

/** A short, filesystem-safe folder name. */
export const slugify = (s: string, max = 40) => s.toLowerCase().normalize("NFKD").replace(/[^\w\s-]/g, "").trim().replace(/[\s_-]+/g, "-").slice(0, max).replace(/-+$/, "") || "chat";
