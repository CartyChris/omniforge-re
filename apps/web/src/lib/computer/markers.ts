/**
 * Running a command in an interactive terminal and knowing when it ended, with its output and exit status.
 *
 * The command is typed into a real shell (the user watches it happen), wrapped between two markers the shell prints:
 *
 *   printf '\036OFB:%s\036\n' NONCE; { COMMAND
 *   }; printf '\036OFE:%s:%d\036\n' NONCE "$?"
 *
 * The terminal echoes what was typed, but the echo holds the printf FORMAT ("OFE:%s:%d"), never the printed marker
 * ("OFE:<nonce>:<digits>"), so only the shell's own output can match. The shell reads the whole compound command before it
 * runs it, so continuation prompts and the echo come before the begin marker: what lies between the markers is the
 * command's own output. `$?` after the brace group is the command's exit status. RS (\036) keeps the markers apart from
 * anything a program would print.
 */

export const MARK = "\x1e";

/** A random token for one command (letters and digits only: it is spliced into a shell command line). */
export function makeNonce(random: () => number = Math.random): string {
  let s = "";
  for (let i = 0; i < 12; i++) s += "abcdefghijklmnopqrstuvwxyz0123456789"[Math.floor(random() * 36)]!;
  return s;
}

/** The text to type into a POSIX shell (ash, bash, dash) to run `command` between the markers. Ends with a newline. */
export function wrapCommand(command: string, nonce: string): string {
  if (!/^[a-z0-9]+$/i.test(nonce)) throw new Error("bad nonce");
  const body = command.replace(/\r\n?/g, "\n").replace(/\n+$/, "");
  return `printf '\\036OFB:%s\\036\\n' ${nonce}; { ${body}\n}; printf '\\036OFE:%s:%d\\036\\n' ${nonce} "$?"\n`;
}

/** Remove terminal control sequences (colours, cursor moves, OSC titles, bracketed paste) and normalise line ends. */
export function stripAnsi(s: string): string {
  return s
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "") // OSC … BEL / ST
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "") // CSI
    .replace(/\x1b[PX^_][^\x1b]*\x1b\\/g, "") // DCS, SOS, PM, APC
    .replace(/\x1b[@-Z\\-_]/g, "") // other two-byte escapes
    .replace(/\r+\n/g, "\n")
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1d\x1f\x7f]/g, "") // other C0 controls (keeps \t, \n, \r and the RS markers)
    .replace(/\r/g, "\n");
}

export type MarkedResult =
  | { state: "pending"; started: boolean; output: string }
  | { state: "done"; output: string; exitCode: number };

/**
 * Parse terminal output (everything since the command was typed) for the markers of `nonce`.
 * pending: the end marker has not arrived; `output` is what the command printed so far (empty before it started).
 */
export function parseMarked(raw: string, nonce: string): MarkedResult {
  const text = stripAnsi(raw);
  const begin = `${MARK}OFB:${nonce}${MARK}`;
  const b = text.indexOf(begin);
  if (b < 0) return { state: "pending", started: false, output: "" };
  const after = text.slice(b + begin.length).replace(/^\n/, "");
  const end = new RegExp(`${MARK}OFE:${nonce}:(\\d+)${MARK}`).exec(after);
  if (!end) return { state: "pending", started: true, output: after };
  return { state: "done", output: after.slice(0, end.index).replace(/\n$/, ""), exitCode: Number(end[1]) };
}

/** Has the end marker of `nonce` arrived? Cheap (no control sequences are stripped), for a command that prints megabytes. */
export const hasEndMarker = (raw: string, nonce: string): boolean => raw.lastIndexOf(`${MARK}OFE:${nonce}:`) >= 0;

