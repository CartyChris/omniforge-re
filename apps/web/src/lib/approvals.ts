import { create } from "zustand";
import { audit } from "./audit";

export interface ApprovalRequest { id: string; title: string; detail: string; kind: "command" | "install" | "launch" | "write" | "deploy" | "publish" | "other"; command?: string; danger?: boolean; resolve: (ok: boolean) => void }
interface S { queue: ApprovalRequest[]; push(r: Omit<ApprovalRequest, "id" | "resolve">, signal?: AbortSignal): Promise<boolean>; settle(id: string, ok: boolean): void }

/** Anything that executes code, installs, deploys or publishes must pass through here — nothing runs silently. */
export const useApprovals = create<S>((set, get) => ({
  queue: [],
  push(r, signal) {
    if (signal?.aborted) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      const id = Math.random().toString(36).slice(2); const withdraw = () => get().settle(id, false);
      signal?.addEventListener("abort", withdraw, { once: true });
      set((s) => ({ queue: [...s.queue, { ...r, id, resolve: (ok) => { signal?.removeEventListener("abort", withdraw); resolve(ok); } }] }));
    });
  },
  settle(id, ok) { const r = get().queue.find((q) => q.id === id); if (r) void audit(ok ? "approved" : "denied", `${r.kind}: ${r.title}${r.command ? ` — ${r.command}` : ""}`); r?.resolve(ok); set((s) => ({ queue: s.queue.filter((q) => q.id !== id) })); },
}));
/** With a signal, a request whose run was stopped is withdrawn as "no": it neither waits for ever nor can be allowed later. */
export const requestApproval = (r: Omit<ApprovalRequest, "id" | "resolve">, signal?: AbortSignal) => useApprovals.getState().push(r, signal);
