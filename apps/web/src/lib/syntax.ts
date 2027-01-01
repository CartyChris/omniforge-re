/** A real parser for TypeScript and JSX for the project check (lib/projectCheck): esbuild, in the Code Runners' worker. */
import type { ProjectCheckOptions } from "@omniforge/core";

const seen = new Map<string, { code: string; result: { message: string; line?: number } | undefined }>();
let offUntil = 0; // the parser could not be loaded (offline, blocked): the other checks go on without it, and it is tried again later

export const syntaxOf: NonNullable<ProjectCheckOptions["syntax"]> = async (path, code) => {
  const old = seen.get(path); if (old?.code === code) return old.result;
  if (Date.now() < offUntil || typeof Worker === "undefined") return undefined;
  let result: { message: string; line?: number } | undefined;
  try { const { transformTs } = await import("./runtimes"); await transformTs(code, { name: path, loader: /\.[mc]?ts$/.test(path) ? "ts" : /\.tsx$/.test(path) ? "tsx" : "jsx" }); }
  catch (e) { const line = (e as { line?: number }).line; if (line === undefined) { offUntil = Date.now() + 60_000; return undefined; } result = { message: (e as Error).message, line }; }
  if (seen.size > 800) seen.clear();
  seen.set(path, { code, result }); return result;
};
