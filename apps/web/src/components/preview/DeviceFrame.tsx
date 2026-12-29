import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { framePage, loadFramePage, oneFileVersion } from "@/lib/assets";
import { afterResize } from "@/lib/editorLayout";
import { applySafeArea, fitScale, screenSize, type Device, type Orientation } from "@/lib/devices";
import { cn } from "@/lib/utils";

/** Messages the preview's console bridge posts (see CONSOLE_BRIDGE in @omniforge/core). */
export interface PreviewMessage { source: "omniforge-preview"; type: "console" | "error" | "ready"; level?: string; args?: string[] }
export const RUNNER_URL = "/preview-frame.html";
export const PREVIEW_SANDBOX = "allow-scripts allow-modals allow-pointer-lock allow-forms allow-popups";
const PREVIEW_ALLOW = "fullscreen; autoplay; clipboard-write; accelerometer; gyroscope";

function hash(s: string) { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36); }

/**
 * A sandboxed frame that runs a generated HTML document. The document is handed to the runner page (served with its own
 * opaque-origin sandbox CSP) by postMessage, because the app's CSP — which srcdoc and blob: frames inherit — forbids the
 * inline scripts generated pages need. No allow-same-origin: the page cannot touch this app.
 */
export function RunnerFrame({ html, reloadKey = 0, title = "App preview", onMessage, className, colorScheme }: { html: string; reloadKey?: number; title?: string; onMessage?: (m: PreviewMessage) => void; className?: string; colorScheme?: "light" | "dark" }) {
  const ref = useRef<HTMLIFrameElement>(null); const doc = useRef(html); doc.current = html;
  const cb = useRef(onMessage); cb.current = onMessage;
  useEffect(() => {
    const on = (e: MessageEvent) => {
      const w = ref.current?.contentWindow; if (!w || e.source !== w) return;
      const d = e.data as PreviewMessage | null; if (!d || d.source !== "omniforge-preview") return;
      if (d.type === "ready") w.postMessage({ type: "omniforge-render", html: doc.current }, "*");
      else cb.current?.(d);
    };
    window.addEventListener("message", on); return () => window.removeEventListener("message", on);
  }, []);
  return <iframe ref={ref} key={`${reloadKey}:${hash(html)}`} title={title} {...framePage(RUNNER_URL)} sandbox={PREVIEW_SANDBOX} allow={PREVIEW_ALLOW} className={cn("block size-full border-0 bg-white", className)} style={{ colorScheme }} data-testid="preview-iframe" />;
}

/** Open a generated document in its own tab, through the same sandboxed runner. */
export function openInNewTab(html: string) {
  const one = oneFileVersion(); const tab = window.open(one ? "" : RUNNER_URL, "_blank"); if (!tab) return false; let runner: Window = tab;
  if (one) { // no response header can sandbox a tab here, so the tab holds a sandboxed frame and nothing else
    const frame = tab.document.createElement("iframe"); frame.name = "omniforge-tab"; // the runner then asks this page: what this page sends does not come from the tab
    frame.title = "App preview"; frame.setAttribute("sandbox", PREVIEW_SANDBOX); frame.allow = PREVIEW_ALLOW; frame.style.cssText = "position:fixed;inset:0;width:100%;height:100%;border:0;background:#fff"; loadFramePage(frame, RUNNER_URL);
    tab.document.title = "OmniForge preview"; tab.document.body.append(frame); runner = frame.contentWindow!;
  }
  const on = (e: MessageEvent) => { if (e.source !== runner || (e.data as PreviewMessage)?.type !== "ready") return; runner.postMessage({ type: "omniforge-render", html }, "*"); window.removeEventListener("message", on); };
  window.addEventListener("message", on); setTimeout(() => window.removeEventListener("message", on), 60_000);
  return true;
}

/**
 * A device frame (iPhone island/notch, Android punch-hole, iPad bezel or a plain web window) scaled to fit its container,
 * with rotation and the device's safe-area insets mapped onto env(safe-area-inset-*). `device` null = fill the pane.
 */
