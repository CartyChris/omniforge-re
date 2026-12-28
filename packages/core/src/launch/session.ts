/** The app's side of the conversation with launch-frame.html. The frame has an opaque origin, so messages are matched by window, not origin. */
import type { LaunchPayload, LaunchSaves } from "./prepare.js";

/** No allow-same-origin: the program can never reach this app's page, storage or cookies. */
export const LAUNCH_SANDBOX = "allow-scripts allow-modals allow-pointer-lock";
export interface SessionEvents { onStatus?(text: string): void; onStarted?(can: string[]): void; onError?(text: string): void; onExit?(): void; onLog?(text: string): void; onWebStore?(data: Record<string, string>): void }
export class LaunchSession {
  private pending = new Map<string, { ok: (v: any) => void; no: (e: Error) => void; t: ReturnType<typeof setTimeout> }>(); private n = 0; private sent = false; can: string[] = [];
  constructor(private frame: HTMLIFrameElement, private payload: LaunchPayload, private ev: SessionEvents) { window.addEventListener("message", this.on); }
  private post(m: unknown, transfer: Transferable[] = []) { this.frame.contentWindow?.postMessage(m, "*", transfer); }
  private on = (e: MessageEvent) => {
    if (e.source !== this.frame.contentWindow || e.data?.source !== "omniforge-launch") return; const d = e.data;
    if (d.type === "ready") {
      if (this.sent) return; this.sent = true;
      // moved, not copied: a disk or the Windows files can be 100 MB and more
      const { files, options, engine, webStore } = this.payload; const move = new Set<Transferable>(); const add = (v: unknown) => { if (v instanceof Uint8Array) move.add(v.buffer as ArrayBuffer); else if (v instanceof ArrayBuffer) move.add(v); else if (Array.isArray(v)) v.forEach(add); else if (v && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype) Object.values(v).forEach(add); };
      add(files); add(options); this.post({ type: "omniforge-launch", engine, files, options, webStore }, [...move]); this.payload = { engine, files: [], options: {} };
    } else if (d.type === "reply") { const p = this.pending.get(String(d.id)); if (!p) return; this.pending.delete(String(d.id)); clearTimeout(p.t); if (d.error) p.no(new Error(String(d.error).slice(0, 500))); else p.ok(d.data); }
    else if (d.type === "status") this.ev.onStatus?.(String(d.text).slice(0, 200));
    else if (d.type === "log") this.ev.onLog?.(String(d.text).slice(0, 500));
    else if (d.type === "started") { this.can = Array.isArray(d.can) ? d.can.map(String) : []; this.ev.onStarted?.(this.can); }
    else if (d.type === "error") this.ev.onError?.(String(d.text).slice(0, 500));
    else if (d.type === "exit") this.ev.onExit?.();
    else if (d.type === "webstore" && d.data && typeof d.data === "object") { const out: Record<string, string> = {}; let size = 0; for (const [k, v] of Object.entries(d.data)) { size += k.length + String(v).length; if (size > 5_000_000) break; out[k] = String(v); } this.ev.onWebStore?.(out); }
  };
  private ask<T>(cmd: string, extra: Record<string, unknown> = {}, timeoutMs = 60_000): Promise<T> {
    return new Promise((ok, no) => { const id = String(++this.n); const t = setTimeout(() => { this.pending.delete(id); no(new Error("The program did not answer")); }, timeoutMs); this.pending.set(id, { ok, no, t }); this.post({ type: "omniforge-launch-command", id, cmd, ...extra }); });
  }
  save(only?: ("state" | "sram" | "files")[]): Promise<LaunchSaves> { return this.ask("save", only ? { only } : {}, 180_000); }
  disk(): Promise<{ disk: Uint8Array }> { return this.ask("disk", {}, 180_000); }
  loadState(data: Uint8Array): Promise<void> { return this.ask("loadState", { data }); }
  text(): Promise<string> { return this.ask("text"); }
  shot(): Promise<string> { return this.ask("shot"); }
  run(cmd: "pause" | "resume" | "reset" | "lock"): Promise<void> { return this.ask(cmd); }
  key(code: string, down: boolean) { this.post({ type: "omniforge-launch-command", cmd: "key", code, down }); }
  async tap(...codes: string[]) { for (const c of codes) this.key(c, true); await new Promise((r) => setTimeout(r, 90)); for (const c of codes.reverse()) this.key(c, false); }
  focus() { this.frame.focus(); this.frame.contentWindow?.focus(); }
  dispose() { window.removeEventListener("message", this.on); for (const p of this.pending.values()) { clearTimeout(p.t); p.no(new Error("The program was closed")); } this.pending.clear(); }
}
