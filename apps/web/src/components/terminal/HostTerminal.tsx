/**
 * A real interactive terminal (xterm.js) on the desktop engine's PTY: the user's login shell on this Mac, or a shell inside a sandbox
 * container. Talks to the bridge over an authenticated WebSocket (single-use tickets). Desktop app only — elsewhere it says so.
 * Usable anywhere: the Workspace terminal panel, the Linux Sandbox page ("This Mac" tab), …
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Power, RotateCcw, ShieldAlert, SquareTerminal, X } from "lucide-react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { useApp } from "@/lib/store";
import { canUseHostTerminal, closeTerminal, ensureTerminalApproval, forgetTerminalApproval, newTicket, openTerminal, terminalApproved, wsUrl, type TermSession } from "@/lib/hostterm";
import { Badge, Button, EmptyState } from "@/components/ui/primitives";
import { cn } from "@/lib/utils";

export interface HostTerminalProps {
  /** Approved folder id to start in (host shells); default: the home folder. */
  root?: string;
  /** Open a shell inside this running container instead of on the Mac. */
  container?: { id: string; engine?: string };
  /** Start without a click once the user has approved terminal access before. */
  autoStart?: boolean;
  className?: string;
  label?: string;
  onExit?: (code: number | null) => void;
}

type State = "idle" | "connecting" | "open" | "exited" | "error";

