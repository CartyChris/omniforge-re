/** Desktop-only glue: native menu events from the Tauri shell. No-op in a browser. */
import { isTauri } from "./bridge";
import { audit } from "./audit";
import { useApp } from "./store";

export async function initDesktop(navigate: (to: string) => void) {
  if (!isTauri()) return () => {};
  const { listen } = await import("@tauri-apps/api/event");
  const un1 = await listen<string>("menu:navigate", (e) => navigate(e.payload));
  const un2 = await listen<string>("menu:action", (e) => {
    const p = useApp.getState().project;
    if (e.payload === "export-project" && p) void import("./exportWork").then(({ saveOneProject }) => saveOneProject(p)).then(async (r) => { void audit("project exported", p.name); if (r.warning) (await import("sonner")).toast.warning(r.warning, { duration: Infinity }); }, async (err) => (await import("sonner")).toast.error((err as Error).message));
  });
  return () => { for (const u of [un1, un2]) { try { u(); } catch { /* shell already gone */ } } };
}
