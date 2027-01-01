import { lazy, Suspense, useEffect } from "react";
import { HashRouter, Route, Routes, useNavigate } from "react-router";
import { initDesktop } from "@/lib/desktop";
import { Toaster, toast } from "sonner";
import { useApp } from "@/lib/store";
import { Shell } from "@/components/layout/Shell";
import { PageBoundary } from "@/components/layout/PageBoundary";
import { Spinner } from "@/components/ui/primitives";

const Dashboard = lazy(() => import("@/pages/Dashboard"));
const Analyze = lazy(() => import("@/pages/Analyze"));
const Connect = lazy(() => import("@/pages/Connect"));
const RepoRip = lazy(() => import("@/pages/RepoRip"));
const Investigations = lazy(() => import("@/pages/Investigations"));
const CompareInvestigations = lazy(() => import("@/pages/CompareInvestigations"));
const InvestigationDetail = lazy(() => import("@/pages/InvestigationDetail"));
const Applications = lazy(() => import("@/pages/Applications"));
const FeatureLibrary = lazy(() => import("@/pages/FeatureLibrary"));
const Remake = lazy(() => import("@/pages/Remake"));
const AIStudio = lazy(() => import("@/pages/AIStudio"));
const Chat = lazy(() => import("@/pages/Chat"));
const AgentTeams = lazy(() => import("@/pages/AgentTeams"));
const Workspace = lazy(() => import("@/pages/Workspace"));
const LocalModels = lazy(() => import("@/pages/LocalModels"));
const Integrations = lazy(() => import("@/pages/Integrations"));
const Deployments = lazy(() => import("@/pages/Deployments"));
const Settings = lazy(() => import("@/pages/Settings"));
const LinuxSandbox = lazy(() => import("@/pages/LinuxSandbox"));
const ComputerUse = lazy(() => import("@/pages/ComputerUse"));
const Launch = lazy(() => import("@/pages/Launch"));
const DevTools = lazy(() => import("@/pages/DevTools"));
const CodeRunners = lazy(() => import("@/pages/CodeRunners"));
const HardwareLab = lazy(() => import("@/pages/HardwareLab"));
const BinaryLab = lazy(() => import("@/pages/BinaryLab"));
const History = lazy(() => import("@/pages/History"));
const Frankenstein = lazy(() => import("@/pages/Frankenstein"));

/** The AI layer (providers, agents, plugins) is most of the code the first screen does not draw, so it is fetched beside it instead of before it. */
const withAi = (use: (m: typeof import("@/lib/ai")) => unknown) => void import("@/lib/ai").then(use).catch((e) => { useApp.setState({ modelsLoading: false }); toast.error(`AI models could not be loaded: ${(e as Error).message}. Reload the page to try again.`, { id: "ai-layer" }); });

function DesktopBridge() { const nav = useNavigate(); useEffect(() => { let un: (() => void) | undefined; void initDesktop(nav).then((u) => (un = u)); return () => un?.(); }, [nav]); return null; }

/**
 * Runs when the first page shows its heading (4 s at the latest). Going by idle time is no good: the browser is idle while the page's own
 * code is still on its way, and on a slow connection the AI layer would share the line with it. Later calls (a provider was added) go at once.
 */
let drawn = false;
const whenDrawn = (run: () => void) => {
  if (drawn) { run(); return () => {}; }
  const from = performance.now(); const t = window.setInterval(() => { if (!document.querySelector("main :is(h1, h2)") && performance.now() - from < 4_000) return; clearInterval(t); drawn = true; run(); }, 60);
  return () => clearInterval(t);
};

export default function App() {
  const init = useApp((s) => s.init);
  const theme = useApp((s) => s.settings.theme);
  const bridgeState = useApp((s) => s.bridgeState);
  const providers = useApp((s) => s.providers);
  const ready = useApp((s) => s.ready);
  useEffect(() => { void init(); }, [init]);
  useEffect(() => { if (!ready) return; if (providers.length) useApp.setState({ modelsLoading: true }); return whenDrawn(() => withAi((m) => m.refreshModels())); }, [ready, providers, bridgeState]);
  useEffect(() => { if (ready && new URLSearchParams(location.search).has("code")) void import("@/lib/openrouter").then((m) => m.completeOpenRouterSignIn()).then((ok) => { if (ok) toast.success("Signed in to OpenRouter — its models are being discovered."); }).catch((e) => toast.error(`OpenRouter sign-in failed: ${(e as Error).message}`)); }, [ready]);
  return (
    <HashRouter>
      <DesktopBridge />
      <PageBoundary resetKey="app"><Suspense fallback={<div className="grid h-dvh place-items-center"><Spinner className="size-6" /></div>}>
        <Routes>
          <Route element={<Shell />}>
            <Route index element={<Dashboard />} />
            <Route path="analyze" element={<Analyze />} />
            <Route path="repo-rip" element={<RepoRip />} />
            <Route path="investigations" element={<Investigations />} />
            <Route path="investigations/compare" element={<CompareInvestigations />} />
            <Route path="investigations/:id" element={<InvestigationDetail />} />
            <Route path="applications" element={<Applications />} />
            <Route path="features" element={<FeatureLibrary />} />
            <Route path="remake" element={<Remake />} />
            <Route path="studio" element={<AIStudio />} />
            <Route path="chat" element={<Chat />} />
            <Route path="agents" element={<AgentTeams />} />
            <Route path="workspace" element={<Workspace />} />
            <Route path="linux" element={<LinuxSandbox />} />
            <Route path="computer" element={<ComputerUse />} />
          <Route path="launch" element={<Launch />} />
            <Route path="tools" element={<DevTools />} />
            <Route path="runtimes" element={<CodeRunners />} />
            <Route path="models" element={<LocalModels />} />
            <Route path="hardware" element={<HardwareLab />} />
            <Route path="binary" element={<BinaryLab />} />
            <Route path="integrations" element={<Integrations />} />
            <Route path="deployments" element={<Deployments />} />
            <Route path="history" element={<History />} />
            <Route path="frankenstein" element={<Frankenstein />} />
            <Route path="settings" element={<Settings />} />
            <Route path="connect" element={<Connect />} />
            <Route path="*" element={<Dashboard />} />
          </Route>
        </Routes>
      </Suspense></PageBoundary>
      {/* lifted above the chat composers: a toast over Send swallowed the click, and hovering it pauses its timer, so it never left */}
      <Toaster theme={theme} position="bottom-right" offset={{ bottom: "6.5rem", right: "1.5rem" }} mobileOffset={{ bottom: "11rem" }} richColors closeButton toastOptions={{ classNames: { toast: "!rounded-xl !border-line !bg-elevated !text-fg" } }} />
    </HashRouter>
  );
}
