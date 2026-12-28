/**
 * Interactive terminal sessions (a login shell on this Mac, or a shell inside a sandbox container), each on its own PTY.
 * A session outlives its WebSocket: the page can reconnect and gets the recent output replayed. Sessions end when the shell exits, when
 * the user closes them, or after sitting idle with no client attached. Clients attach with a single-use, short-lived ticket that only
 * an authenticated desktop-app request can mint (WebSockets cannot carry the Authorization header).
 */
import crypto from "node:crypto";
import { spawnPty, terminalEnv, userShell, type Pty } from "./pty.js";
import type { WsConn } from "./ws.js";

export interface TermSessionInfo { id: string; kind: "host" | "container"; title: string; cwd?: string; containerId?: string; backend: "bun" | "script"; pid?: number; createdAt: number; lastActivity: number; attached: number; exited: boolean; exitCode: number | null }
interface Session { info: TermSessionInfo; pty: Pty; scrollback: Buffer[]; bytes: number; clients: Set<WsConn>; cols: number; rows: number }

export interface TerminalHubOptions { maxSessions?: number; idleMs?: number; scrollbackBytes?: number; ticketTtlMs?: number }

export class TerminalError extends Error { constructor(public status: number, message: string) { super(message); } }

/** Single-use, short-lived tickets for opening a WebSocket, bound to the origin that asked (shared with the emulated machines' screens). */
export class Tickets {
  private tickets = new Map<string, { target: string; origin: string | null; expires: number }>();
  constructor(private ttl = 30_000, private what = "terminal") {}
  issue(target: string, origin: string | null): { ticket: string; expiresAt: number } {
    const now = Date.now(); for (const [k, t] of this.tickets) if (t.expires < now) this.tickets.delete(k);
    const ticket = crypto.randomBytes(24).toString("hex"); const expiresAt = now + this.ttl;
    this.tickets.set(ticket, { target, origin, expires: expiresAt });
    return { ticket, expiresAt };
  }
  /** Validate and consume a ticket. Throws TerminalError(401/403). */
  redeem(ticket: string | null, origin: string | null): string {
    const t = ticket ? this.tickets.get(ticket) : undefined;
    if (!t || !/^[a-f0-9]{48}$/.test(ticket!)) throw new TerminalError(401, `Missing or invalid ${this.what} ticket.`);
    this.tickets.delete(ticket!);
    if (t.expires < Date.now()) throw new TerminalError(401, `The ${this.what} ticket expired; reconnect.`);
    if ((t.origin ?? null) !== (origin ?? null)) throw new TerminalError(403, "This ticket was issued to a different origin.");
    return t.target;
  }
}

export class TerminalHub {
  private sessions = new Map<string, Session>();
  private tickets: Tickets;
  private timer: NodeJS.Timeout;
  readonly max: number; readonly idleMs: number; private scrollMax: number;
  constructor(o: TerminalHubOptions = {}) {
    this.max = o.maxSessions ?? 8; this.idleMs = o.idleMs ?? 30 * 60_000; this.scrollMax = o.scrollbackBytes ?? 256_000; this.tickets = new Tickets(o.ticketTtlMs);
    this.timer = setInterval(() => this.sweep(), Math.min(60_000, Math.max(250, this.idleMs / 4))); this.timer.unref();
  }

  list(): TermSessionInfo[] { return [...this.sessions.values()].map((s) => ({ ...s.info, attached: s.clients.size })); }
  get(id: string) { const s = this.sessions.get(id); if (!s) throw new TerminalError(404, "No such terminal session (it may have ended)."); return s; }

