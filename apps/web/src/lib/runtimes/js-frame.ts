/**
 * JavaScript / TypeScript / React execution inside the sandboxed preview runner (/preview-frame.html, its own CSP: opaque origin,
 * https: scripts allowed, no access to the app). Plain JS/TS runs in a Worker the frame spawns (so an endless loop can be stopped
 * by removing the frame); React renders into the frame's document. Console output and the exit code come back by postMessage.
 * This is a browser JS runtime, not Node: no fs, child processes or listening servers.
 */
import { reactImportMap } from "@omniforge/core";
import { loadFramePage } from "../assets";

const RUNNER_URL = "/preview-frame.html";

export interface FrameRun { stdout: string; stderr: string; code: number; rendered?: string; timedOut?: boolean }
interface FrameOpts { mount?: HTMLElement | null; stdin?: string; args?: string[]; entry: string; signal?: AbortSignal; timeoutMs: number; onOutput?: (c: { stream: "stdout" | "stderr"; text: string }) => void }

/** Shared console/process shims, as source text, evaluated in the worker or document before the user's code. */
const SHIM = (send: string) => `
const __fmt = (v, d = 0) => { try {
  if (typeof v === "string") return d ? JSON.stringify(v) : v;
  if (v instanceof Error) return (v.stack && v.stack.includes(v.message) ? v.stack : v.name + ": " + v.message);
  if (typeof v === "function") return "[Function " + (v.name || "anonymous") + "]";
  if (typeof v === "bigint") return v + "n";
  if (typeof v === "symbol" || v === undefined || v === null || typeof v !== "object") return String(v);
  if (d > 2) return Array.isArray(v) ? "[Array]" : "[Object]";
  if (Array.isArray(v)) return "[ " + v.map((x) => __fmt(x, d + 1)).join(", ") + " ]";
  if (v instanceof Map) return "Map(" + v.size + ") { " + [...v].map(([k, x]) => __fmt(k, d + 1) + " => " + __fmt(x, d + 1)).join(", ") + " }";
  if (v instanceof Set) return "Set(" + v.size + ") { " + [...v].map((x) => __fmt(x, d + 1)).join(", ") + " }";
  const name = v.constructor && v.constructor !== Object ? v.constructor.name + " " : "";
  return name + "{ " + Object.keys(v).map((k) => k + ": " + __fmt(v[k], d + 1)).join(", ") + " }";
} catch { return String(v); } };
const __out = (stream) => (...a) => ${send}({ t: "out", stream, text: a.map((x) => __fmt(x)).join(" ") + "\\n" });
console.log = console.info = console.debug = __out("stdout"); console.error = console.warn = __out("stderr");
console.table = (rows) => __out("stdout")(JSON.stringify(rows, null, 2));
const __stdinLines = (self.__omni.stdin || "").split(/\\r?\\n/); if (__stdinLines[__stdinLines.length - 1] === "") __stdinLines.pop();
self.prompt = () => (__stdinLines.length ? __stdinLines.shift() : null);
class __Exit { constructor(code) { this.code = code; } }
self.process = { argv: ["browser-js", self.__omni.entry, ...self.__omni.args], env: {}, platform: "browser",
  stdout: { write: (s) => { ${send}({ t: "out", stream: "stdout", text: String(s) }); return true; } },
  stderr: { write: (s) => { ${send}({ t: "out", stream: "stderr", text: String(s) }); return true; } },
  stdin: { text: self.__omni.stdin || "" },
  exit: (code = 0) => { throw new __Exit(code); } };
self.__omniExit = __Exit;
`;

function workerSource(code: string, opts: FrameOpts) {
  return `self.__omni = ${JSON.stringify({ stdin: opts.stdin ?? "", args: opts.args ?? [], entry: opts.entry })};
${SHIM("postMessage")}
self.addEventListener("unhandledrejection", (e) => { e.preventDefault(); if (e.reason instanceof __Exit) return postMessage({ t: "done", code: e.reason.code }); postMessage({ t: "out", stream: "stderr", text: "Uncaught (in promise) " + __fmt(e.reason) + "\\n" }); postMessage({ t: "done", code: 1 }); });
self.addEventListener("error", (e) => { e.preventDefault(); const err = e.error; if (err instanceof __Exit) return postMessage({ t: "done", code: err.code }); postMessage({ t: "out", stream: "stderr", text: "Uncaught " + __fmt(err ?? e.message) + "\\n" }); postMessage({ t: "done", code: 1 }); });
const __url = URL.createObjectURL(new Blob([${JSON.stringify(code)}], { type: "text/javascript" }));
import(__url).then(() => postMessage({ t: "done", code: 0 }), (err) => { if (err instanceof __Exit) return postMessage({ t: "done", code: err.code }); postMessage({ t: "out", stream: "stderr", text: "Uncaught " + __fmt(err) + "\\n" }); postMessage({ t: "done", code: 1 }); });
`;
}

