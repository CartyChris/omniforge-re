import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export const cn = (...i: ClassValue[]) => twMerge(clsx(i));
export const fmtBytes = (n?: number) => (n === undefined ? "—" : n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${(n / 1024).toFixed(1)} KB` : n < 1024 ** 3 ? `${(n / 1024 ** 2).toFixed(1)} MB` : `${(n / 1024 ** 3).toFixed(2)} GB`);
export const fmtNum = (n: number) => new Intl.NumberFormat("en").format(n);
export const pct = (x: number) => `${Math.round(x * 100)}%`;
export function ago(iso?: string | number) {
  if (!iso) return "never";
  const s = Math.max(1, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}
export const hostOf = (u: string) => { try { return new URL(u).host; } catch { return u; } };
export const pathOf = (u: string) => { try { const x = new URL(u); return (x.pathname || "/") + x.search; } catch { return u; } };
export function download(name: string, data: Blob | Uint8Array | string, type = "application/octet-stream") {
  const blob = data instanceof Blob ? data : new Blob([data as BlobPart], { type });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
/** A page's code file failed to load (deleted by a newer deploy, or offline). Each browser words it differently; the CSS one is the bundler's. */
export const isChunkLoadError = (e: unknown) => /dynamically imported module|Importing a module script failed|Unable to preload CSS|not a valid JavaScript MIME type/i.test(e instanceof Error ? e.message : String(e));
/** Where a feature's spec goes in the workspace. Never an existing file with other content: two sites can have the same feature, and the user may have edited the first spec. */
export function specPath(name: string, body: string, files: Record<string, string>): string {
  const slug = name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "") || "feature";
  for (let n = 1; ; n++) { const p = `features/${slug}${n > 1 ? `-${n}` : ""}.md`; if (!Object.hasOwn(files, p) || files[p] === body) return p; }
}
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Debounce with a working flush(): runs the pending call immediately (used before switching projects / closing the tab). */
export function debounce<T extends (...a: any[]) => void>(fn: T, ms: number) {
  let t: ReturnType<typeof setTimeout> | undefined; let pending: Parameters<T> | null = null;
  const d = ((...a: Parameters<T>) => { pending = a; clearTimeout(t); t = setTimeout(() => { const p = pending; pending = null; if (p) fn(...p); }, ms); }) as T & { flush(): void };
  d.flush = () => { clearTimeout(t); const p = pending; pending = null; if (p) fn(...p); };
  return d;
}
