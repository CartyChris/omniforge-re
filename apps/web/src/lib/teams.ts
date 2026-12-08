/** Agent Teams state: saved teams (with their agents) and the live run, wired to the app's providers, workspace and approvals. */
import { create } from "zustand";
import { defaultPlan, juiceTool, newAgentSpec, previewTools, securityTools, startTeamRun, TEAM_TEMPLATES, teamFromTemplate, uid, type AgentSpec, type TeamController, type TeamRunState, type TeamSpec, type TeamTask, type TeamsHost } from "@omniforge/core";
import { useApp } from "./store";
import { bridgeRunner, loadProviders, projectFS } from "./ai";
import { requestApproval } from "./approvals";
import { qaPreviewHost } from "./qaPreview";
import { jevJudge, juiceGenerate, specialistFetch, useSpecialists } from "./specialists";

const LS = "omniforge:teams";
const ORCH_TEAM = "orchestrator";
function load(): TeamSpec[] { try { const v = JSON.parse(localStorage.getItem(LS) ?? "null"); if (Array.isArray(v) && v.length) return v; } catch { /* fall through */ } return [teamFromTemplate("fullstack")]; }

interface S {
  teams: TeamSpec[]; selected: string; run?: TeamRunState; ctl?: TeamController;
  select(id: string): void; save(t: TeamSpec): void; remove(id: string): void; addFromTemplate(id: string): void;
  launch(o: { team: TeamSpec; goal: string; tasks?: TeamTask[]; maxTokens?: number; rootId?: string; signal?: AbortSignal; onUpdate?: (s: TeamRunState) => void }): Promise<TeamRunState>;
}
const persist = (teams: TeamSpec[]) => { try { localStorage.setItem(LS, JSON.stringify(teams)); } catch { /* storage unavailable */ } };

export const useTeams = create<S>((set, get) => ({
  teams: load(), selected: load()[0]!.id,
  select: (id) => set({ selected: id }),
  save(t) { const teams = get().teams.some((x) => x.id === t.id) ? get().teams.map((x) => (x.id === t.id ? t : x)) : [...get().teams, t]; persist(teams); set({ teams }); },
  remove(id) { const teams = get().teams.filter((x) => x.id !== id); persist(teams); set({ teams, selected: teams[0]?.id ?? "" }); },
  addFromTemplate(id) { const t = teamFromTemplate(id); get().save(t); set({ selected: t.id }); },
  async launch(o) {
    if (get().run?.status === "running") throw new Error("A team is already running. Stop it first.");
    const { providers } = await loadProviders();
    const st = useApp.getState();
    const fs = projectFS();
    const local = st.settings.localOnly;
    const judge = await jevJudge();
    const ctl = startTeamRun({
      team: o.team, goal: o.goal, tasks: o.tasks ?? defaultPlan(o.team, o.goal), fs, models: st.models,
      providerFor: (m) => providers.find((p) => p.id === m.provider),
      prefs: { privacy: local ? "local-only" : "any", optimise: st.settings.optimise, assignments: st.settings.assignments },
      runner: o.rootId ? bridgeRunner(o.rootId) : undefined, // commands need a desktop-approved folder; otherwise run_command says so
      approve: (cmd, x) => requestApproval({ kind: "command", title: `${x.agent.name} wants to run a command`, detail: x.risk ? `Jev rates it ${x.risk.risk} (${x.risk.detail}).` : "An agent wants to run this command in your project folder.", command: cmd, danger: x.risk?.risk !== "safe" }),
      hostTools: {
        ...previewTools(qaPreviewHost),
        ...securityTools({ osvFetch: local ? undefined : specialistFetch(), osvUnavailable: local ? "Local-only mode is on (OSV.dev is a network service)" : undefined, projectName: st.project?.name }),
        ...juiceTool({ generate: (prompt, x) => juiceGenerate(prompt, { signal: x.signal, onProgress: x.onProgress }) }),
      },
      judge, gateThreshold: useSpecialists.getState().jev.threshold,
      budget: { maxTokens: o.maxTokens }, signal: o.signal,
      onUpdate: (s) => { set({ run: { ...s } }); o.onUpdate?.(s); },
    });
    set({ ctl, run: { ...ctl.state } });
    const r = await ctl.done;
    (fs as { flush(): void }).flush();
    set({ run: { ...r } });
    return r;
  },
}));

export { TEAM_TEMPLATES, newAgentSpec, uid, type AgentSpec };

/** The orchestrator's view of teams: it defines agents into a team named "Orchestrator agents" and runs them after approval. */
export function teamsHost(): TeamsHost {
  const team = () => useTeams.getState().teams.find((t) => t.id === ORCH_TEAM) ?? { id: ORCH_TEAM, name: "Orchestrator agents", description: "Agents the AI Chat orchestrator defined.", agents: [] };
  return {
    models: () => useApp.getState().models,
    agents: () => team().agents,
    saveAgent(a) { const t = team(); useTeams.getState().save({ ...t, agents: t.agents.some((x) => x.id === a.id) ? t.agents.map((x) => (x.id === a.id ? a : x)) : [...t.agents, a] }); },
    async run(o) {
      const writers = o.agents.filter((a) => a.scope.length); const juice = o.agents.some((a) => a.tools.includes("design_with_juice"));
      const ok = await requestApproval({ kind: "write", title: `Run ${o.tasks.length} agent task(s)?`, detail: `${o.agents.map((a) => `${a.name} (${a.model ?? "auto"}) writes ${a.scope.join(", ") || "nothing"}`).join("; ")}. ${writers.length ? "They write into this project's Code Workspace, only inside their scopes. " : ""}This uses your connected models' credits.${juice ? " Juice-1 designs are asked for separately." : ""}` });
      if (!ok) return "The user declined the team run. Nothing was run.";
      return useTeams.getState().launch({ team: { ...team(), agents: o.agents }, goal: o.goal, tasks: o.tasks, signal: o.signal, onUpdate: o.onUpdate });
    },
  };
}
