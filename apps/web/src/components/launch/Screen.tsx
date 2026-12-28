/** A virtual machine's live screen (VNC through the desktop engine). Loaded only when a machine is opened. */
import { useEffect, useRef, useState } from "react";
import { ExternalLink, Keyboard, Pause, Play, Power, RotateCcw, Square, X } from "lucide-react";
import RFB from "@novnc/novnc";
import { Button } from "@/components/ui/primitives";
import { wsUrl } from "@/lib/hostterm";
import type { Bridge } from "@/lib/bridge";
import { host, type Machine, type ScreenTicket } from "@/lib/launch/host";
import { useFullScreen } from "@/lib/launch/useFullScreen";
import { openTab, tabLabel } from "@/lib/launch/tab";
import { cn } from "@/lib/utils";
import { Bar, COVER, FullTool, STAGE, Tool, useMedia } from "./Player";

export default function Screen({ bridge, machine, first, alone, onClose, onChanged }: { bridge: Bridge; machine: Machine; first?: ScreenTicket; alone?: boolean; onClose: () => void; onChanged: () => void }) {
  const el = useRef<HTMLDivElement>(null); const box = useRef<HTMLElement>(null); const rfb = useRef<RFB | null>(null); const ticket = useRef(first);
  const [state, setState] = useState<"connecting" | "open" | "lost">("connecting"); const [run, setRun] = useState(machine.state); const [note, setNote] = useState(""); const [attempt, setAttempt] = useState(0); const [log, setLog] = useState("");
  const { cover, full, big, toggle } = useFullScreen(box, alone); const side = useMedia("(orientation: landscape) and (max-height: 500px)") && big;
  useEffect(() => {
    let on = true; let again: ReturnType<typeof setTimeout>;
    void (async () => {
      try {
        const t = ticket.current ?? (await host.ticket(bridge, machine.id)); ticket.current = undefined; if (!on || !el.current) return;
        const r = new RFB(el.current, wsUrl(bridge, t.wsPath, t.ticket), {}); r.scaleViewport = true; r.background = "#000"; rfb.current = r;
        r.addEventListener("connect", () => { if (on) { setState("open"); r.focus(); } });
        r.addEventListener("disconnect", () => { if (!on) return; setState("lost"); void host.machines(bridge).then((all) => { const m = all.find((x) => x.id === machine.id); if (!on) return; if (m && m.state !== "exited" && attempt < 6) again = setTimeout(() => setAttempt(attempt + 1), 800 * (attempt + 1)); else { setRun("exited"); void host.log(bridge, machine.id).then((l) => on && setLog(l.slice(-1500)), () => {}); onChanged(); } }, () => {}); });
      } catch (e) { if (on) { setState("lost"); setNote((e as Error).message); } }
    })();
    return () => { on = false; clearTimeout(again); rfb.current?.disconnect(); rfb.current = null; };
  }, [attempt, machine.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const act = async (a: string) => { setNote(""); try { setRun((await host.action(bridge, machine.id, a)).state); onChanged(); } catch (e) { setNote((e as Error).message); } rfb.current?.focus(); };
  return (
    <section ref={box} aria-label={`${machine.name} screen`} className={cn("flex overflow-hidden bg-surface", side ? "flex-row" : "flex-col", big ? "size-full" : "rounded-xl border border-line", cover && COVER)}>
      <Bar side={side} title={machine.name} note={note || (run === "exited" ? "Turned off" : state === "open" ? (run === "paused" ? "Paused" : "Running") : state === "connecting" ? "Connecting" : "Reconnecting")} window={<>
        {!alone && <Tool label={tabLabel()} onClick={() => void openTab(machine.name, () => `#/play/vm/${machine.id}`, async () => null, onClose).catch((e: Error) => setNote(e.message))}><ExternalLink /></Tool>}
        <FullTool full={full} alone={alone} onClick={() => void toggle()} />
        <Tool label="Hide the screen (the machine keeps running)" onClick={onClose}><X /></Tool></>}>
        {run !== "exited" && <>
          <Tool label="Send Ctrl+Alt+Del" onClick={() => { rfb.current?.sendCtrlAltDel(); rfb.current?.focus(); }}><Keyboard /></Tool>
          <Tool label={run === "paused" ? "Resume" : "Pause"} onClick={() => void act(run === "paused" ? "resume" : "pause")}>{run === "paused" ? <Play /> : <Pause />}</Tool>
          <Tool label="Reset the machine" onClick={() => void act("reset")}><RotateCcw /></Tool>
          <Tool label="Ask the system to shut down" onClick={() => void act("powerdown")}><Power /></Tool>
          {machine.hasCdrom && <Button size="xs" variant="ghost" onClick={() => void act("eject")}>Eject CD</Button>}
          <Tool label="Turn off now" onClick={() => { if (confirm("Turn the machine off now? Work that is not saved inside it is lost.")) void host.close(bridge, machine.id).then(() => { onChanged(); onClose(); }, (e: Error) => setNote(e.message)); }}><Square /></Tool>
        </>}
      </Bar>
      <div className="relative min-h-0 min-w-0 flex-1 bg-black" style={big ? undefined : STAGE}>
        <div ref={el} className="absolute inset-0" data-testid="vm-screen" />
        {run === "exited" && <div className="absolute inset-0 grid place-items-center bg-black/85 p-6 text-sm text-white"><div className="max-w-lg space-y-2"><p>The machine is off.</p>{log && <pre className="max-h-48 overflow-auto whitespace-pre-wrap text-xs text-white/80">{log}</pre>}</div></div>}
      </div>
    </section>
  );
}