export function HostTerminal({ root, container, autoStart, className, label, onExit }: HostTerminalProps) {
  const bridge = useApp((s) => s.bridge);
  const el = useRef<HTMLDivElement>(null);
  const term = useRef<Terminal | null>(null); const fit = useRef<FitAddon | null>(null);
  const ws = useRef<WebSocket | null>(null); const session = useRef<TermSession | null>(null);
  const [state, setState] = useState<State>("idle"); const [err, setErr] = useState<string | null>(null); const [exitCode, setExitCode] = useState<number | null>(null);
  const [info, setInfo] = useState<TermSession | null>(null);
  const retries = useRef(0); const disposed = useRef(false);

  const send = (o: unknown) => { if (ws.current?.readyState === WebSocket.OPEN) ws.current.send(JSON.stringify(o)); };

  const connect = useCallback((ticket: string, path: string) => {
    if (!bridge) return;
    const sock = new WebSocket(wsUrl(bridge, path, ticket)); sock.binaryType = "arraybuffer"; ws.current = sock;
    let gotExit = false;
    sock.onopen = () => { retries.current = 0; setState("open"); const t = term.current; if (t) send({ type: "resize", cols: t.cols, rows: t.rows }); t?.focus(); };
    sock.onmessage = (ev) => {
      if (typeof ev.data === "string") {
        let m: any; try { m = JSON.parse(ev.data); } catch { return; }
        if (m.type === "hello") { session.current = m.session; setInfo(m.session); }
        if (m.type === "exit") { gotExit = true; setExitCode(m.code); setState("exited"); term.current?.write(`\r\n\x1b[2m[process exited with code ${m.code ?? "?"}]\x1b[0m\r\n`); onExit?.(m.code); }
      } else term.current?.write(new Uint8Array(ev.data as ArrayBuffer));
    };
    sock.onclose = () => {
      if (disposed.current || gotExit || ws.current !== sock) return;
      // the session outlives the socket: reconnect with a fresh ticket (output is replayed)
      if (session.current && retries.current++ < 3) { setState("connecting"); setTimeout(() => { newTicket(bridge, session.current!.id).then((t) => { term.current?.reset(); connect(t.ticket, t.wsPath); }).catch((e) => { setErr((e as Error).message); setState("error"); }); }, 400 * retries.current); }
      else { setErr("Lost the connection to the terminal."); setState("error"); }
    };
  }, [bridge, onExit]); // eslint-disable-line react-hooks/exhaustive-deps

  const start = useCallback(async () => {
    if (!bridge) return;
    setErr(null); setExitCode(null);
    if (!(await ensureTerminalApproval())) { setErr("Terminal access was not allowed."); setState("idle"); return; }
    setState("connecting");
    try {
      const t = term.current!; try { fit.current?.fit(); } catch { /* hidden */ }
      t.reset();
      const r = await openTerminal(bridge, { root, container, cols: t.cols, rows: t.rows });
      session.current = r.session; setInfo(r.session);
      connect(r.ticket, r.wsPath);
    } catch (e) { setErr((e as Error).message); setState("error"); }
  }, [bridge, root, container?.id, container?.engine, connect]); // eslint-disable-line react-hooks/exhaustive-deps

  const stop = useCallback(async () => { const s = session.current; ws.current?.close(); ws.current = null; if (bridge && s) await closeTerminal(bridge, s.id); session.current = null; setState("idle"); }, [bridge]);

  // xterm lives as long as the component
  useEffect(() => {
    const host = el.current; if (!host) return;
    disposed.current = false;
    const css = getComputedStyle(document.documentElement);
    const t = new Terminal({ cursorBlink: true, fontSize: 13, fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", scrollback: 10_000, allowProposedApi: false,
      theme: { background: "#0b0d12", foreground: "#d7dce5", cursor: css.getPropertyValue("--color-accent").trim() || "#7c9cff" } });
    const f = new FitAddon(); t.loadAddon(f); t.open(host); try { f.fit(); } catch { /* hidden */ }
    term.current = t; fit.current = f;
    const d1 = t.onData((data) => send({ type: "input", data }));
    const d2 = t.onResize(({ cols, rows }) => send({ type: "resize", cols, rows }));
    const ro = new ResizeObserver(() => { try { f.fit(); } catch { /* hidden */ } }); ro.observe(host);
    return () => { disposed.current = true; d1.dispose(); d2.dispose(); ro.disconnect(); ws.current?.close(); ws.current = null; t.dispose(); term.current = null; };
  }, []);

  // leaving the page ends the shell (sessions also end on their own when idle)
  useEffect(() => () => { const s = session.current; if (bridge && s) void closeTerminal(bridge, s.id); }, [bridge]);
  useEffect(() => { if (autoStart && canUseHostTerminal(bridge) && terminalApproved() && state === "idle" && !session.current) void start(); }, [autoStart, bridge]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!canUseHostTerminal(bridge)) return <EmptyState className={className} icon={<SquareTerminal className="size-5" />} title="Terminal needs the desktop app" body="An interactive shell on your computer is only available in the OmniForge desktop app (a paired website can never open one)." />;

  const where = container ? `container ${container.id.slice(0, 12)}` : info?.cwd ?? "home folder";
  return (
    <div className={cn("flex h-full min-h-0 flex-col", className)} data-testid="host-terminal">
      <div className="flex items-center gap-2 border-b border-line px-2 py-1.5 text-xs">
        <SquareTerminal className="size-3.5 text-muted" aria-hidden />
        <span className="truncate font-medium">{label ?? (container ? "Container shell" : "This Mac")}</span>
        <span className="truncate font-mono text-faint">{state === "idle" ? "" : where}</span>
        <Badge tone={state === "open" ? "ok" : state === "connecting" ? "info" : state === "error" ? "bad" : "neutral"} dot={state === "open"}>{state === "open" ? "connected" : state === "exited" ? `exited ${exitCode ?? ""}`.trim() : state === "idle" ? "not started" : state}</Badge>
        <div className="ml-auto flex items-center gap-1">
          {state === "idle" || state === "exited" || state === "error"
            ? <Button size="xs" variant="primary" icon={state === "idle" ? <Power className="size-3.5" /> : <RotateCcw className="size-3.5" />} onClick={() => void start()}>{state === "idle" ? "Start terminal" : "Restart"}</Button>
            : <Button size="xs" variant="ghost" icon={<X className="size-3.5" />} onClick={() => void stop()}>Close</Button>}
          {!container && terminalApproved() && <Button size="icon-sm" variant="ghost" aria-label="Revoke terminal access" title="Revoke full-access approval (asks again next time)" onClick={() => { forgetTerminalApproval(); void stop(); toast.success("Terminal approval revoked"); }}><ShieldAlert className="size-3.5" /></Button>}
        </div>
      </div>
      {err && <p role="alert" className="border-b border-line bg-bad/10 px-3 py-1.5 text-xs text-bad">{err}</p>}
      <div className="relative min-h-0 flex-1 bg-[#0b0d12]">
        <div ref={el} className="absolute inset-0 p-1" aria-label="Terminal" />
        {state === "idle" && <div className="absolute inset-0 grid place-items-center p-6 text-center text-xs text-muted"><div className="max-w-sm space-y-3"><p>{container ? "Open a shell inside the container." : "A real login shell on your Mac — your tools, your PATH, Ctrl-C, full-screen programs (vim, htop) and resizing all work."}</p><Button size="sm" variant="primary" icon={<Power className="size-3.5" />} onClick={() => void start()}>Start terminal</Button></div></div>}
      </div>
    </div>
  );
}
