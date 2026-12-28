/** One launched program (`#/play/<id>`) or a Mac virtual machine's screen (`#/play/vm/<id>`) in a tab or window of its own. The rest of the app is not started here. */
import { lazy, Suspense, useEffect, useState } from "react";
import { Player } from "@/components/launch/Player";
import { Spinner } from "@/components/ui/primitives";
import { isTauri, tauriBridge, type BridgeConn } from "@/lib/bridge";
import { host, type Machine } from "@/lib/launch/host";
import { library, type Hand } from "@/lib/launch/library";
import { takeHand } from "@/lib/launch/tab";
import { ls } from "@/lib/storage";
import { useApp } from "@/lib/store";

const Screen = lazy(() => import("@/components/launch/Screen"));
type Job = { hand: Hand } | { machine: Machine };

async function connect() { const c = isTauri() ? await tauriBridge() : ls.get<BridgeConn | null>("omniforge.bridge", null); if (c) await useApp.getState().connectBridge(c); return useApp.getState().bridge; }
async function find(): Promise<Job> {
  const [path = "", query = ""] = location.hash.replace(/^#\/play\//, "").split("?"); const token = new URLSearchParams(query).get("hand");
  if (path.startsWith("vm/")) { const b = await connect().catch(() => null); const m = b && (await host.machines(b)).find((x) => x.id === path.slice(3)); if (!m) throw new Error("This machine is not running, or the desktop engine cannot be reached."); return { machine: m }; }
  if (isTauri()) await connect(); // the Mac app's engine serves the program's isolated page
  if (token) { const hand = await takeHand(token); history.replaceState(null, "", `${location.pathname}${location.search}#/play/${path}`); if (hand) return { hand }; } // a reload then starts from the library
  const item = (await library.list()).find((x) => x.id === decodeURIComponent(path)); const file = item && !item.preset ? await library.file(item.id) : undefined;
  if (!item || (!item.preset && !file)) throw new Error("This program is not in the library of this browser. Add it on the Launch page first."); return { hand: { item, file } };
}
let once: Promise<Job> | undefined; // what was handed over can be taken only once, and React may mount a page twice

/** Closes the tab or window; a tab that was not opened by the app cannot be closed by it, so it goes to the Launch page. */
async function leave() {
  if (isTauri()) return void (await (await import("@tauri-apps/api/window")).getCurrentWindow().destroy());
  window.close(); setTimeout(() => { location.hash = "#/launch"; location.reload(); }, 250);
}

export default function PlayWindow() {
  const [job, setJob] = useState<Job | null>(null); const [error, setError] = useState(""); const bridge = useApp((s) => s.bridge);
  useEffect(() => { let on = true; (once ??= find()).then((j) => { if (!on) return; setJob(j); document.title = "hand" in j ? j.hand.item.title : j.machine.name; }, (e: Error) => on && setError(e.message)); return () => { on = false; }; }, []);
  if (error) return <main className="grid h-dvh place-items-center p-6 text-center text-sm"><div className="max-w-md space-y-4"><h1 className="text-base font-medium">Nothing to run here</h1><p role="alert" className="text-muted">{error}</p><button type="button" className="rounded-lg border border-line bg-overlay px-4 py-2 font-medium" onClick={() => void leave()}>Go to Launch</button></div></main>;
  if (!job) return <main className="grid h-dvh place-items-center" role="status"><div className="flex items-center gap-2 text-sm text-muted"><Spinner />Waiting for the other page to save</div></main>;
  if ("machine" in job) return bridge && <Suspense fallback={null}><Screen bridge={bridge} machine={job.machine} alone onClose={() => void leave()} onChanged={() => {}} /></Suspense>;
  return <Player item={job.hand.item} file={job.hand.file} discs={job.hand.discs} fresh={job.hand.fresh} alone onClose={() => void leave()} />;
}
