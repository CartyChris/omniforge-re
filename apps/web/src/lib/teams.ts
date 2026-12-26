/** Agent Teams state: saved teams (with their agents) and the live run, wired to the app's providers, workspace and approvals. */
import { create } from "zustand";
import { defaultPlan, juiceTool, newAgentSpec, previewTools, securityTools, startTeamRun, TEAM_TEMPLATES, teamFromTemplate, uid, type AgentRun, type AgentSpec, type TeamController, type TeamRunState, type TeamSpec, type TeamTask, type TeamsHost } from "@omniforge/core";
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
  /** a launch is being prepared (providers are loading); there is no run to show yet */
  starting?: boolean;
  /** edits not saved yet, by team id: they survive leaving the page or switching team */
  edits: Record<string, TeamSpec>;
  /** what the shown run was started with, and members that finished in the run it retries */
  last?: { team: TeamSpec; goal: string; tasks: TeamTask[]; maxTokens?: number; projectId?: string }; earlier: AgentRun[];
  edit(t: TeamSpec): void; select(id: string): void; save(t: TeamSpec): void; remove(id: string): void; addFromTemplate(id: string): void;
  launch(o: { team: TeamSpec; goal: string; tasks?: TeamTask[]; maxTokens?: number; rootId?: string; earlier?: AgentRun[]; signal?: AbortSignal; onUpdate?: (s: TeamRunState) => void }): Promise<TeamRunState>;
}
const persist = (teams: TeamSpec[]) => { try { localStorage.setItem(LS, JSON.stringify(teams)); } catch { /* storage unavailable */ } };
const without = (edits: Record<string, TeamSpec>, id: string) => Object.fromEntries(Object.entries(edits).filter(([k]) => k !== id));

export const useTeams = create<S>((set, get) => ({
  teams: load(), selected: load()[0]!.id, edits: {}, earlier: [],
  edit: (t) => set((s) => ({ edits: { ...s.edits, [t.id]: t } })),
  select: (id) => set({ selected: id }),
  save(t) { const teams = get().teams.some((x) => x.id === t.id) ? get().teams.map((x) => (x.id === t.id ? t : x)) : [...get().teams, t]; persist(teams); set({ teams, edits: without(get().edits, t.id) }); },
  remove(id) { const teams = get().teams.filter((x) => x.id !== id); persist(teams); set({ teams, selected: teams[0]?.id ?? "", edits: without(get().edits, id) }); },
  addFromTemplate(id) { const t = teamFromTemplate(id); get().save(t); set({ selected: t.id }); },
  async launch(o) {
    if (get().starting || get().run?.status === "running") throw new Error("A team is already running. Stop it first.");
    set({ starting: true }); // claimed before the first await, so a double click cannot start the team twice
    let ctl: TeamController; let fs: ReturnType<typeof projectFS>;
    try {
      const { providers } = await loadProviders();
      const st = useApp.getState();
      fs = projectFS();
      const local = st.settings.localOnly;
      const judge = await jevJudge();
      const tasks = o.tasks ?? defaultPlan(o.team, o.goal);
      // Approvals still on screen when their agent (or the team) is stopped are withdrawn: otherwise the run waits on them
      // for ever, and allowing one later would run a command for a team that was stopped.
      let halted = false; const stopped = new Set<string>(); const open = new Map<AbortController, string>();
      const dead = (agentId: string) => halted || inner.state.agents.filter((a) => a.agentId === agentId && a.status === "running").every((a) => stopped.has(a.taskId));
      const withdraw = () => { for (const [c, id] of open) if (dead(id)) c.abort(); };
      const ask = async (agentId: string, r: Parameters<typeof requestApproval>[0]) => {
        if (dead(agentId)) return false;
        const c = new AbortController(); open.set(c, agentId);
        try { return await requestApproval(r, c.signal); } finally { open.delete(c); }
      };
      const inner = startTeamRun({
        team: o.team, goal: o.goal, tasks, fs, models: st.models,
        providerFor: (m) => providers.find((p) => p.id === m.provider),
        prefs: { privacy: local ? "local-only" : "any", optimise: st.settings.optimise, assignments: st.settings.assignments },
        runner: o.rootId ? bridgeRunner(o.rootId) : undefined, // commands need a desktop-approved folder; otherwise run_command says so
        approve: (cmd, x) => ask(x.agent.id, { kind: "command", title: `${x.agent.name} wants to run a command`, detail: x.risk ? `Jev rates it ${x.risk.risk} (${x.risk.detail}).` : "An agent wants to run this command in your project folder.", command: cmd, danger: x.risk?.risk !== "safe" }),
        hostTools: {
          ...previewTools(qaPreviewHost),
          ...securityTools({ osvFetch: local ? undefined : specialistFetch(), osvUnavailable: local ? "Local-only mode is on (OSV.dev is a network service)" : undefined, projectName: st.project?.name }),
          ...juiceTool({ generate: (prompt, x) => juiceGenerate(prompt, { signal: x.signal, onProgress: x.onProgress }) }),
        },
        judge, gateThreshold: useSpecialists.getState().jev.threshold,
        budget: { maxTokens: o.maxTokens }, signal: o.signal,
        onUpdate: (s) => { if (s.stoppedReason && !halted) { halted = true; withdraw(); } set({ run: { ...s } }); o.onUpdate?.(s); },
      });
      ctl = { ...inner, stop(id) { if (id) stopped.add(id); else halted = true; inner.stop(id); withdraw(); } };
      o.signal?.addEventListener("abort", () => { halted = true; withdraw(); }, { once: true });
      set({ ctl, run: { ...ctl.state }, last: { team: o.team, goal: o.goal, tasks, maxTokens: o.maxTokens, projectId: st.project?.id }, earlier: o.earlier ?? [] });
    } finally { set({ starting: false }); }
    const r = await ctl.done;
    await fs.flush();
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
    saveAgent(a) {
      const put = (t: TeamSpec): TeamSpec => ({ ...t, agents: t.agents.some((x) => x.id === a.id) ? t.agents.map((x) => (x.id === a.id ? a : x)) : [...t.agents, a] });
      const typing = useTeams.getState().edits[ORCH_TEAM]; // the user's unsaved edits to this team stay
      useTeams.getState().save(put(team())); if (typing) useTeams.getState().edit(put(typing));
    },
    async run(o) {
      const writers = o.agents.filter((a) => a.scope.length); const juice = o.agents.some((a) => a.tools.includes("design_with_juice"));
      const ok = await requestApproval({ kind: "write", title: `Run ${o.tasks.length} agent task(s)?`, detail: `${o.agents.map((a) => `${a.name} (${a.model ?? "auto"}) writes ${a.scope.join(", ") || "nothing"}`).join("; ")}. ${writers.length ? "They write into this project's Code Workspace, only inside their scopes. " : ""}This uses your connected models' credits.${juice ? " Juice-1 designs are asked for separately." : ""}` }, o.signal);
      if (!ok) return "The user declined the team run. Nothing was run.";
      return useTeams.getState().launch({ team: { ...team(), agents: o.agents }, goal: o.goal, tasks: o.tasks, signal: o.signal, onUpdate: o.onUpdate });
    },
  };
}
