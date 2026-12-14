/**
 * Storage pressure. Checks how full this site's browser storage is (every minute, and soon after big saves) and warns at
 * 80%, 90% and 95%, so there is time to export before anything fails. Also asks the browser to keep the data
 * (persistent storage), so it isn't cleared to make room for other sites.
 */
import { create } from "zustand";
import { usageLevel, type UsageLevel } from "@omniforge/core";
import { onStorageProblem, storageProblem, type StorageProblem } from "./storage";

export interface QuotaState {
  usage?: number;
  quota?: number;
  level: UsageLevel;
  persisted: boolean | null;
  problem: StorageProblem | null;
  checkedAt?: number;
  /** the level the user dismissed (the banner returns when it gets worse) */
  dismissed: UsageLevel["level"] | null;
  problemDismissedAt?: number;
}

export const useQuota = create<QuotaState>(() => ({ level: { level: "ok", ratio: 0, threshold: 0 }, persisted: null, problem: storageProblem(), dismissed: null }));

const RANK: Record<UsageLevel["level"], number> = { ok: 0, high: 1, critical: 2, full: 3 };
export const worse = (a: UsageLevel["level"], b: UsageLevel["level"] | null) => RANK[a] > (b ? RANK[b] : 0);

export async function checkQuota(): Promise<QuotaState> {
  let usage: number | undefined; let quota: number | undefined;
  try { const e = await navigator.storage?.estimate?.(); usage = e?.usage; quota = e?.quota; } catch { /* not supported */ }
  let persisted: boolean | null = null;
  try { persisted = (await navigator.storage?.persisted?.()) ?? null; } catch { /* not supported */ }
  useQuota.setState({ usage, quota, level: usageLevel(usage, quota), persisted, checkedAt: Date.now() });
  return useQuota.getState();
}

/** Ask the browser to keep this site's data (it may decide without asking the user). */
export async function requestPersistence(): Promise<boolean> {
  try { const ok = (await navigator.storage?.persist?.()) ?? false; useQuota.setState({ persisted: ok }); return ok; } catch { return false; }
}

let started = false;
export function startQuotaMonitor() {
  if (started || typeof window === "undefined") return; started = true;
  onStorageProblem((p) => { useQuota.setState({ problem: p }); void checkQuota(); });
  void checkQuota().then((s) => { if (s.persisted === false) void requestPersistence(); });
  setInterval(() => void checkQuota(), 60_000);
}

/** Bytes as "12.3 MB". */
export const bytes = (n?: number) => (n === undefined ? "?" : n >= 1e9 ? `${(n / 1e9).toFixed(2)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);