export function DeviceFrame({ device, orientation = "portrait", zoom = "fit", html, children, reloadKey, onMessage, colorScheme, title }: { device: Device | null; orientation?: Orientation; zoom?: "fit" | number; html?: string; children?: ReactNode; reloadKey?: number; onMessage?: (m: PreviewMessage) => void; colorScheme?: "light" | "dark"; title?: string }) {
  const box = useRef<HTMLDivElement>(null); const [avail, setAvail] = useState({ w: 0, h: 0 });
  const fit = !!device && zoom === "fit"; // a page that fills the pane, or has a fixed zoom, needs no measuring
  useLayoutEffect(() => {
    const el = box.current; if (!el || !fit) return;
    const measure = () => setAvail({ w: el.clientWidth - 24, h: el.clientHeight - 24 }); measure();
    return afterResize(el, measure);
  }, [fit]);
  const doc = useMemo(() => (html === undefined ? undefined : applySafeArea(colorScheme ? html.replace(/<head[^>]*>/i, (h) => `${h}<meta name="color-scheme" content="${colorScheme}"><style>:root{color-scheme:${colorScheme}}</style>`) : html, device, orientation)), [html, device, orientation, colorScheme]);
  const screen = (content: ReactNode) => content;
  const body = doc !== undefined ? <RunnerFrame html={doc} reloadKey={reloadKey} onMessage={onMessage} colorScheme={colorScheme} title={title} /> : children;
  if (!device) return <div ref={box} className="relative size-full min-h-0" data-testid="device-screen" data-device="responsive">{screen(body)}</div>;

  const size = screenSize(device, orientation); const land = orientation === "landscape";
  const web = device.group === "Web"; const pad = web ? 0 : device.group === "iPad" ? 14 : 11;
  const scale = zoom === "fit" ? fitScale(size, avail, pad) : zoom;
  const radius = web ? 8 : device.radius;
  const cut = device.cutout;
  const notch = (cls: string, style: React.CSSProperties) => <div aria-hidden="true" className={cn("pointer-events-none absolute z-10 bg-black", cls)} style={style} />;
  return (
    <div ref={box} className="relative grid size-full min-h-0 place-items-center overflow-auto p-3" data-testid="device-stage">
      <div style={{ width: (size.w + pad * 2) * scale, height: (size.h + pad * 2) * scale }} className="shrink-0">
        <div style={{ width: size.w + pad * 2, height: size.h + pad * 2, padding: pad, borderRadius: radius ? radius + pad : 12, transform: `scale(${scale})`, transformOrigin: "top left" }} className={cn("relative transition-[width,height] duration-300", web ? "border border-line bg-elevated shadow-lg" : "bg-[#111] shadow-2xl ring-1 ring-black/40")} data-testid="device-frame">
          <div className="relative overflow-hidden bg-white" style={{ width: size.w, height: size.h, borderRadius: radius }} data-testid="device-screen" data-device={device.id} data-size={`${size.w}x${size.h}`} data-orientation={orientation}>
            {cut === "island" && notch("rounded-full", land ? { left: 11, top: "50%", width: 36, height: 124, transform: "translateY(-50%)" } : { top: 11, left: "50%", width: 124, height: 36, transform: "translateX(-50%)" })}
            {cut === "notch" && notch("", land ? { left: 0, top: "50%", width: 32, height: 160, transform: "translateY(-50%)", borderRadius: "0 20px 20px 0" } : { top: 0, left: "50%", width: 160, height: 32, transform: "translateX(-50%)", borderRadius: "0 0 20px 20px" })}
            {cut === "punch" && notch("rounded-full", land ? { left: 12, top: "50%", width: 14, height: 14, transform: "translateY(-50%)" } : { top: 12, left: "50%", width: 14, height: 14, transform: "translateX(-50%)" })}
            {body}
            {!web && cut !== "none" && cut !== "ipad" && notch("rounded-full opacity-60", land ? { bottom: 8, left: "50%", width: 120, height: 5, transform: "translateX(-50%)" } : { bottom: 8, left: "50%", width: 134, height: 5, transform: "translateX(-50%)" })}
          </div>
        </div>
      </div>
    </div>
  );
}
