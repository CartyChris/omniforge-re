import { useEffect, useMemo, useState } from "react";
import { FileDown, Paperclip, TriangleAlert } from "lucide-react";
import { buildHtmlDocument, formatIssue, needsFinalize, scanSingleFile, type GeneratedFile } from "@omniforge/core";
import { finalizePage, htmlEntry, singleFileDocument, type SingleFilePage } from "@/lib/singlefile";
import { Button } from "@/components/ui/primitives";

const isWasm = (b: Uint8Array) => b.length >= 8 && b[0] === 0 && b[1] === 0x61 && b[2] === 0x73 && b[3] === 0x6d;

/**
 * The Live Preview's document for a web page. Pages with WebAssembly text, TypeScript blocks or fetched .wasm files are finalized
 * first (WAT assembled with wabt, TypeScript transpiled with esbuild, .wasm inlined — loaded only when such a page shows up);
 * every other page is built synchronously exactly as before.
 */
export function useSingleFilePage(files: GeneratedFile[], enabled: boolean) {
  const [attachments, setAttachments] = useState<Record<string, Uint8Array>>({});
  const [state, setState] = useState<{ files: GeneratedFile[]; att: Record<string, Uint8Array>; page: SingleFilePage | null; failure?: string } | null>(null);
  const needs = useMemo(() => {
    if (!enabled) return false;
    const page = htmlEntry(files); if (!page) return false;
    return needsFinalize(scanSingleFile(page.content, { path: page.path, files: Object.fromEntries(files.map((f) => [f.path, f.content])) }));
  }, [files, enabled]);
  useEffect(() => {
    if (!needs) return;
    let stale = false;
    finalizePage(files, attachments)
      .then((page) => { if (!stale) setState({ files, att: attachments, page }); })
      .catch((e) => { if (!stale) setState({ files, att: attachments, page: null, failure: (e as Error).message }); });
    return () => { stale = true; };
  }, [files, attachments, needs]);
  // keep the last finalized document while a newer one is prepared (no flicker while streaming)
  const doc = useMemo(() => {
    if (!enabled) return undefined;
    if (!needs) return buildHtmlDocument(files);
    // a page whose .wasm is missing can only fail: hold it back until the file is attached (the banner says so)
    if (state?.page?.result?.errors.some((e) => e.missing)) return undefined;
    return state?.page ? singleFileDocument(state.files, state.page) : undefined;
  }, [enabled, needs, files, state]);
  const current = !!state && state.files === files && state.att === attachments;
  const download = () => (needs ? (state?.page ? singleFileDocument(state.files, state.page, { consoleBridge: false }) : undefined) : buildHtmlDocument(files, undefined, { consoleBridge: false }));
  const attach = (name: string, bytes: Uint8Array): string | null => {
    if (!isWasm(bytes)) return `${name} is not a WebAssembly module (it does not start with \\0asm).`;
    const missing = state?.page?.result?.errors.filter((e) => e.missing).map((e) => e.missing!) ?? [];
    const target = missing.find((m) => m.split("/").pop() === name) ?? (missing.length === 1 ? missing[0]! : name);
    setAttachments((a) => ({ ...a, [target]: bytes }));
    return null;
  };
  const waitingFor = needs ? state?.page?.result?.errors.filter((e) => e.missing).map((e) => e.missing!) ?? [] : [];
  return { doc, needs, waitingFor, preparing: needs && !current, page: needs ? state?.page ?? null : null, failure: needs ? state?.failure : undefined, download, attach, attached: Object.keys(attachments) };
}

/** Problems the finalizer found (with page line numbers), and the "Attach .wasm" step for modules that must be built elsewhere. */
export function SingleFileIssues({ sf, onError }: { sf: ReturnType<typeof useSingleFilePage>; onError: (msg: string) => void }) {
  const errors = sf.page?.result?.errors ?? [];
  const missing = errors.filter((e) => e.missing);
  if (!sf.failure && !errors.length) return null;
  return (
    <div role="alert" className="space-y-1 border-b border-line bg-warn/10 px-3 py-2 text-xs" data-testid="singlefile-issues">
      <p className="flex items-center gap-1.5 font-medium"><TriangleAlert className="size-3.5 text-warn" aria-hidden="true" />{sf.failure ? `Could not prepare this single-file page: ${sf.failure}` : `This page needs attention before it runs as one file (${errors.length} issue${errors.length > 1 ? "s" : ""}):`}</p>
      {errors.length > 0 && <ul className="space-y-0.5 font-mono text-[11px]">{errors.map((e, i) => <li key={i}>{formatIssue(e)}</li>)}</ul>}
      {missing.length > 0 && <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-line bg-bg px-2 py-1 font-medium hover:bg-elevated">
        <Paperclip className="size-3.5" aria-hidden="true" />Attach .wasm
        <input type="file" accept=".wasm,application/wasm" hidden aria-label="Attach .wasm" onChange={async (e) => {
          const f = e.target.files?.[0]; e.target.value = ""; if (!f) return;
          const err = sf.attach(f.name, new Uint8Array(await f.arrayBuffer())); if (err) onError(err);
        }} />
      </label>}
      {missing.length > 0 && <p className="text-muted">The browser cannot compile Rust, Zig or C: build the module with its toolchain (the README says how), then attach the .wasm — it is inlined into the page and the single-file download.</p>}
    </div>
  );
}

export function DownloadSingleFile({ sf, name, onError }: { sf: ReturnType<typeof useSingleFilePage>; name: string; onError: (msg: string) => void }) {
  return <Button size="icon-sm" variant="ghost" aria-label="Download single file" title="Download one self-contained HTML file (WebAssembly and TypeScript inlined)" disabled={sf.preparing && !sf.doc} onClick={() => {
    const html = sf.download(); if (!html) { onError("The page is still being prepared."); return; }
    const url = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: `${name}.html` }); document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1_000);
  }}><FileDown className="size-3.5" /></Button>;
}
