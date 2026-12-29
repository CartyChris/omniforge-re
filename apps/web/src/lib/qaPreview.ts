/**
 * The QA tester's live preview: the same sandboxed runner as the Code Workspace preview (/preview-frame.html, opaque
 * origin, no allow-same-origin), driven over postMessage by the test driver injected into the document.
 * The frame is shown in whatever container the Agent Teams page registers; without one it is kept off-screen.
 */
import { PreviewDriverClient, type PreviewHost } from "@omniforge/core";
import { PREVIEW_SANDBOX, RUNNER_URL } from "@/components/preview/DeviceFrame";
import { loadFramePage } from "./assets";

let container: HTMLElement | null = null;
let frame: HTMLIFrameElement | null = null;
let html = "";
let onReady: ((title: string) => void) | null = null;
const client = new PreviewDriverClient((m) => { if (!frame?.contentWindow) throw new Error("No app is open in the preview — call preview_open first"); frame.contentWindow.postMessage(m, "*"); });
const listeners = new Set<() => void>();
export const qaPreviewState = { title: "", loaded: false };

window.addEventListener("message", (e) => {
  if (!frame || e.source !== frame.contentWindow) return;
  const d = e.data as { source?: string; type?: string; title?: string } | null;
  if (!d || d.source !== "omniforge-preview") return;
  if (d.type === "ready") frame.contentWindow!.postMessage({ type: "omniforge-render", html }, "*");
  else if (d.type === "driver-ready") { qaPreviewState.title = String(d.title ?? ""); qaPreviewState.loaded = true; onReady?.(qaPreviewState.title); listeners.forEach((l) => l()); }
  else client.handle(d);
});

function place() {
  if (!frame) return;
  const target = container ?? document.body;
  if (frame.parentElement !== target) target.append(frame);
  frame.style.cssText = container ? "display:block;width:100%;height:100%;border:0;background:#fff" : "position:fixed;left:-10000px;top:0;width:1024px;height:768px;border:0";
}

/** Show the QA preview inside `el` (null = keep it off-screen). */
export function attachQaPreview(el: HTMLElement | null) { container = el; place(); }
export function onQaPreview(l: () => void) { listeners.add(l); return () => listeners.delete(l); }

export const qaPreviewHost: PreviewHost = {
  load(doc, o = {}) {
    client.reset("The preview was reloaded");
    html = doc; qaPreviewState.loaded = false;
    frame?.remove();
    frame = document.createElement("iframe");
    frame.title = "QA preview"; frame.setAttribute("sandbox", PREVIEW_SANDBOX); frame.dataset.testid = "qa-preview";
    place(); loadFramePage(frame, RUNNER_URL);
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { onReady = null; reject(new Error("The app did not finish loading in the preview within 15 s")); }, o.timeoutMs ?? 15_000);
      o.signal?.addEventListener("abort", () => { clearTimeout(t); onReady = null; reject(new DOMException("Aborted", "AbortError")); }, { once: true });
      onReady = (title) => { clearTimeout(t); onReady = null; resolve({ title }); };
    });
  },
  call: (op, args, timeoutMs) => client.call(op, args, timeoutMs),
};
