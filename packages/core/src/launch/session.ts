/** The app's side of the conversation with launch-frame.html. The frame has an opaque origin, so messages are matched by window, not origin. */
import type { LaunchPayload, LaunchSaves } from "./prepare.js";

/** No allow-same-origin: the program can never reach this app's page, storage or cookies. */
export const LAUNCH_SANDBOX = "allow-scripts allow-modals allow-pointer-lock";
const PLAIN: Record<string, string> = { " ": "Space", "\n": "Enter", "\t": "Tab", "\b": "Backspace", "-": "Minus", "=": "Equal", "[": "BracketLeft", "]": "BracketRight", "\\": "Backslash", ";": "Semicolon", "'": "Quote", "`": "Backquote", ",": "Comma", ".": "Period", "/": "Slash" };
const SHIFTED: Record<string, string> = { ")": "Digit0", "!": "Digit1", "@": "Digit2", "#": "Digit3", $: "Digit4", "%": "Digit5", "^": "Digit6", "&": "Digit7", "*": "Digit8", "(": "Digit9", _: "Minus", "+": "Equal", "{": "BracketLeft", "}": "BracketRight", "|": "Backslash", ":": "Semicolon", '"': "Quote", "~": "Backquote", "<": "Comma", ">": "Period", "?": "Slash" };
/** The key that types a character on a US keyboard. A phone's curly quotes and long dashes count as the plain ones. */
export function keyFor(ch: string): { code: string; shift: boolean } | null {
  const c = ({ "\u2018": "'", "\u2019": "'", "\u201c": '"', "\u201d": '"', "\u2013": "-", "\u2014": "-", "\u00a0": " " } as Record<string, string>)[ch] ?? ch;
  if (/^[a-z]$/i.test(c)) return { code: `Key${c.toUpperCase()}`, shift: c !== c.toLowerCase() }; if (/^\d$/.test(c)) return { code: `Digit${c}`, shift: false };
  if (Object.hasOwn(PLAIN, c)) return { code: PLAIN[c]!, shift: false }; return Object.hasOwn(SHIFTED, c) ? { code: SHIFTED[c]!, shift: true } : null;
}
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
  private typing: Promise<unknown> = Promise.resolve();
  /** Types text as a US keyboard would, one key after another. Characters that keyboard has no key for are left out. */
  type(text: string): Promise<unknown> { const keys = [...text].map(keyFor).filter((k) => k !== null); return (this.typing = this.typing.then(async () => { for (const k of keys) { if (k.shift) this.key("ShiftLeft", true); this.key(k.code, true); await new Promise((r) => setTimeout(r, 35)); this.key(k.code, false); if (k.shift) this.key("ShiftLeft", false); await new Promise((r) => setTimeout(r, 15)); } })); }
  focus() { this.frame.focus(); this.frame.contentWindow?.focus(); }
  dispose() { window.removeEventListener("message", this.on); for (const p of this.pending.values()) { clearTimeout(p.t); p.no(new Error("The program was closed")); } this.pending.clear(); }
}
