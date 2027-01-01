/** The AI Chat orchestrator's side effects, done with the app's own pipelines: the same jobs, workers and approvals as the UI. */
import { analysisGroups, buildRebuildPlan, issueLine, parseRepoRef, projectCheckSummary, REBUILD_MODES, stackById, type Investigation, type ReaHost } from "@omniforge/core";
import { useApp } from "./store";
import { analyzeFiles, analyzeWebsites, type PickedFile } from "./analyze";
import { fetchRepoSnapshot } from "./repoSnapshot";
import { requestApproval } from "./approvals";
import { runPlan } from "./ai";
import { teamsHost } from "./teams";
import { projectFS } from "./ai";
import { usePacks } from "./packs";
import { checkFiles } from "./projectCheck";
import { syntaxOf } from "./syntax";
import { specialistFetch } from "./specialists";
import { hasRemoteConsent } from "./runtimes/godbolt";

const investigations = () => (useApp.getState().project?.investigations ?? []) as unknown as Investigation[];

/** Resolve when a background analysis job finishes (its investigation), reject on error/cancel; aborting cancels the job. */
export function waitForJob(jobId: string, signal?: AbortSignal): Promise<Investigation> {
  return new Promise((resolve, reject) => {
    let unsub = () => {};
    const onAbort = () => { unsub(); useApp.getState().jobs[jobId]?.abort?.abort(); reject(new DOMException("Aborted", "AbortError")); };
    const check = () => {
      const j = useApp.getState().jobs[jobId]; if (!j || j.status === "running") return false;
      unsub(); signal?.removeEventListener("abort", onAbort);
      if (j.status === "done") { const inv = investigations().find((i) => i.id === j.investigationId); if (inv) resolve(inv); else reject(new Error("The analysis finished without a result.")); }
      else reject(new Error(j.error ?? `Analysis ${j.status}`));
      return true;
    };
    if (signal?.aborted) return onAbort();
    if (check()) return;
    unsub = useApp.subscribe(() => void check());
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

const localOnly = () => useApp.getState().settings.localOnly;

export function chatHost(attached: PickedFile[]): ReaHost {
  return {
    teams: teamsHost(),
    localOnly,
    projectName: () => useApp.getState().project?.name,
    // Code Runners: the same engines as the Code Runners page (loaded on first use); Compiler Explorer only with the user's opt-in
    codeRunner: {
      remoteAllowed: hasRemoteConsent,
      async run(r) { const { runCode } = await import("./runtimes"); return runCode(r.language, r.files, { entry: r.entry, stdin: r.stdin, timeoutMs: r.timeoutMs, signal: r.signal }); },
    },
    packs: {
      async list() { await usePacks.getState().load(); return usePacks.getState().packs; },
      async add(repo, o) { if (localOnly()) throw new Error("Local-only mode is on: reference packs are downloaded from GitHub."); return usePacks.getState().add(repo, { signal: o.signal }); },
    },
    workspace: () => projectFS(),
    syntax: syntaxOf,
    // new files only (api_spec picks a free path), so it is not asked about, like the files an answer delivers
    async saveFile(path, content) { const fs = projectFS(); fs.write(path, content); await fs.flush(); },
    osvFetch: () => (localOnly() ? undefined : specialistFetch()),
    investigations,
    attachments: () => attached.map((f) => ({ name: f.path, bytes: f.file.size })),
    async analyzeUrl(url, o) { return waitForJob(await analyzeWebsites([url], { maxPages: o.maxPages }), o.signal); },
    async analyzeRepo(url, o) {
      const ref = parseRepoRef(url);
      const snap = await fetchRepoSnapshot(url, { signal: o.signal });
      if (!snap.files.length) throw new Error(`No files could be downloaded from ${ref.owner}/${ref.repo}.`);
      const picked: PickedFile[] = snap.files.map((f) => ({ path: f.path, file: new File([f.data as BlobPart], f.path.split("/").pop() || "file") }));
      return waitForJob(await analyzeFiles(picked, `${ref.owner}/${ref.repo}`), o.signal);
    },
    async analyzeAttachments(o) {
      if (!attached.length) throw new Error("No files are attached to this conversation.");
      const done: Investigation[] = [], failed: string[] = [];
      for (const g of analysisGroups(attached)) {
        const name = g.length === 1 ? g[0]!.path : `${g.length} attached files`;
        try { done.push(await waitForJob(await analyzeFiles(g, name), o.signal)); } catch (e) { if ((e as Error).name === "AbortError") throw e; failed.push(`${name}: ${(e as Error).message}`); }
      }
      if (failed.length) throw new Error(`${failed.join("; ")}${done.length ? `. The other attachments were analysed: ${done.map((i) => i.id).join(", ")}` : ""}`);
      return done;
    },
    async rebuild(o) {
      const inv = investigations().find((i) => i.id === o.investigationId); if (!inv) throw new Error("Investigation not found.");
      const tasks = buildRebuildPlan({ inv, mode: o.mode, stackId: o.stackId, featureIds: o.featureIds, improvements: o.improvements });
      const mode = REBUILD_MODES.find((m) => m.id === o.mode)!; const stack = stackById(o.stackId);
      const okd = await requestApproval({ kind: "write", title: `Rebuild “${inv.name}” with AI agents?`, detail: `${mode.label} in ${stack.label}: ${tasks.length} agent tasks write files into this project's Code Workspace using your connected models (this uses provider credits). Nothing is deployed.` });
      if (!okd) return "The user declined the rebuild. Nothing was built.";
      const res = await runPlan(tasks, { onUpdate: () => {}, signal: o.signal });
      const files = [...new Set(res.flatMap((t) => t.files ?? []))];
      const failed = res.filter((t) => t.status !== "done");
      const notRun = [...new Set(res.flatMap((t) => t.tests ?? []).filter((c) => c.skipped).map((c) => c.name.replace(/^run:/, "")))];
      const check = await checkFiles(useApp.getState().project?.workspace.files ?? {}, files).catch(() => null);
      return `Rebuild finished: ${res.length - failed.length}/${res.length} tasks done${failed.length ? ` (not done: ${failed.map((t) => `${t.objective.slice(0, 60)} — ${t.status}`).join("; ")})` : ""}. ${files.length} file(s) written to the Code Workspace: ${files.slice(0, 40).join(", ")}${files.length > 40 ? ", …" : ""}.${check ? ` Project check: ${projectCheckSummary(check)}.${check.errors ? ` ${check.issues.filter((i) => i.severity === "error").slice(0, 12).map(issueLine).join("; ")}.` : ""}` : ""}${notRun.length ? ` Not run, because commands need the Mac app: ${notRun.join(", ")}.` : ""}`;
    },
  };
}
