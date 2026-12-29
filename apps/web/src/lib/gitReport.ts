/** What the Git panel says after a commit: everything the engine left out or did not run, in full. */
export interface CommitResult { ok: boolean; message?: string; sha?: string; /** look like secrets */ excluded?: string[]; refused?: { path: string; reason: string }[]; note?: string }
export interface CommitReport { title: string; left: { path: string; reason: string }[]; note?: string }

export function commitReport(r: CommitResult): CommitReport {
  return {
    title: r.ok ? `Committed ${r.sha?.slice(0, 7) ?? ""}`.trim() : r.message ?? "Commit failed",
    left: [...(r.excluded ?? []).map((path) => ({ path, reason: "it looks like it holds secrets" })), ...(r.refused ?? [])],
    note: r.note,
  };
}
