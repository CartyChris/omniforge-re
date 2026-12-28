/** A program in a tab (or, in the Mac app, a window) of its own. The page it leaves saves it first and hands it over through the library's database. */
import { library, type Hand } from "./library";

const isTauri = () => "__TAURI_INTERNALS__" in window; // not from lib/bridge: the single-file versions share this file and need none of that
const invoke = (cmd: string, args: unknown) => (window as unknown as { __TAURI_INTERNALS__: { invoke(c: string, a?: unknown): Promise<unknown> } }).__TAURI_INTERNALS__.invoke(cmd, args);
/** An app on an iPhone's Home Screen has no tabs, and a page it opens elsewhere may not see its storage. */
const noTabs = () => (navigator as Navigator & { standalone?: boolean }).standalone === true;
export const tabLabel = () => (isTauri() ? "Open in its own window" : noTabs() ? "Open on its own page" : "Open in a new tab");

/**
 * Must be called from the click itself: a browser lets a page open a tab only then. `pack` saves the program and says what the new
 * page needs; the new page waits for it. `left` runs once that is stored, so nothing is closed before it is safe. `address` is the app's own (`#/play/<id>`, or `#play=<id>` in the single-file version).
 */
export async function openTab(title: string, address: (token: string) => string, pack: () => Promise<Hand | null>, left: () => void = () => {}): Promise<void> {
  const token = crypto.randomUUID(); const url = `${location.pathname}${location.search}${address(token)}`; const own = isTauri(), here = noTabs();
  const tab = own || here ? null : window.open(url, "_blank"); if (!own && !here && !tab) throw new Error("The browser blocked the new tab. Allow pop-ups for this site, then try again");
  try { const hand = await pack(); if (hand) await library.hand(token, hand); left(); } catch (e) { tab?.close(); throw e; }
  if (own) await invoke("open_play_window", { hash: address(token), title }); else if (here) { location.assign(url); setTimeout(() => location.reload(), 0); }
}
/** The program this page was opened for; waits while the other page is still saving it. */
export async function takeHand(token: string, waitMs = 180_000): Promise<Hand | null> {
  for (const end = Date.now() + waitMs; Date.now() < end; await new Promise((r) => setTimeout(r, 150))) { const h = await library.take(token); if (h) return h; } return null;
}

/** One page at a time may run a program: two would overwrite each other's saves. Resolves with the function that lets it go. */
export async function hold(id: string, signal: AbortSignal, onWait: () => void): Promise<() => void> {
  if (!navigator.locks) return () => {}; let free = () => {}; const name = `omniforge.launch.${id}`;
  const got = (o: LockOptions) => new Promise<boolean>((ok, no) => { navigator.locks.request(name, o, (l) => { ok(!!l); return l ? new Promise<void>((done) => { free = done; }) : undefined; }).catch(no); });
  try { if (!(await got({ ifAvailable: true }))) { onWait(); await got({ signal }); } } catch (e) { if (signal.aborted) throw e; /* a page opened from a file may have no locks */ }
  if (signal.aborted) { free(); signal.throwIfAborted(); } return () => free();
}
