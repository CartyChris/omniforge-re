/** Hand a ready-made prompt to AI Chat: the next time Chat opens it starts a new chat with this text in the box (nothing is sent until the user presses Send). */
const KEY = "omniforge.chat.handoff";
export type HandoffMode = "single" | "orchestrator" | "quick";
export function handoffToChat(text: string, mode: HandoffMode = "orchestrator") { try { sessionStorage.setItem(KEY, JSON.stringify({ text, mode })); } catch { /* storage blocked: Chat opens empty */ } }
/** Is a prompt waiting (without taking it)? */
export function hasHandoff() { try { return !!sessionStorage.getItem(KEY); } catch { return false; } }
export function takeHandoff(): { text: string; mode: HandoffMode } | null {
  try { const raw = sessionStorage.getItem(KEY); sessionStorage.removeItem(KEY); const x = raw ? JSON.parse(raw) : null; return x && typeof x.text === "string" ? { text: x.text, mode: ["single", "orchestrator", "quick"].includes(x.mode) ? x.mode : "orchestrator" } : null; } catch { return null; }
}

/** The last merged device inventory from Hardware Lab, so other tools (the Frankenstein builder) can use it. */
const DEVICES = "omniforge.devices.last";
export function rememberDevices(devices: unknown[]) { try { localStorage.setItem(DEVICES, JSON.stringify({ at: Date.now(), devices: devices.slice(0, 200) })); } catch { /* full or blocked */ } }
export function lastDevices<T>(): { at: number; devices: T[] } | null { try { const x = JSON.parse(localStorage.getItem(DEVICES) ?? "null"); return x && Array.isArray(x.devices) ? x : null; } catch { return null; } }
