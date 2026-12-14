import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { ChevronDown, ChevronUp, Download, ExternalLink, FileCode2, FolderOpen, Moon, MonitorSmartphone, RefreshCw, RotateCw, SquareTerminal, Sun, Terminal, Trash2 } from "lucide-react";
import { strToU8, zipSync } from "fflate";
import { detectPreview, langFromPath, pickEntry, runCommandFor, vmPath, type GeneratedFile, type PreviewKind } from "@omniforge/core";
import { RunPanel } from "./RunPanel";
import { useNavigate } from "react-router";
import { queueFiles } from "@/lib/linux";
import { CUSTOM, customDevice, DEVICE_GROUPS, DEVICES, deviceById, RESPONSIVE, type Orientation } from "@/lib/devices";
import { cn } from "@/lib/utils";
import { Badge, Button, Spinner } from "@/components/ui/primitives";
import { Markdown } from "@/components/ui/Markdown";
import { DeviceFrame, openInNewTab, type PreviewMessage } from "./DeviceFrame";
import { DownloadSingleFile, SingleFileIssues, useSingleFilePage } from "./SingleFilePage";

const SandpackPreview = lazy(() => import("@/components/workspace/SandpackPreview"));
export interface ConsoleEntry { id: number; level: string; text: string; at: number }
type Files = GeneratedFile[] | Record<string, string>;
const toList = (f: Files): GeneratedFile[] => (Array.isArray(f) ? f : Object.entries(f).map(([path, content]) => ({ path, content, lang: langFromPath(path) })));
const ZOOMS = ["fit", 0.5, 0.75, 1] as const;
const KIND_LABEL: Record<PreviewKind, string> = { html: "Web page", react: "React", vue: "Vue", svelte: "Svelte", markdown: "Markdown", svg: "SVG", image: "Image", json: "JSON", csv: "CSV", mermaid: "Mermaid", "code-only": "Code", python: "Python", node: "Node.js", "other-runtime": "Program" };

/** Debounce a value (live streaming updates ~300 ms). */
function useDebounced<T>(v: T, ms: number, immediate: boolean): T {
  const [d, setD] = useState(v);
  useEffect(() => { if (immediate) { setD(v); return; } const t = setTimeout(() => setD(v), ms); return () => clearTimeout(t); }, [v, ms, immediate]);
  return d;
}
export function downloadBlob(name: string, data: BlobPart, type: string) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name }); document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}
export function zipFiles(files: Files, name = "preview") { const z = zipSync(Object.fromEntries(toList(files).map((f) => [f.path, strToU8(f.content)])), { level: 6 }); downloadBlob(`${name}.zip`, z as BlobPart, "application/zip"); }

function JsonTree({ v, name, depth = 0 }: { v: unknown; name?: string; depth?: number }) {
  const label = name !== undefined ? <span className="text-accent">{name}: </span> : null;
  if (v === null || typeof v !== "object") return <div className="font-mono text-xs">{label}<span className={typeof v === "string" ? "text-ok" : "text-fg"}>{JSON.stringify(v)}</span></div>;
  const entries = Array.isArray(v) ? v.map((x, i) => [String(i), x] as const) : Object.entries(v as Record<string, unknown>);
  return <details open={depth < 2} className="font-mono text-xs"><summary className="cursor-pointer">{label}<span className="text-muted">{Array.isArray(v) ? `[${entries.length}]` : `{${entries.length}}`}</span></summary><div className="border-l border-line pl-3">{entries.slice(0, 500).map(([k, x]) => <JsonTree key={k} v={x} name={k} depth={depth + 1} />)}</div></details>;
}
function parseCsv(s: string): string[][] {
  const rows: string[][] = []; let row: string[] = []; let cell = ""; let q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (q) { if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; }
    else if (c === '"') q = true; else if (c === ",") { row.push(cell); cell = ""; } else if (c === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; } else if (c !== "\r") cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.slice(0, 1_000);
}
const CodeView = ({ file }: { file: GeneratedFile }) => <pre className="h-full overflow-auto bg-bg p-3 font-mono text-[12px] leading-relaxed text-fg" data-testid="preview-code" aria-label={`Code of ${file.path}`}>{file.content}</pre>;

