/** Starts a library item on a browser engine: downloads, checks, prepares. */
import { BOXEDWINE, browserEngineCache, downloadSize, engineFilesFor, loadEngineFiles, prepareLaunch, type EngineProgress, type LaunchPayload, type LaunchSaves } from "@omniforge/core";
import { framePage, HOSTED_APP, oneFileVersion } from "@/lib/assets";
import { isTauri, type Bridge } from "@/lib/bridge";
import { library, type LaunchItem } from "./library";

/** The Mac app's webview puts the app's policy on every page it bundles, which forbids the engines' scripts; its engine serves the frame instead. */
export const launchFrame = (bridge: Bridge | null) => (isTauri() && bridge ? { src: `${bridge.conn.url}/bridge/launch/frame` } : framePage("/launch-frame.html"));
export const wineUrl = (bridge: Bridge | null) => `${isTauri() && bridge ? `${bridge.conn.url}/bridge` : "/api"}/launch/boxedwine?v=${BOXEDWINE.sha256}`;
export const engineDownload = (item: Pick<LaunchItem, "way" | "settings">) => { try { return downloadSize(engineFilesFor(item.way, item.settings)); } catch { return 0; } };

export async function startItem(item: LaunchItem, o: { file?: Blob; saves: LaunchSaves; bridge: Bridge | null; signal: AbortSignal; onProgress: (p: EngineProgress) => void; discs?: { media: "cdrom" | "disk" | "floppy"; name: string; file: Blob }[] }): Promise<LaunchPayload> {
  const load = (names: string[]) => loadEngineFiles(names, { cache: browserEngineCache(), wineUrl: oneFileVersion() ? undefined : wineUrl(o.bridge), signal: o.signal, onProgress: o.onProgress });
  let file = o.file; if (item.preset === "mikeos") file = new Blob([(await load(["media/mikeos.flp"]))[0]!.bytes as Uint8Array<ArrayBuffer>]);
  const engine = await load(engineFilesFor(item.way, item.settings)).catch((e) => {
    // the Wine archive comes through the hosted app's own page or the Mac app only, so here it can only be in the browser's cache already
    if (item.way.engine === "wine" && oneFileVersion() && !o.signal.aborted) throw new Error(`Windows programs need the Wine engine, which the one-file edition cannot download. Open this program at ${HOSTED_APP} or in the Mac app. Everything else in Launch works from this file.`, { cause: e }); throw e;
  }); o.signal.throwIfAborted();
  return prepareLaunch({ way: item.way, name: item.name, file, settings: item.settings, saves: o.saves, bios: await library.firmware(), discs: o.discs }, engine);
}
