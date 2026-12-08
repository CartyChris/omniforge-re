/** Client for the desktop engine's interactive terminals (PTY over WebSocket) and disposable containers. Desktop app only. */
import type { Bridge } from "./bridge";
import { requestApproval } from "./approvals";

export interface TermSession { id: string; kind: "host" | "container"; title: string; cwd?: string; containerId?: string; backend: "bun" | "script"; exited: boolean; exitCode: number | null }
export interface TermOpen { session: TermSession; ticket: string; expiresAt: number; wsPath: string }

const APPROVAL_KEY = "omniforge.terminal.fullAccess";
export const terminalApproved = () => { try { return localStorage.getItem(APPROVAL_KEY) === "1"; } catch { return false; } };
export function forgetTerminalApproval() { try { localStorage.removeItem(APPROVAL_KEY); } catch { /* storage blocked */ } }

/** First use asks once: a terminal is full access to the user's Mac (it runs their own shell with their permissions). */
export async function ensureTerminalApproval(): Promise<boolean> {
  if (terminalApproved()) return true;
  const ok = await requestApproval({ kind: "launch", danger: true, title: "Allow a terminal with full access to your Mac?", detail: "The terminal runs your own login shell with your user's permissions: anything you type can read, change or delete your files and use your network, exactly like Terminal.app. OmniForge asks once; you can revoke this in the terminal's menu." });
  if (ok) { try { localStorage.setItem(APPROVAL_KEY, "1"); } catch { /* not remembered: will ask again */ } }
  return ok;
}

export const canUseHostTerminal = (bridge: Bridge | null) => !!bridge && bridge.conn.kind === "ui";

export async function openTerminal(bridge: Bridge, o: { root?: string; container?: { id: string; engine?: string }; cols: number; rows: number }): Promise<TermOpen> {
  return bridge.post<TermOpen>("/bridge/term/sessions", o);
}
export const newTicket = (bridge: Bridge, id: string) => bridge.post<{ ticket: string; wsPath: string }>(`/bridge/term/sessions/${id}/ticket`);
export const closeTerminal = (bridge: Bridge, id: string) => bridge.json("DELETE", `/bridge/term/sessions/${id}`).catch(() => null);
export const wsUrl = (bridge: Bridge, wsPath: string, ticket: string) => `${bridge.conn.url.replace(/^http/, "ws")}${wsPath}?ticket=${encodeURIComponent(ticket)}`;

/* ------------------------------ containers ------------------------------ */
export interface ContainerRuntime { id: "docker" | "podman" | "apple"; label: string; installed: boolean; running: boolean; version?: string; detail?: string; networkOff: boolean }
export interface ContainerPreset { id: string; label: string; image: string; dockerfile?: string; description: string }
export interface ContainerStatus { runtimes: ContainerRuntime[]; active: ContainerRuntime | null; presets: ContainerPreset[]; install: { label: string; how: string; url: string }[]; containers: { id: string; name: string; image: string; status: string }[] }
export interface StartedContainer { id: string; name: string; image: string; network: boolean; mount?: string; engine: string }