/** The document written into the runner frame. */
function frameHtml(kind: "worker" | "react", code: string, css: string, opts: FrameOpts) {
  const relay = `const __send = (m) => parent.postMessage({ source: "omniforge-run", ...m }, "*");`;
  if (kind === "worker") {
    return `<!doctype html><html><head><meta charset="utf-8"></head><body><script type="module">
${relay}
const src = ${JSON.stringify(workerSource(code, opts))};
// a classic worker: Chromium refuses a *module* worker from a blob: URL in this opaque-origin (sandboxed) frame, while a classic
// one may still import() the user's ES module bundle from a blob: URL
const w = new Worker(URL.createObjectURL(new Blob([src], { type: "text/javascript" })));
w.onmessage = (e) => __send(e.data);
w.onerror = (e) => { e.preventDefault(); __send({ t: "out", stream: "stderr", text: (e.message || "Worker failed to start") + "\\n" }); __send({ t: "done", code: 1 }); };
</script></body></html>`;
  }
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<script type="importmap">${JSON.stringify(reactImportMap())}</script>
<style>body{margin:0;font:14px system-ui,sans-serif;padding:12px}${css.replace(/<\/style/gi, "<\\/style")}</style></head>
<body><div id="root"></div><script type="module">
${relay}
self.__omni = ${JSON.stringify({ stdin: opts.stdin ?? "", args: opts.args ?? [], entry: opts.entry })};
${SHIM("__send")}
let __done = false; const done = async (code) => { if (__done) return; __done = true; await new Promise((r) => setTimeout(r, 250)); __send({ t: "done", code, rendered: document.getElementById("root").innerText || document.body.innerText }); };
addEventListener("error", (e) => { __send({ t: "out", stream: "stderr", text: "Uncaught " + __fmt(e.error ?? e.message) + "\\n" }); done(1); });
addEventListener("unhandledrejection", (e) => { __send({ t: "out", stream: "stderr", text: "Uncaught (in promise) " + __fmt(e.reason) + "\\n" }); done(1); });
try {
  const mod = await import(URL.createObjectURL(new Blob([${JSON.stringify(code)}], { type: "text/javascript" })));
  const root = document.getElementById("root");
  if (typeof mod.default === "function" && !root.hasChildNodes()) {
    const [{ createElement }, { createRoot }] = await Promise.all([import("react"), import("react-dom/client")]);
    createRoot(root).render(createElement(mod.default));
  }
  done(0);
} catch (err) { if (err instanceof __omniExit) done(err.code); else { __send({ t: "out", stream: "stderr", text: "Uncaught " + __fmt(err) + "\\n" }); done(1); } }
</script></body></html>`;
}

/** Run bundled JS in the preview runner. With `mount` the frame stays visible (React preview) until the next run; otherwise it is hidden and removed when done. */
export function runInFrame(kind: "worker" | "react", code: string, css: string, opts: FrameOpts): Promise<FrameRun> {
  const html = frameHtml(kind, code, css, opts);
  const frame = document.createElement("iframe");
  frame.title = kind === "react" ? "React preview" : "JavaScript runner";
  frame.setAttribute("sandbox", "allow-scripts allow-modals allow-popups allow-forms"); // matches the runner's own CSP sandbox
  loadFramePage(frame, RUNNER_URL);
  frame.dataset.testid = "runner-frame";
  if (opts.mount) { opts.mount.replaceChildren(frame); frame.className = "size-full border-0 bg-white"; }
  else { frame.style.cssText = "position:fixed;width:1px;height:1px;left:-10px;top:-10px;border:0;opacity:0;pointer-events:none"; frame.setAttribute("aria-hidden", "true"); document.body.appendChild(frame); }
  let stdout = ""; let stderr = "";
  return new Promise<FrameRun>((resolve) => {
    let settled = false;
    const finish = (r: FrameRun) => {
      if (settled) return; settled = true;
      removeEventListener("message", onMsg); clearTimeout(timer); opts.signal?.removeEventListener("abort", onAbort);
      if (!opts.mount || r.timedOut || r.code === 130) frame.remove();
      resolve(r);
    };
    const onMsg = (e: MessageEvent) => {
      if (e.source !== frame.contentWindow) return;
      const d = e.data as { source?: string; type?: string; t?: string; stream?: "stdout" | "stderr"; text?: string; code?: number; rendered?: string };
      if (d?.source === "omniforge-preview" && d.type === "ready") { frame.contentWindow!.postMessage({ type: "omniforge-render", html }, "*"); return; }
      if (d?.source !== "omniforge-run") return;
      if (d.t === "out" && typeof d.text === "string") { if (d.stream === "stderr") stderr += d.text; else stdout += d.text; opts.onOutput?.({ stream: d.stream === "stderr" ? "stderr" : "stdout", text: d.text }); }
      if (d.t === "done") finish({ stdout, stderr, code: typeof d.code === "number" ? d.code : 1, rendered: d.rendered });
    };
    const onAbort = () => finish({ stdout, stderr: `${stderr}Stopped.\n`, code: 130 });
    const timer = setTimeout(() => finish({ stdout, stderr: `${stderr}Timed out after ${Math.round(opts.timeoutMs / 1000)} s — stopped.\n`, code: 124, timedOut: true }), opts.timeoutMs);
    addEventListener("message", onMsg);
    opts.signal?.addEventListener("abort", onAbort);
  });
}
