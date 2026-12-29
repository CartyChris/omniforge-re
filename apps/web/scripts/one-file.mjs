/**
 * omniforge-full.html: the web app itself, every section, as one HTML file that runs from disk, on a phone or on any web server.
 * It is packed from the finished build (vite.config.ts calls `packDist` last), so it cannot fall behind the web app.
 *
 *   - Lazy loading stays. Every script chunk is inside, compressed; at start each becomes a blob: address, and an import map gives it
 *     the name `omniforge/<chunk>`, by which the chunks import each other. A section's code still runs only when it is opened.
 *   - Files the build names by address (`/assets/x.wasm`, workers) become `__OMNIFORGE_ONEFILE__.asset("x.wasm")`.
 *   - Small engines are inside. Large ones (Python, Linux) are downloaded from the hosted app on first use and must have the SHA-256
 *     they had when this file was built; anything else is refused before a byte of it runs.
 *   - The build fails, rather than shipping a page that breaks later, when a chunk names a file this cannot resolve.
 *
 * The three functions named oneFile… run in the browser. They travel as their own source text, so they use nothing from this module.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

/** Where the large files and the API are. */
export const HOSTED = "https://omniforge-re.vercel.app";
/** Stands for "a file of this edition" in code that needs an address before the file is there. `.invalid` never resolves, so a request that slips past fails instead of leaving. */
export const VIRTUAL = "https://onefile.invalid/";
/** A file is embedded when it is no larger than this once compressed. */
export const EMBED_LIMIT = 3 * 1024 * 1024;
export const ONE_FILE_NAME = "omniforge-full.html";

