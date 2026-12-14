/**
 * Single-file pages in the app: the core finalizer (packages/core/src/preview/singlefile.ts) with the browser's tools, loaded only
 * when a page needs them — wabt (~1 MB) for <script type="text/wat"> blocks, the esbuild worker for TypeScript blocks.
 */
import {
  applyFinalized, buildHtmlDocument, finalizeSingleFile, needsFinalize, scanSingleFile, watToWasm,
  type FinalizeResult, type GeneratedFile, type SingleFileScan, type SingleFileTools,
} from "@omniforge/core";

type Transform = (code: string, o: { loader: "ts"; target: "es2022"; sourcefile: string }) => Promise<{ code: string }>;
/** An esbuild `transform` (Node or browser) as the finalizer's transpiler: its errors become { line, column } (1-based). */
export function esbuildTranspiler(transform: Transform): NonNullable<SingleFileTools["transpileTs"]> {
  return async (code, o) => {
    try { return (await transform(code, { loader: "ts", target: "es2022", sourcefile: o.name })).code; }
    catch (e) {
      const m = (e as { errors?: { text: string; location?: { line: number; column: number } | null }[] }).errors?.[0];
      if (!m) throw e;
      throw Object.assign(new Error(m.text), { line: m.location?.line, column: m.location ? m.location.column + 1 : undefined });
    }
  };
}

/** The browser's tools, each loaded on first use. */
export const browserTools: SingleFileTools = {
  assembleWat: async (text, name) => { const { loadWabt } = await import("./binary"); return watToWasm(await loadWabt(), text, name); },
  transpileTs: async (code, o) => { const { transformTs } = await import("./runtimes"); return transformTs(code, { name: o.name }); },
};

/** The HTML page a set of files previews (the same choice buildHtmlDocument makes). */
export function htmlEntry(files: GeneratedFile[]): GeneratedFile | undefined {
  return files.find((f) => /(?:^|\/)index\.html?$/i.test(f.path)) ?? files.find((f) => /\.html?$/i.test(f.path));
}

export interface SingleFilePage { entry: string; scan: SingleFileScan; result: FinalizeResult | null }
const norm = (p: string) => p.replace(/^\.?\//, "");

/** Scan (sync) and, when the page needs it, finalize it. null result = nothing to do. */
export async function finalizePage(files: GeneratedFile[], attachments: Record<string, Uint8Array> = {}, tools: SingleFileTools = browserTools): Promise<SingleFilePage | null> {
  const page = htmlEntry(files); if (!page) return null;
  const entry = norm(page.path); const map = Object.fromEntries(files.map((f) => [norm(f.path), f.content]));
  const scan = scanSingleFile(page.content, { path: entry, files: map, attachments });
  if (!needsFinalize(scan)) return { entry, scan, result: null };
  const result = await finalizeSingleFile(page.content, { path: entry, files: map, attachments, tools });
  return { entry, scan, result };
}

/** The document to preview (console bridge on) or to download as one self-contained file (bridge off). */
export function singleFileDocument(files: GeneratedFile[], page: SingleFilePage | null, o: { consoleBridge?: boolean } = {}): string {
  const list = page?.result ? applyFinalized(files.map((f) => ({ ...f, path: norm(f.path) })), page.entry, page.result) : files;
  return buildHtmlDocument(list, page?.entry, o);
}
