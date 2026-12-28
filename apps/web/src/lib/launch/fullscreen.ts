/** Full screen for a player: the browser's own where it exists, otherwise the player fills the window (iPhones and the Mac app's web view have none for pages). */

type Doc = Document & { webkitFullscreenElement?: Element | null; webkitFullscreenEnabled?: boolean; webkitExitFullscreen?: () => void };
type El = HTMLElement & { webkitRequestFullscreen?: () => void };
export const fullElement = () => document.fullscreenElement ?? (document as Doc).webkitFullscreenElement ?? null;
/** True when the browser really went full screen. */
export async function requestFull(el: HTMLElement): Promise<boolean> {
  if (!canFull()) return false; const ask = el.requestFullscreen ?? (el as El).webkitRequestFullscreen; if (!ask) return false;
  try { await ask.call(el); return true; } catch { return false; }
}
export const exitFull = () => { const d = document as Doc; void (d.exitFullscreen ? d.exitFullscreen().catch(() => {}) : d.webkitExitFullscreen?.()); };
export const canFull = () => !!(document.fullscreenEnabled ?? (document as Doc).webkitFullscreenEnabled);
