/** React glue for the guided workflow (pure logic lives in @omniforge/core util/workflow.ts). */
import { useEffect, useMemo, useState } from "react";
import { buildActivity, deriveQuickStart, isShipAction, type Investigation } from "@omniforge/core";
import { readAudit, subscribeAudit, type AuditEntry } from "./audit";
import { ls } from "./storage";
import { useApp } from "./store";

const FEATURES_KEY = "omniforge.workflow.featuresOpened";
const HIDDEN_KEY = "omniforge.quickStart.hidden";
const subs = new Set<() => void>();

/** Recorded when an investigation's Features tab is actually opened (a fact, not a manual tick). */
export function markFeaturesOpened() { if (!ls.get(FEATURES_KEY, false)) { ls.set(FEATURES_KEY, true); subs.forEach((f) => f()); } }

/** Dismiss / bring back the Dashboard quick-start (remembered on this device). */
export function setQuickStartHidden(v: boolean) { ls.set(HIDDEN_KEY, v); subs.forEach((f) => f()); }
export function useQuickStartHidden() {
  const [v, setV] = useState(() => ls.get(HIDDEN_KEY, false));
  useEffect(() => { const f = () => setV(ls.get(HIDDEN_KEY, false)); subs.add(f); return () => { subs.delete(f); }; }, []);
  return v;
}

export function useAuditLog(): AuditEntry[] {
  const [list, setList] = useState<AuditEntry[]>([]);
  useEffect(() => { let alive = true; const load = () => void readAudit().then((l) => alive && setList(l.slice())); load(); const un = subscribeAudit(load); return () => { alive = false; un(); }; }, []);
  return list;
}

function useFeaturesOpened() {
  const [v, setV] = useState(() => ls.get(FEATURES_KEY, false));
  useEffect(() => { const f = () => setV(ls.get(FEATURES_KEY, false)); subs.add(f); return () => { subs.delete(f); }; }, []);
  return v;
}

export function useQuickStart() {
  const { project, models, providers } = useApp();
  const audit = useAuditLog(); const featuresOpened = useFeaturesOpened();
  return useMemo(() => deriveQuickStart({
    models: models.length, providers: providers.length,
    investigations: (project?.investigations ?? []) as unknown as Investigation[],
    featuresOpened,
    aiChats: (project?.conversations ?? []).filter((c) => String((c as { id?: string }).id ?? "").startsWith("aichat:")).length,
    workspaceFiles: Object.keys(project?.workspace.files ?? {}).length,
    deployments: project?.deployments.length ?? 0,
    exported: audit.some((e) => isShipAction(e.action)),
  }), [project, models.length, providers.length, audit, featuresOpened]);
}

/** Last `limit` events: the audit trail plus finished analyses (persisted on the investigation) and live jobs not yet saved. */
export function useActivity(limit = 15) {
  const { project, jobs } = useApp();
  const audit = useAuditLog();
  return useMemo(() => {
    const invs = (project?.investigations ?? []) as unknown as Investigation[];
    const ids = new Set(invs.map((i) => i.id));
    const done = [
      ...invs.filter((i) => i.finishedAt).map((i) => ({ id: i.id, label: i.name, status: i.status, endedAt: Date.parse(i.finishedAt!), investigationId: i.id })),
      ...Object.values(jobs).filter((j) => !j.investigationId || !ids.has(j.investigationId)),
    ];
    return buildActivity(audit, done, limit);
  }, [project, jobs, audit, limit]);
}