/** Keys an agent (or a test) can press in a terminal, as the bytes a terminal sends for them. */
export const KEY_SEQUENCES: Readonly<Record<string, string>> = Object.freeze({
  enter: "\r", return: "\r", tab: "\t", escape: "\x1b", esc: "\x1b", backspace: "\x7f", delete: "\x1b[3~", space: " ",
  up: "\x1b[A", down: "\x1b[B", right: "\x1b[C", left: "\x1b[D", home: "\x1b[H", end: "\x1b[F", pageup: "\x1b[5~", pagedown: "\x1b[6~",
  f1: "\x1bOP", f2: "\x1bOQ", f3: "\x1bOR", f4: "\x1bOS", f5: "\x1b[15~", f6: "\x1b[17~", f7: "\x1b[18~", f8: "\x1b[19~", f9: "\x1b[20~", f10: "\x1b[21~",
});

/** "ctrl+c", "Enter", "alt+x", "up" → the bytes to send, or null for a key we do not know. */
export function keySequence(key: string): string | null {
  if (key.length === 1) return key; // a printable character as typed ("A" stays upper case)
  const k = key.trim().toLowerCase().replace(/\s+/g, "").replace(/control/g, "ctrl").replace(/^c-(.)$/, "ctrl+$1");
  const m = /^(ctrl|alt)\+(.+)$/.exec(k);
  if (m) {
    const rest = m[2]!;
    if (m[1] === "alt") { const inner = keySequence(rest); return inner === null ? null : `\x1b${inner}`; }
    if (/^[a-z]$/.test(rest)) return String.fromCharCode(rest.charCodeAt(0) - 96);
    const special: Record<string, string> = { "@": "\x00", "[": "\x1b", "\\": "\x1c", "]": "\x1d", "^": "\x1e", _: "\x1f", space: "\x00", "?": "\x7f" };
    return special[rest] ?? null;
  }
  return KEY_SEQUENCES[k] ?? (k.length === 1 ? k : null);
}

const DOM_NAMED: Readonly<Record<string, string>> = {
  enter: "Enter", return: "Enter", tab: "Tab", escape: "Escape", esc: "Escape", backspace: "Backspace", delete: "Delete", space: "Space",
  up: "ArrowUp", down: "ArrowDown", left: "ArrowLeft", right: "ArrowRight", home: "Home", end: "End", pageup: "PageUp", pagedown: "PageDown",
  "-": "Minus", "=": "Equal", "[": "BracketLeft", "]": "BracketRight", ";": "Semicolon", "'": "Quote", ",": "Comma", ".": "Period", "/": "Slash", "\\": "Backslash", "`": "Backquote",
};
const DOM_MOD: Readonly<Record<string, string>> = { ctrl: "ControlLeft", alt: "AltLeft", shift: "ShiftLeft", meta: "MetaLeft", super: "MetaLeft" };

/**
 * The same key names as keySequence, as the DOM key codes a keyboard device would press (modifiers first), for a
 * program that reads the guest's keyboard device instead of a terminal: "ctrl+c" → ["ControlLeft", "KeyC"].
 */
export function domCodesFor(key: string): string[] | null {
  const parts = key.trim().toLowerCase().replace(/control/g, "ctrl").split("+").filter(Boolean);
  if (!parts.length) return null;
  const last = parts.pop()!; const codes: string[] = [];
  for (const m of parts) { const c = DOM_MOD[m]; if (!c) return null; codes.push(c); }
  let code: string | undefined;
  if (/^[a-z]$/.test(last)) code = `Key${last.toUpperCase()}`;
  else if (/^[0-9]$/.test(last)) code = `Digit${last}`;
  else if (/^f([1-9]|1[0-2])$/.test(last)) code = last.toUpperCase();
  else code = DOM_NAMED[last];
  return code ? [...codes, code] : null;
}

/** Cut long tool output in the middle, keeping its start and its end (errors are usually at the end). */
export function clipMiddleText(s: string, max = 12_000): string {
  if (s.length <= max) return s;
  const half = Math.floor((max - 60) / 2);
  return `${s.slice(0, half)}\n… [${s.length - 2 * half} characters cut] …\n${s.slice(-half)}`;
}