/** Always inside: small, or (esbuild) what JavaScript, TypeScript and the single-file builder cannot run without. */
const INSIDE = /^(?:tree-sitter|runtimes\/(?:esbuild|sqljs|wasmoon))\//;
const OUTSIDE = /^(?:runtimes\/pyodide|linux|unkernel)\//;
const PUBLIC = /^(?:runtimes|tree-sitter|linux|unkernel|samples)\//;
const TYPES = { js: "text/javascript", mjs: "text/javascript", css: "text/css", html: "text/html", json: "application/json", wasm: "application/wasm", zip: "application/zip", svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", gif: "image/gif", webp: "image/webp", ico: "image/x-icon", woff: "font/woff", woff2: "font/woff2", ttf: "font/ttf", otf: "font/otf" };
const typeOf = (name) => TYPES[name.slice(name.lastIndexOf(".") + 1).toLowerCase()] ?? "application/octet-stream";
const fail = (m) => { throw new Error(`one-file: ${m}`); };
const bytesOf = (v) => (typeof v === "string" ? Buffer.from(v) : v);
const textOf = (v) => (typeof v === "string" ? v : Buffer.from(v).toString("utf8"));
const dataUri = (name, v) => `data:${typeOf(name)};base64,${Buffer.from(bytesOf(v)).toString("base64")}`;
const inlineScript = (js) => js.replace(/<\/(script)/gi, "<\\/$1").replaceAll("<!--", "<\\!--");
const inlineStyle = (css) => css.replace(/<\/(style)/gi, "<\\/$1").replaceAll("<!--", "<\\!--");
const inlineJson = (v) => JSON.stringify(v).replaceAll("<", "\\u003c");

/** A response-header policy as a <meta> can carry it: `sandbox` and `frame-ancestors` have no effect there (the iframe's sandbox attribute does that part). */
export function metaPolicy(csp) {
  const out = csp.split(";").map((d) => d.trim()).filter((d) => d && !/^(?:sandbox|frame-ancestors|report-uri|report-to)\b/.test(d)).join("; ");
  if (!out.startsWith("default-src 'none'")) fail("an isolated page's policy must start from default-src 'none'");
  if (/["<&]/.test(out)) fail("an isolated page's policy may not hold a quote or markup");
  return out;
}

/**
 * @param {{ files: Map<string, Uint8Array | string>, version: string, frames: Record<string, string>, log?: (line: string) => void }} o
 *   `files`: the build, by path ("assets/index-x.js"); `frames`: page → the policy its response header has on the hosted app
 */
export function packOneFile({ files, version, frames, log = () => {} }) {
  const get = (name, from) => files.get(name) ?? fail(`${from} needs ${name}, which is not in the build`);
  const chunks = new Map(), assets = new Set(), queue = []; // chunks: name → rewritten text
  const wantChunk = (name) => { if (!chunks.has(name)) { chunks.set(name, null); queue.push(name); } return name; };

  const rewrite = (name) => {
    const imports = [];
    let js = textOf(get(`assets/${name}`, "the page"))
      // Vite's preload lists: all styles are in the page already, and a blob: chunk has nothing to preload
      .replace(/\(m\.f=\[[^\]]*\]\)/, "(m.f=[])").replace(/__vite__mapDeps\(\[[\d,\s]*\]\)/g, "[]")
      .replace(/(["'`])\.\/([\w.-]+\.js)\1/g, (all, q, f) => { if (!files.has(`assets/${f}`)) return all; imports.push(f); return `${q}omniforge/${f}${q}`; })
      .replace(/(["'`])\/assets\/([\w./-]+)(?:\?[\w=&.-]*)?(#[\w-]+)?\1/g, (all, _q, f, part) => { if (!files.has(`assets/${f}`)) return all; assets.add(f); return `(globalThis.__OMNIFORGE_ONEFILE__.asset(${JSON.stringify(f)})${part ? `+${JSON.stringify(part)}` : ""})`; });
    // what is left must be text the app shows, not a file of this build: either a name that exists, or one with Vite's hash
    for (const m of js.matchAll(/(?:\/assets\/|["'`]\.\/)([\w.-]+)/g)) {
      const f = m[1].replace(/\.$/, ""); if (files.has(`assets/${f}`) || /-(?=[\w-]*[A-Z\d_])[\w-]{8}\.(?:m?js|css|wasm|woff2?|ttf|otf|png|jpe?g|gif|svg|webp)$/.test(f)) fail(`${name} names ${f} in a way that cannot be packed (${js.slice(Math.max(0, m.index - 30), m.index + 60)})`);
    }
    const loose = [...js.matchAll(/new URL\((["'`])(?!\.{1,2}\/?\1|[a-z]+:|\/)([^"'`]+)\1,\s*import\.meta\.url/g)].map((m) => m[2]);
    const known = loose.find((f) => files.has(`assets/${f}`)); if (known) fail(`${name} looks for ${known} beside itself, which a blob: address cannot give it`);
    if (loose.length) log(`note: ${name} looks for ${[...new Set(loose)].join(", ")} beside itself, which does not work from a blob: address`);
    return { js, imports };
  };

  /* ---- the page ---- */
  let entry = ""; const sheets = [];
  const attr = (tag, name) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1] ?? "";
  let html = textOf(get("index.html", "the edition"))
    .replace(/<script\b[^>]*\ssrc="[^"]*"[^>]*>\s*<\/script>/g, (tag) => {
      const src = attr(tag, "src"); if (!src.startsWith("/")) return tag;
      if (attr(tag, "type") !== "module") return `<script>${inlineScript(textOf(get(src.slice(1), "index.html")))}</script>`;
      if (entry || !src.startsWith("/assets/")) fail(`index.html has an entry script this does not know: ${src}`); entry = src.slice(8); return "";
    })
    .replace(/<link\b[^>]*>/g, (tag) => {
      const rel = attr(tag, "rel"), href = attr(tag, "href");
      if (rel === "modulepreload" || rel === "manifest") return "";
      if (rel === "stylesheet" && href.startsWith("/assets/")) { sheets.push(href.slice(1)); return ""; }
      return href.startsWith("/") ? tag.replace(`href="${href}"`, () => `href="${dataUri(href, get(href.slice(1), "index.html"))}"`) : tag;
    });
  if (!entry) fail("index.html has no entry script");
  const left = /\s(?:src|href)="\/(?!\/)[^"]*"/.exec(html); if (left) fail(`index.html still points at a file:${left[0]}`);

  /* ---- code ---- */
  wantChunk(entry);
  for (let name; (name = queue.shift()); ) { const { js, imports } = rewrite(name); chunks.set(name, js); imports.forEach(wantChunk); }
  const workers = new Map();
  for (const name of assets) if (/\.m?js$/.test(name)) { // a Set grows while it is walked, so files a worker names are seen too
    const { js, imports } = rewrite(name); if (imports.length) fail(`${name} is a worker, so it must be one file, but it imports ${imports.join(", ")} (see worker.rollupOptions in vite.config.ts)`); workers.set(name, js);
  }

  /* ---- styles: the page's own first, then those that come with a section ---- */
  const css = [...sheets, ...[...files.keys()].filter((f) => /^assets\/.*\.css$/.test(f) && !sheets.includes(f)).sort()].map((f) => {
    const out = textOf(get(f, "index.html")).replace(/@charset [^;]*;/g, "").replace(/url\((["']?)\/assets\/([^"')?#]+)(?:\?[^"')#]*)?(#[\w-]+)?\1\)/g, (_all, _q, n, part = "") => `url(${dataUri(n, get(`assets/${n}`, f))}${part})`);
    if (out.includes("/assets/")) fail(`${f} names a file in a way that cannot be packed`); return out;
  }).join("\n");

  /* ---- everything else: inside when small, otherwise by address and checksum ---- */
  const inside = [], remote = {}; let size = 0;
  const pack = (kind, name, v) => { const z = zlib.deflateRawSync(bytesOf(v), { level: 9 }).toString("base64"); size += z.length; return `<script type="application/octet-stream" data-${kind}="${name}" data-type="${typeOf(name)}">${z}</script>`; };
  const others = [...[...files.keys()].filter((f) => PUBLIC.test(f) && !/\.(?:txt|md)$/i.test(f)), ...[...assets].filter((f) => !workers.has(f)).map((f) => `assets/${f}`)].sort();
  for (const name of others) {
    const v = bytesOf(files.get(name));
    if (!OUTSIDE.test(name) && (INSIDE.test(name) || zlib.deflateRawSync(v, { level: 9 }).length <= EMBED_LIMIT)) inside.push(pack("file", name, v));
    else remote[name] = [crypto.createHash("sha256").update(v).digest("hex"), v.length, typeOf(name)];
  }
  for (const [name, js] of [...workers].sort(([a], [b]) => (a < b ? -1 : 1))) inside.push(pack("file", `assets/${name}`, js));
  for (const [name, js] of [...chunks].sort(([a], [b]) => (a < b ? -1 : 1))) inside.push(pack("chunk", name, js));

  const pages = Object.fromEntries(Object.entries(frames).map(([name, csp]) => {
    const page = textOf(get(name, "the edition")); if (!page.includes("<head>")) fail(`${name} has no <head> to put its policy in`);
    return [name, page.replace("<head>", () => `<head><meta http-equiv="Content-Security-Policy" content="${metaPolicy(csp)}">`)];
  }));
  const boot = inlineScript(`(${oneFileBoot})(window, ${oneFileRuntime}, ${oneFileWorker});`);

  if (!/<div id="root"><\/div>/.test(html) || !html.includes("</head>") || !html.includes("</body>")) fail("index.html lost its root element, head or body");
  html = html.replace("</head>", () => `<style>${inlineStyle(css)}</style>\n</head>`)
    .replace(`<div id="root"></div>`, `<div id="root"><p id="omniforge-opening" role="status" style="font:15px system-ui,sans-serif;padding:24px">Opening OmniForge RE…</p></div>`)
    .replace("</body>", () => `<script type="application/json" id="omniforge-onefile">${inlineJson({ version, host: HOSTED, virtual: VIRTUAL, entry, remote, frames: pages })}</script>\n${inside.join("\n")}\n<script>${boot}</script>\n</body>`);
  const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;
  log(`${chunks.size} chunks, ${workers.size} workers, ${inside.length - chunks.size - workers.size} engine files inside (${mb(size)} of base64); on demand: ${Object.entries(remote).map(([n, r]) => `${n} ${mb(r[1])}`).join(", ") || "nothing"}`);
  log(`${ONE_FILE_NAME}: ${mb(Buffer.byteLength(html))}`);
  return html;
}

/** Reads a finished build folder and writes omniforge-full.html into it. */
export function packDist(dir, o) {
  const files = new Map(); const skip = new Set([ONE_FILE_NAME, "portable.html"]);
  for (const e of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) { if (!e.isFile()) continue; const full = path.join(e.parentPath, e.name); const name = path.relative(dir, full).split(path.sep).join("/"); if (!skip.has(name)) files.set(name, fs.readFileSync(full)); }
  const html = packOneFile({ ...o, files }); fs.writeFileSync(path.join(dir, ONE_FILE_NAME), html); return html.length;
}

/* ================================================================= in the browser ================================================================= */

/**
 * The files of this edition, for the page and for each of its workers: `globalThis.__OMNIFORGE_ONEFILE__` (used through src/lib/assets.ts).
 * It also answers fetch() for them, and starts module workers in a way that works on a page opened from disk.
 */
export function oneFileRuntime(scope, state) {
  const { files, remote, virtual, host } = state;
  const made = new Map(), folders = new Map(), coming = new Map(), scripts = new Map(); // path → address, address → folder, path → download, address → code
  const alias = { ...state.alias }; // address → path, those of the page that started this worker included
  const base = scope.URL, create = base.createObjectURL.bind(base), revoke = base.revokeObjectURL.bind(base), net = scope.fetch.bind(scope);
  base.createObjectURL = (b) => { const u = create(b); if (b instanceof Blob && /javascript/.test(b.type)) scripts.set(u, b); return u; };
  base.revokeObjectURL = (u) => { scripts.delete(u); revoke(u); };

  const clean = (p) => { p = String(p); return (p.startsWith(virtual) ? p.slice(virtual.length) : p).replace(/^\/+/, "").replace(/[?#].*$/, ""); };
  const local = (p) => { let u = made.get(p); if (!u) { u = base.createObjectURL(files.get(p)); made.set(p, u); alias[u] = p; } return u; };

  /** SHA-256 without crypto.subtle, which a page from plain http does not have. */
  const slowSha = (b) => {
    const rot = (x, n) => (x >>> n) | (x << (32 - n)), k = [], h = [], w = new Int32Array(64);
    for (let n = 2; k.length < 64; n++) { let prime = true; for (let d = 2; d * d <= n; d++) if (n % d === 0) prime = false; if (prime) { if (h.length < 8) h.push((Math.sqrt(n) * 4294967296) | 0); k.push((Math.cbrt(n) * 4294967296) | 0); } }
    const m = new Uint8Array((((b.length + 8) >> 6) + 1) * 64); m.set(b); m[b.length] = 128; const v = new DataView(m.buffer); v.setUint32(m.length - 8, Math.floor(b.length / 536870912)); v.setUint32(m.length - 4, b.length << 3);
    for (let at = 0; at < m.length; at += 64) {
      for (let i = 0; i < 64; i++) w[i] = i < 16 ? v.getInt32(at + i * 4) : (w[i - 16] + (rot(w[i - 15], 7) ^ rot(w[i - 15], 18) ^ (w[i - 15] >>> 3)) + w[i - 7] + (rot(w[i - 2], 17) ^ rot(w[i - 2], 19) ^ (w[i - 2] >>> 10))) | 0;
      const s = h.slice();
      for (let i = 0; i < 64; i++) {
        const a = (s[7] + (rot(s[4], 6) ^ rot(s[4], 11) ^ rot(s[4], 25)) + ((s[4] & s[5]) ^ (~s[4] & s[6])) + k[i] + w[i]) | 0, c = ((rot(s[0], 2) ^ rot(s[0], 13) ^ rot(s[0], 22)) + ((s[0] & s[1]) ^ (s[0] & s[2]) ^ (s[1] & s[2]))) | 0;
        s.pop(); s.unshift((a + c) | 0); s[4] = (s[4] + a) | 0;
      }
      for (let i = 0; i < 8; i++) h[i] = (h[i] + s[i]) | 0;
    }
    return h.map((x) => (x >>> 0).toString(16).padStart(8, "0")).join("");
  };
  const sha = async (b) => { const c = globalThis.crypto; return c && c.subtle ? Array.from(new Uint8Array(await c.subtle.digest("SHA-256", b)), (x) => x.toString(16).padStart(2, "0")).join("") : slowSha(b); };

  /** The body, or null as soon as it is not exactly `size` bytes long. */
  const read = async (res, size) => {
    if (!res.body) { const b = new Uint8Array(await res.arrayBuffer()); return b.length === size ? b : null; }
    const out = new Uint8Array(size), r = res.body.getReader(); let at = 0;
    for (;;) { const { value, done } = await r.read(); if (done) return at === size ? out : null; if (at + value.length > size) { r.cancel().catch(() => {}); return null; } out.set(value, at); at += value.length; }
  };
  const download = async (p) => {
    if (!Object.hasOwn(remote, p)) throw new Error(`${p} is not part of the one-file edition.`);
    const [want, size, type] = remote[p], name = p.split("/").pop(), site = new URL(host).host; let res, b;
    try { res = await net(`${host}/${p}`, { credentials: "omit", referrerPolicy: "no-referrer" }); if (res.ok) b = await read(res, size); }
    catch (e) { throw new Error(`${name} is not inside this file. It is downloaded from ${site} the first time it is used, and that needs a connection (${e.message}).`); }
    if (!res.ok) throw new Error(`${name} could not be downloaded: ${site} answered HTTP ${res.status}. If this copy of OmniForge RE is old, download a newer one.`);
    if (!b || (await sha(b)) !== want) throw new Error(`${name} from ${site} is not the file this edition was built with (its size or SHA-256 differs). Nothing was run. If this copy of OmniForge RE is old, download a newer one.`);
    files.set(p, new Blob([b], { type }));
  };
  const need = async (p) => { if (files.has(p)) return; if (!coming.has(p)) coming.set(p, download(p).finally(() => coming.delete(p))); await coming.get(p); };

  scope.fetch = async (input, init) => {
    const u = typeof input === "string" ? input : (input && (input.href || input.url)) || String(input); let p = null;
    if (u.startsWith(virtual)) p = clean(u);
    else if (u.startsWith("blob:")) { const at = u.indexOf("#/"); if (at > 0 && folders.has(u.slice(0, at))) p = folders.get(u.slice(0, at)) + u.slice(at + 2); else if (Object.hasOwn(alias, u)) p = alias[u]; }
    if (p === null) return net(input, init);
    const signal = (init && init.signal) || (typeof input === "object" && input.signal) || null; if (signal) signal.throwIfAborted();
    await need(p); if (signal) signal.throwIfAborted();
    const b = files.get(p); return new Response(init && init.method === "HEAD" ? null : b, { headers: { "content-type": b.type, "content-length": String(b.size) } });
  };

  /*
   * Chromium does not start a module worker from a blob: address on a page with no origin of its own (one opened from disk). A plain
   * worker does start, and may import a module whose address it made itself; so it is sent the code, and the files with it.
   */
  const Real = scope.Worker;
  if (Real) {
    let starter = "";
    scope.Worker = new Proxy(Real, { construct(target, [url, options], self) {
      const code = options && options.type === "module" ? scripts.get(String(url)) : undefined; if (!code) return Reflect.construct(target, [url, options], self === scope.Worker ? target : self);
      starter ||= create(new Blob([state.workerSource], { type: "text/javascript" }));
      const w = new target(starter, options.name ? { name: options.name } : {}); w.postMessage({ code, state: { ...state, alias: { ...alias } } }); return w;
    } });
  }

  const api = {
    version: state.version, host,
    /** An address for a file (or, ending in "/", for a folder). Files that are not here yet get one that only fetch() can use. */
    url: (p) => { p = clean(p); return files.has(p) ? local(p) : virtual + p; },
    asset: (name) => api.url(`assets/${name}`),
    /** The same as a blob: address that works everywhere, after downloading and checking the file if need be. */
    file: async (p) => { p = clean(p); await need(p); return local(p); },
    /** For a module that finds its other files by adding their names to its folder's address: import() of `<this><main>` gets `main`, fetch() the others. */
    folder: async (dir, main) => {
      dir = clean(dir); await Promise.all([...new Set([...Object.keys(remote), ...files.keys()])].filter((p) => p.startsWith(dir)).map(need));
      const u = await api.file(dir + main); folders.set(u, dir); return `${u}#/`;
    },
    frame: (p) => { p = clean(p); if (!Object.hasOwn(state.frames, p)) throw new Error(`${p} is not part of the one-file edition.`); return state.frames[p]; },
  };
  Object.defineProperty(scope, "__OMNIFORGE_ONEFILE__", { value: Object.freeze(api), configurable: true });
  return api;
}

/** The first thing in every worker: waits for the code and the files, then hands over the messages that came in the meantime. */
export function oneFileWorker(scope, runtime, load) {
  let started = false; const early = [];
  const first = (e) => {
    e.stopImmediatePropagation(); if (started) { early.push(e); return; } started = true;
    // the code was written for a module worker: there importScripts exists but always throws, which is how Pyodide tells the two apart
    scope.importScripts = () => { throw new TypeError("Module scripts don't support importScripts()."); };
    runtime(scope, e.data.state);
    load(scope.URL.createObjectURL(e.data.code)).then(
      () => { scope.removeEventListener("message", first); for (const m of early) scope.dispatchEvent(new MessageEvent("message", { data: m.data, ports: [...m.ports] })); },
      (err) => setTimeout(() => { throw err; }), // reaches the page as the worker's error event
    );
  };
  scope.addEventListener("message", first);
}

/** Unpacks the page's own blocks, names the chunks in an import map and starts the app. */
export async function oneFileBoot(scope, runtime, worker) {
  const doc = scope.document, say = (t) => { const p = doc.getElementById("omniforge-opening"); if (p) p.textContent = t; };
  try {
    if (typeof scope.DecompressionStream !== "function" || !scope.HTMLScriptElement.supports || !scope.HTMLScriptElement.supports("importmap")) throw new Error("it needs a newer browser: Chrome or Edge 103, Firefox 113, Safari 16.4 or later");
    const { entry, ...info } = JSON.parse(doc.getElementById("omniforge-onefile").textContent); const files = new Map(), imports = {};
    await Promise.all([...doc.querySelectorAll("script[data-chunk],script[data-file]")].map(async (el) => {
      const bin = atob(el.textContent), z = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) z[i] = bin.charCodeAt(i); el.remove();
      const raw = await new Response(new Blob([z]).stream().pipeThrough(new scope.DecompressionStream("deflate-raw"))).arrayBuffer(); const b = new Blob([raw], { type: el.dataset.type });
      if (el.dataset.chunk) imports[`omniforge/${el.dataset.chunk}`] = scope.URL.createObjectURL(b); else files.set(el.dataset.file, b);
    }));
    runtime(scope, { ...info, files, alias: {}, workerSource: `(${worker})(self, ${runtime}, (u) => import(u));` });
    const add = (type, textContent) => doc.head.append(Object.assign(doc.createElement("script"), { type, textContent, onerror: () => say("OmniForge RE could not start. Reload the page, or open it in another browser.") }));
    add("importmap", JSON.stringify({ imports })); add("module", `import "omniforge/${entry}";`);
  } catch (e) { say(`OmniForge RE could not open: ${e.message}`); }
}