  /** Start a session: `host` runs the user's login shell in `cwd`; `container` runs the given argv (e.g. `docker exec -it … bash`). */
  create(o: { kind: "host" | "container"; cwd?: string; cols?: number; rows?: number; file?: string; args?: string[]; title?: string; containerId?: string; env?: Record<string, string> }): TermSessionInfo {
    if ([...this.sessions.values()].filter((s) => !s.info.exited).length >= this.max) throw new TerminalError(429, `Too many open terminals (limit ${this.max}). Close one first.`);
    const shell = userShell();
    const file = o.file ?? shell; const args = o.args ?? ["-il"];
    const cols = o.cols ?? 100, rows = o.rows ?? 30;
    const pty = spawnPty({ file, args, cwd: o.cwd, cols, rows, env: terminalEnv({ ...(o.env ?? {}), ...(o.kind === "host" ? { SHELL: shell } : {}) }) });
    const id = crypto.randomBytes(8).toString("hex"); const now = Date.now();
    const s: Session = { info: { id, kind: o.kind, title: o.title ?? (o.kind === "host" ? shell.split("/").pop()! : "container"), cwd: o.cwd, containerId: o.containerId, backend: pty.backend, pid: pty.pid, createdAt: now, lastActivity: now, attached: 0, exited: false, exitCode: null }, pty, scrollback: [], bytes: 0, clients: new Set(), cols, rows };
    pty.onData((d) => {
      const b = Buffer.from(d); s.info.lastActivity = Date.now();
      s.scrollback.push(b); s.bytes += b.length; while (s.bytes > this.scrollMax && s.scrollback.length > 1) s.bytes -= s.scrollback.shift()!.length;
      for (const c of s.clients) if (c.buffered < 8_000_000) c.sendBinary(b);
    });
    pty.onExit((code) => {
      s.info.exited = true; s.info.exitCode = code; s.info.lastActivity = Date.now();
      for (const c of s.clients) { c.sendText(JSON.stringify({ type: "exit", code })); c.close(1000, "shell exited"); }
      // keep the record briefly so a reconnecting page can read the exit, then forget it
      setTimeout(() => { if (this.sessions.get(id) === s) this.sessions.delete(id); }, 60_000).unref();
    });
    this.sessions.set(id, s);
    return { ...s.info };
  }

  /** A single-use ticket (valid `ticketTtlMs`) for attaching to a session, bound to the requesting page's origin. */
  ticket(sessionId: string, origin: string | null): { ticket: string; expiresAt: number } {
    this.get(sessionId); return this.tickets.issue(sessionId, origin);
  }

  /** Validate and consume a ticket. Throws TerminalError(401/403/404). */
  redeem(ticket: string | null, origin: string | null): Session { return this.get(this.tickets.redeem(ticket, origin)); }

  /** Wire a WebSocket to a session. Protocol: server→client binary = terminal output, text = JSON {type:"hello"|"exit"};
   *  client→server text JSON {type:"input",data} | {type:"resize",cols,rows} | {type:"close"}. */
  attach(s: Session, ws: WsConn) {
    s.clients.add(ws);
    ws.sendText(JSON.stringify({ type: "hello", session: { ...s.info, attached: s.clients.size } }));
    if (s.scrollback.length) ws.sendBinary(Buffer.concat(s.scrollback));
    if (s.info.exited) { ws.sendText(JSON.stringify({ type: "exit", code: s.info.exitCode })); ws.close(1000, "shell exited"); return; }
    ws.onText((txt) => {
      let m: any; try { m = JSON.parse(txt); } catch { return; }
      s.info.lastActivity = Date.now();
      if (m?.type === "input" && typeof m.data === "string") s.pty.write(m.data.slice(0, 1_000_000));
      else if (m?.type === "resize") { s.cols = Number(m.cols) || s.cols; s.rows = Number(m.rows) || s.rows; s.pty.resize(s.cols, s.rows); }
      else if (m?.type === "close") this.close(s.info.id);
    });
    ws.onBinary((b) => { s.info.lastActivity = Date.now(); s.pty.write(b); });
    ws.onClose(() => { s.clients.delete(ws); s.info.lastActivity = Date.now(); });
  }

  close(id: string): boolean { const s = this.sessions.get(id); if (!s) return false; if (!s.info.exited) s.pty.kill("SIGHUP"); else this.sessions.delete(id); for (const c of s.clients) c.close(1000, "closed"); return true; }

  /** Ends sessions with no client attached and no output/input for `idleMs`. */
  sweep() { const now = Date.now(); for (const s of this.sessions.values()) if (!s.info.exited && s.clients.size === 0 && now - s.info.lastActivity > this.idleMs) this.close(s.info.id); }

  async closeAll() { clearInterval(this.timer); for (const id of [...this.sessions.keys()]) this.close(id); await new Promise((r) => setTimeout(r, 100)); }
}
