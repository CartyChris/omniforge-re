/** Read a plugin from an upload or a GitHub repository, to show before installing. Kept out of lib/plugins, which every page loads. */
import { parsePluginBundle, parseRepoRef, readZip, type PluginBundle, type PluginFileInput, type PluginSource } from "@omniforge/core";
import type { PickedFile } from "./analyze";
import { fetchRepoSnapshot } from "./repoSnapshot";

const MAX_UPLOAD = 20_000_000;
const decode = (u8: Uint8Array) => new TextDecoder("utf-8", { fatal: false }).decode(u8);
const textual = (path: string, u8: Uint8Array) => u8.byteLength <= 600_000 && !/\.(?:png|jpe?g|gif|webp|ico|pdf|zip|gz|tgz|woff2?|ttf|otf|mp[34]|wasm|exe|dll|so|dylib|bin)$/i.test(path);

/** Preview a plugin uploaded as a .zip, a folder (webkitdirectory / drag-drop) or loose files. Nothing is installed yet. */
export async function previewUpload(files: (File | PickedFile)[]): Promise<PluginBundle> {
  const entries: PluginFileInput[] = []; let total = 0;
  for (const x of files) {
    const f = x instanceof File ? x : x.file; const path = x instanceof File ? ((f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name) : x.path;
    total += f.size; if (total > MAX_UPLOAD) throw new Error("Plugin uploads are limited to 20 MB.");
    if (/\.zip$/i.test(f.name)) { const z = readZip(new Uint8Array(await f.arrayBuffer()), { maxTotalBytes: MAX_UPLOAD }); for (const e of z.entries) if (textual(e.path, e.data)) entries.push({ path: e.path, text: decode(e.data) }); }
    else if (textual(path, new Uint8Array(0)) && f.size <= 600_000) entries.push({ path, text: await f.text() });
  }
  const name = files.length === 1 ? (files[0] instanceof File ? files[0].name : files[0]!.path).replace(/\.zip$/i, "") : undefined;
  return parsePluginBundle(entries, { kind: "upload" }, { name });
}

/** Download a public GitHub repository through the app's server (SSRF-guarded) and preview it as a plugin; records the commit sha. */
export async function previewGithub(input: string, subdir = "", signal?: AbortSignal): Promise<PluginBundle> {
  const ref = parseRepoRef(input.trim());
  if (ref.host !== "github") throw new Error("Enter a GitHub repository (owner/repo or https://github.com/owner/repo).");
  const snap = await fetchRepoSnapshot(input.trim(), { signal });
  const entries = snap.files.filter((f) => textual(f.path, f.data)).map((f) => ({ path: f.path, text: decode(f.data) }));
  const source: PluginSource = { kind: "github", url: ref.webUrl, ...(snap.ref.ref ?? ref.ref ? { ref: snap.ref.ref ?? ref.ref } : snap.defaultBranch ? { ref: snap.defaultBranch } : {}), ...(snap.sha ? { sha: snap.sha } : {}) };
  return parsePluginBundle(entries, source, { name: ref.repo, subdir: subdir.trim().replace(/^\/+|\/+$/g, "") }); // a /tree/<ref>/<dir> URL is already narrowed by the snapshot
}
