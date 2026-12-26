/** GitHub / Vercel credentials live only in the vault (Keychain on desktop); these helpers fetch them and run the commits. */
import { github, vercel, type AgentTask } from "@omniforge/core";
import { vault } from "./vault";
import { smartFetch } from "./net";
import { useApp } from "./store";
import { requestApproval } from "./approvals";
import { audit } from "./audit";

export const GH_KEY = "token:github";
export const VC_KEY = "token:vercel";
const fetcher = () => smartFetch(() => useApp.getState().bridge);
export const appFetch = () => fetcher();

export async function ghToken(): Promise<string | undefined> { try { return await vault.get(GH_KEY); } catch { return undefined; } }
export async function vcToken(): Promise<string | undefined> { try { return await vault.get(VC_KEY); } catch { return undefined; } }
export const ghOpts = async () => { const token = await ghToken(); if (!token) throw new Error("Connect GitHub first (Integrations → GitHub)."); return { token, fetch: fetcher() }; };
export const vcOpts = async () => { const token = await vcToken(); if (!token) throw new Error("Connect Vercel first (Integrations → Vercel)."); return { token, teamId: useApp.getState().settings.vercel.teamId, fetch: fetcher() }; };

/** Repositories created here whose first commit then failed: a retry fills them instead of stopping at "name already exists". */
const unfilled = new Map<string, string>();

/** Create a repo and commit files to it — only after the user explicitly approves exactly what will be published. */
export async function publishToGitHub(name: string, files: { path: string; data: Uint8Array | string }[], o: { private?: boolean; description?: string; message?: string; existing?: string } = {}) {
  const gh = await ghOpts();
  const slot = `${name}|${o.private !== false}`; const target = o.existing ?? unfilled.get(slot);
  const ok = await requestApproval({ kind: "publish", title: target ? `Commit to ${target}?` : `Create GitHub repository “${name}”?`, detail: `${files.length} files will be sent to GitHub${o.private === false ? " in a PUBLIC repository" : " in a private repository"}. Secrets are never included, but review licensing first.` });
  if (!ok) throw new Error("Publishing cancelled.");
  let full = target;
  if (!full) { const r = await github.createRepo(gh, name, { private: o.private !== false, description: o.description }); full = r.full_name; unfilled.set(slot, full); }
  const c = await github.commitFiles(gh, full!, files, { message: o.message ?? "Initial commit from OmniForge RE" }).catch((e: Error & { status?: number }) => {
    if (e.status === 404) unfilled.delete(slot); // deleted since, or another account is connected: the next try starts over
    throw o.existing ? e : new Error(`The repository ${full} was created, but the files were not committed: ${e.message}. Publish again to finish it; no second repository is made.`);
  });
  if (!o.existing) unfilled.delete(slot);
  return { repo: full!, url: `https://github.com/${full}`, commit: c };
}

/** Branch + commit + pull request on an existing repository. The base branch is never written to; adds/updates files only (nothing is deleted). */
export async function publishPullRequest(repo: string, files: { path: string; data: Uint8Array | string }[], o: { base: string; branch: string; title: string; body?: string }) {
  const gh = await ghOpts();
  const ok = await requestApproval({ kind: "publish", title: `Open a pull request on ${repo}?`, detail: `${files.length} files will be committed to a NEW branch “${o.branch}” (based on “${o.base}”) and a pull request titled “${o.title}” will be opened. “${o.base}” itself is not modified and no file is deleted. Secrets are never included, but review licensing first.` });
  if (!ok) throw new Error("Pull request cancelled.");
  const r = await github.openPullRequest(gh, repo, { files, branch: o.branch, base: o.base, title: o.title, body: o.body });
  void audit("pull request opened", `${repo}#${r.number} from ${o.branch}`);
  return r;
}

/** Commit to a NEW branch of an existing repository without a pull request. The base branch is never written to. */
export async function publishBranch(repo: string, files: { path: string; data: Uint8Array | string }[], o: { base: string; branch: string; message: string }) {
  const gh = await ghOpts();
  const ok = await requestApproval({ kind: "publish", title: `Push to a new branch of ${repo}?`, detail: `${files.length} files will be committed to a NEW branch “${o.branch}” (based on “${o.base}”). No pull request is opened. “${o.base}” itself is not modified and no file is deleted. Secrets are never included, but review licensing first.` });
  if (!ok) throw new Error("Push cancelled.");
  const r = await github.pushBranch(gh, repo, { files, branch: o.branch, base: o.base, message: o.message });
  void audit("branch pushed", `${repo}:${o.branch} (from ${o.base}, ${files.length} files)`);
  return r;
}

export const taskDone = (t: AgentTask[]) => t.every((x) => ["done", "skipped"].includes(x.status));
export { vercel };