/**
 * One reusable live preview pane: renders generated files by kind (web page in a device frame, React via Sandpack,
 * Markdown, SVG, JSON, CSV …), with a console, file tabs, device emulation, and open/download actions.
 */
export function LivePreview({ files, streaming = false, name = "preview", runSlot, onOpenWorkspace, onConsoleChange, className, devUrl, actions }: {
  files: Files; streaming?: boolean; name?: string; runSlot?: ReactNode; onOpenWorkspace?: () => void; onConsoleChange?: (entries: ConsoleEntry[]) => void; className?: string; devUrl?: string; actions?: ReactNode;
}) {
  const list = useMemo(() => toList(files), [files]);
  const live = useDebounced(list, 300, !streaming);
  const kind = useMemo(() => detectPreview(live), [live]);
  const [tab, setTab] = useState<string>("__preview");
  const [deviceId, setDeviceId] = useState<string>(() => { try { return localStorage.getItem("omniforge.preview.device") ?? RESPONSIVE; } catch { return RESPONSIVE; } });
  const [custom, setCustom] = useState({ w: 390, h: 844 });
  const [orientation, setOrientation] = useState<Orientation>("portrait");
  const [zoom, setZoom] = useState<(typeof ZOOMS)[number]>("fit");
  const [dark, setDark] = useState<"light" | "dark" | undefined>(undefined);
  const [reload, setReload] = useState(0);
  const [log, setLog] = useState<ConsoleEntry[]>([]); const [consoleOpen, setConsoleOpen] = useState(false);
  const seq = useRef(0); const onCC = useRef(onConsoleChange); onCC.current = onConsoleChange;
  useEffect(() => { onCC.current?.(log); }, [log]);
  useEffect(() => { try { localStorage.setItem("omniforge.preview.device", deviceId); } catch { /* storage blocked */ } }, [deviceId]);
  const device = deviceId === RESPONSIVE ? null : deviceId === CUSTOM ? customDevice(custom.w, custom.h) : deviceById(deviceId) ?? null;
  const runnable = kind === "html" || kind === "svg";
  const nav = useNavigate(); const linuxEntry = useMemo(() => pickEntry(live.map((f) => f.path)), [live]);
  const pageFiles = useMemo(() => live.filter((f) => !f.partial || /\.html?$/.test(f.path) || live.length === 1), [live]);
  // WebAssembly text / TypeScript blocks / fetched .wasm are finalized first (see SingleFilePage); other pages build as before
  const sf = useSingleFilePage(pageFiles, kind === "html");
  const doc = sf.doc;
  // a fresh document clears the console; keep at most 300 lines
  useEffect(() => { setLog([]); }, [doc, reload]);
  const onMessage = useCallback((m: PreviewMessage) => {
    const text = (m.args ?? []).join(" ").slice(0, 4_000);
    setLog((l) => [...l, { id: ++seq.current, level: m.type === "error" ? "error" : m.level ?? "log", text, at: Date.now() }].slice(-300));
    if (m.type === "error" || m.level === "error") setConsoleOpen(true);
  }, []);
  const errors = log.filter((l) => l.level === "error").length;
  const shown = tab === "__preview" ? null : live.find((f) => f.path === tab) ?? null;
  useEffect(() => { if (tab !== "__preview" && !live.some((f) => f.path === tab)) setTab("__preview"); }, [live, tab]);
  const main = live.find((f) => !/\.(?:css|lock)$/.test(f.path)) ?? live[0];

  let body: ReactNode;
  if (shown) body = <CodeView file={shown} />;
  else if (devUrl) body = <iframe title="Dev server preview" src={devUrl} className="size-full bg-white" sandbox="allow-scripts allow-same-origin allow-forms allow-modals" />;
  else if (kind === "html" && sf.waitingFor.length > 0) body = <div className="grid h-full place-items-center p-4 text-center text-xs text-muted" role="status" data-testid="singlefile-waiting">Not run yet: the page loads {sf.waitingFor.join(", ")}, which has to be built with its toolchain. Attach the .wasm above to run it here and inline it into the single-file download.</div>;
  else if (kind === "html" && sf.preparing && doc === undefined) body = <div className="grid h-full place-items-center text-xs text-muted" role="status"><span className="inline-flex items-center gap-2"><Spinner />Preparing the single-file page (assembling WebAssembly, transpiling TypeScript)…</span></div>;
  else if (kind === "html" && doc !== undefined) body = <DeviceFrame device={device} orientation={orientation} zoom={zoom} html={doc} reloadKey={reload} onMessage={onMessage} colorScheme={dark} />;
  else if (kind === "react") body = <DeviceFrame device={device} orientation={orientation} zoom={zoom}><Suspense fallback={<div className="grid h-full place-items-center"><Spinner /></div>}><SandpackPreview key={reload} paths={live.map((f) => f.path)} get={(p) => live.find((f) => f.path === p)?.content} /></Suspense></DeviceFrame>;
  else if (kind === "markdown") body = <div className="h-full overflow-auto p-4 text-sm"><Markdown text={live.find((f) => /\.md$/.test(f.path))?.content ?? ""} /></div>;
  else if (kind === "svg" || kind === "image") { const f = live.find((x) => /\.(?:svg|png|jpe?g|gif|webp)$/.test(x.path))!; const src = /^data:/.test(f.content) ? f.content : `data:image/svg+xml;charset=utf-8,${encodeURIComponent(f.content)}`; body = <div className="grid h-full place-items-center overflow-auto bg-[repeating-conic-gradient(var(--overlay)_0_25%,transparent_0_50%)] bg-[length:16px_16px] p-4"><img src={src} alt={f.path} className="max-h-full max-w-full" /></div>; }
  else if (kind === "json") { const f = live.find((x) => /\.json$/.test(x.path))!; let v: unknown; let bad = false; try { v = JSON.parse(f.content); } catch { bad = true; } body = bad ? <CodeView file={f} /> : <div className="h-full overflow-auto p-3"><JsonTree v={v} /></div>; }
  else if (kind === "csv") { const rows = parseCsv(live.find((x) => /\.csv$/.test(x.path))!.content); body = <div className="h-full overflow-auto"><table className="w-full border-collapse text-xs"><thead className="sticky top-0 bg-elevated"><tr>{rows[0]?.map((h, i) => <th key={i} className="border border-line px-2 py-1 text-left font-semibold">{h}</th>)}</tr></thead><tbody>{rows.slice(1).map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j} className="border border-line px-2 py-1">{c}</td>)}</tr>)}</tbody></table></div>; }
  else if (kind === "python" || kind === "node" || kind === "other-runtime") body = <div className="flex h-full flex-col"><div className="border-b border-line bg-elevated p-3 text-[13px]" data-testid="preview-run-slot">{runSlot ?? <RunPanel files={Object.fromEntries(live.map((f) => [f.path, f.content]))} />}</div><div className="min-h-0 flex-1">{main && <CodeView file={main} />}</div></div>;
  else body = <div className="flex h-full flex-col"><p className="border-b border-line px-3 py-1.5 text-xs text-muted" role="note">{kind === "mermaid" ? "Mermaid diagram — no diagram renderer is bundled, so the source is shown." : kind === "vue" || kind === "svelte" ? `${KIND_LABEL[kind]} components need a build step; open them in the Workspace or download the ZIP.` : "Nothing to run — here is the code."}</p><div className="min-h-0 flex-1">{main && (kind === "mermaid" ? <pre className="mermaid h-full overflow-auto bg-bg p-3 font-mono text-[12px]">{main.content}</pre> : <CodeView file={main} />)}</div></div>;

  return (
    <section className={cn("flex h-full min-h-0 flex-col bg-bg", className)} aria-label="Live preview" data-testid="live-preview" data-kind={kind}>
      <div className="flex flex-wrap items-center gap-1 border-b border-line px-2 py-1.5" role="toolbar" aria-label="Preview controls">
        <Badge tone={streaming ? "info" : "neutral"} dot={streaming}>{streaming ? "Building…" : KIND_LABEL[kind]}</Badge>
        {!streaming && linuxEntry && <Button size="xs" variant="secondary" icon={<SquareTerminal className="size-3.5" />} title={`Copy these files into the free Linux sandbox and run ${linuxEntry}`} onClick={() => { queueFiles(Object.fromEntries(live.map((f) => [f.path, f.content])), runCommandFor(vmPath(linuxEntry)) ?? undefined); nav("/linux"); }}>Run in Linux</Button>}
        {(kind === "html" || kind === "react") && <>
          <label className="sr-only" htmlFor="preview-device">Device</label>
          <span className="inline-flex items-center gap-1"><MonitorSmartphone className="size-3.5 text-muted" aria-hidden="true" />
            <select id="preview-device" aria-label="Device" value={deviceId} onChange={(e) => setDeviceId(e.target.value)} className="h-7 max-w-40 rounded-md border border-line bg-bg px-1.5 text-xs text-fg">
              <option value={RESPONSIVE}>Responsive (fill)</option>
              {DEVICE_GROUPS.map((g) => <optgroup key={g} label={g}>{DEVICES.filter((x) => x.group === g).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</optgroup>)}
              <option value={CUSTOM}>Custom W×H</option>
            </select></span>
          {deviceId === CUSTOM && <span className="inline-flex items-center gap-0.5 text-xs"><input aria-label="Custom width" type="number" min={120} max={4000} value={custom.w} onChange={(e) => setCustom((c) => ({ ...c, w: Number(e.target.value) || 120 }))} className="h-7 w-14 rounded-md border border-line bg-bg px-1 text-fg" />×<input aria-label="Custom height" type="number" min={120} max={4000} value={custom.h} onChange={(e) => setCustom((c) => ({ ...c, h: Number(e.target.value) || 120 }))} className="h-7 w-14 rounded-md border border-line bg-bg px-1 text-fg" /></span>}
          <Button size="icon-sm" variant="ghost" aria-label="Rotate" title="Rotate" disabled={!device} onClick={() => setOrientation((o) => (o === "portrait" ? "landscape" : "portrait"))}><RotateCw className="size-3.5" /></Button>
          <select aria-label="Zoom" value={String(zoom)} disabled={!device} onChange={(e) => setZoom(e.target.value === "fit" ? "fit" : (Number(e.target.value) as (typeof ZOOMS)[number]))} className="h-7 rounded-md border border-line bg-bg px-1 text-xs text-fg">{ZOOMS.map((z) => <option key={z} value={String(z)}>{z === "fit" ? "Fit" : `${z * 100}%`}</option>)}</select>
        </>}
        <Button size="icon-sm" variant="ghost" aria-label="Reload preview" title="Reload" onClick={() => setReload((n) => n + 1)}><RefreshCw className="size-3.5" /></Button>
        {kind === "html" && <Button size="icon-sm" variant="ghost" aria-label={dark === "dark" ? "Preview in light mode" : "Preview in dark mode"} aria-pressed={dark === "dark"} title="Light / dark" onClick={() => setDark((d) => (d === "dark" ? "light" : "dark"))}>{dark === "dark" ? <Sun className="size-3.5" /> : <Moon className="size-3.5" />}</Button>}
        <span className="ml-auto inline-flex items-center gap-1">
          {actions}
          {onOpenWorkspace && <Button size="icon-sm" variant="ghost" aria-label="Open in Workspace" title="Open in Workspace" onClick={onOpenWorkspace}><FolderOpen className="size-3.5" /></Button>}
          {kind === "html" && <DownloadSingleFile sf={sf} name={name} onError={(m) => toast.error(m)} />}
          {doc !== undefined && <Button size="icon-sm" variant="ghost" aria-label="Open in new tab" title="Open in a new tab (sandboxed)" onClick={() => { if (!openInNewTab(doc)) toast.error("The browser blocked the new tab"); }}><ExternalLink className="size-3.5" /></Button>}
          <Button size="icon-sm" variant="ghost" aria-label="Download ZIP" title="Download all files as a ZIP" disabled={!live.length} onClick={() => zipFiles(live, name)}><Download className="size-3.5" /></Button>
        </span>
      </div>
      {live.length > 0 && <div role="tablist" aria-label="Files" className="flex gap-0.5 overflow-x-auto border-b border-line px-1.5 py-1 text-xs">
        <button role="tab" aria-selected={tab === "__preview"} onClick={() => setTab("__preview")} className={cn("shrink-0 rounded px-2 py-0.5", tab === "__preview" ? "bg-overlay text-fg" : "text-muted hover:text-fg")}>Preview</button>
        {live.map((f) => <button key={f.path} role="tab" aria-selected={tab === f.path} onClick={() => setTab(f.path)} className={cn("inline-flex shrink-0 items-center gap-1 rounded px-2 py-0.5 font-mono", tab === f.path ? "bg-overlay text-fg" : "text-muted hover:text-fg")}><FileCode2 className="size-3" aria-hidden="true" />{f.path}{f.partial && <span className="size-1.5 animate-pulse rounded-full bg-accent" aria-label="still writing" />}</button>)}
      </div>}
      {kind === "html" && !streaming && !shown && <SingleFileIssues sf={sf} onError={(m) => toast.error(m)} />}
      <div className="relative min-h-0 flex-1" data-testid="preview-body">
        {body}
        {streaming && <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 h-1 overflow-hidden" data-testid="preview-building"><div className="skeleton h-full w-full !rounded-none !bg-accent/20" /></div>}
        {streaming && !live.length && <div className="absolute inset-0 grid place-items-center"><div className="w-2/3 space-y-2"><div className="skeleton h-6" /><div className="skeleton h-24" /><div className="skeleton h-6 w-1/2" /><p className="text-center text-xs text-muted">Building the preview…</p></div></div>}
      </div>
      {(kind === "html" || log.length > 0) && <div className="border-t border-line" data-testid="preview-console">
        <div className="flex items-center gap-2 px-2 py-1 text-xs">
          <button className="inline-flex items-center gap-1 text-muted hover:text-fg" aria-expanded={consoleOpen} onClick={() => setConsoleOpen((o) => !o)}><Terminal className="size-3.5" aria-hidden="true" />Console{log.length > 0 && <span> ({log.length})</span>}{errors > 0 && <Badge tone="bad">{errors} error{errors > 1 ? "s" : ""}</Badge>}{consoleOpen ? <ChevronDown className="size-3.5" /> : <ChevronUp className="size-3.5" />}</button>
          {consoleOpen && log.length > 0 && <Button size="icon-sm" variant="ghost" className="ml-auto" aria-label="Clear console" onClick={() => setLog([])}><Trash2 className="size-3.5" /></Button>}
        </div>
        {consoleOpen && <ol className="max-h-40 overflow-y-auto border-t border-line bg-bg px-2 py-1 font-mono text-[11px]" aria-label="Console output" data-testid="preview-console-log">
          {log.length === 0 && <li className="text-muted">No output yet. console.log and errors from the preview appear here.</li>}
          {log.map((l) => <li key={l.id} className={cn("whitespace-pre-wrap break-words border-b border-line/50 py-0.5", l.level === "error" ? "text-bad" : l.level === "warn" ? "text-warn" : "text-fg")}>{l.text}</li>)}
        </ol>}
      </div>}
    </section>
  );
}
