/**
 * Host-runtime bridge for the in-browser Linux sandbox (pure, isomorphic).
 *
 * Inside the VM, `python hello.py` (and node, rustc, go, gcc …) is a tiny shell wrapper around `omni`. It writes a
 * request to the serial line — marker lines plus base64 (BusyBox `uuencode -m`), so any bytes survive — and then reads
 * the reply from the same tty with echo off. The page cuts the request out of the serial stream (it never reaches the
 * terminal), runs the code with a host runner (the browser runtimes), and types the reply back.
 *
 * Wire format, guest → host (one item per line; base64 lines can never contain '@', so markers cannot collide):
 *   @@OMNI-REQ <id>
 *   K <kind>                    "run" (default) or "file" (a download)
 *   L <lang>
 *   E <b64 entry path>
 *   D <b64 cwd>
 *   A <b64 arg>                 repeated, in order
 *   F <b64 relative path>       followed by a uuencode -m block: begin-base64 … / lines / ====
 *   S                           followed by a uuencode -m block holding stdin
 *   H <sha256 hex>              (file downloads) the guest's sha256sum of the file
 *   @@OMNI-END <id>
 *
 * host → guest:
 *   @@OMNI-RES <id>
 *   begin-base64 644 o / … / ====        stdout
 *   begin-base64 644 e / … / ====        stderr
 *   X <exit code>
 *   @@OMNI-DONE <id>
 */

export interface HostRunRequest { lang: string; entry: string; files: Record<string, Uint8Array>; args: string[]; stdin?: string }
export interface HostRunResult { stdout: string; stderr: string; code: number }
export type HostRunner = (req: HostRunRequest) => Promise<HostRunResult>;

export interface BridgeRequest extends HostRunRequest { id: string; kind: "run" | "file"; cwd: string; stdinBytes?: Uint8Array; sha256?: string }

export const REQ_MARK = "@@OMNI-REQ ";
export const END_MARK = "@@OMNI-END ";

const te = new TextEncoder();
const td = new TextDecoder();

export function toBase64(bytes: Uint8Array): string {
  const g = globalThis as unknown as { Buffer?: { from(b: Uint8Array): { toString(e: string): string } }; btoa?: (s: string) => string };
  if (g.Buffer) return g.Buffer.from(bytes).toString("base64");
  let bin = ""; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return g.btoa!(bin);
}
export function fromBase64(b64: string): Uint8Array {
  const clean = b64.replace(/[^A-Za-z0-9+/=]/g, "");
  const g = globalThis as unknown as { Buffer?: { from(s: string, e: string): Uint8Array }; atob?: (s: string) => string };
  if (g.Buffer) return new Uint8Array(g.Buffer.from(clean, "base64"));
  const bin = g.atob!(clean); const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
const b64s = (s: string) => toBase64(te.encode(s));
const unb64s = (s: string) => td.decode(fromBase64(s));

/** A `uuencode -m` style block (what BusyBox prints and what its uudecode reads). */
export function uuBlock(name: string, bytes: Uint8Array, mode = "644"): string {
  const lines = toBase64(bytes).match(/.{1,76}/g) ?? [];
  return [`begin-base64 ${mode} ${name}`, ...lines, "===="].join("\n");
}

/** Text the guest helper writes for a request (used by tests and to document the format; the guest builds it in sh). */
export function encodeBridgeRequest(id: string, r: Partial<BridgeRequest> & { lang: string }): string {
  const out = [`${REQ_MARK}${id}`, `K ${r.kind ?? "run"}`, `L ${r.lang}`, `E ${b64s(r.entry ?? "")}`, `D ${b64s(r.cwd ?? "/root/work")}`];
  for (const a of r.args ?? []) out.push(`A ${b64s(a)}`);
  for (const [p, bytes] of Object.entries(r.files ?? {})) out.push(`F ${b64s(p)}`, uuBlock("f", bytes));
  if (r.stdinBytes ?? r.stdin !== undefined) out.push("S", uuBlock("s", r.stdinBytes ?? te.encode(r.stdin!)));
  if (r.sha256) out.push(`H ${r.sha256}`);
  out.push(`${END_MARK}${id}`);
  return `\n${out.join("\n")}\n`;
}

/** Parse the lines between the REQ and END markers (CRs already removed). */
export function parseBridgeRequest(id: string, lines: string[]): BridgeRequest {
  const req: BridgeRequest = { id, kind: "run", lang: "", entry: "", cwd: "", args: [], files: {} };
  let block: { target: "file" | "stdin"; name: string; b64: string[]; open: boolean } | null = null;
  const finish = () => {
    if (!block) return;
    const bytes = fromBase64(block.b64.join(""));
    if (block.target === "file") req.files[block.name] = bytes; else { req.stdinBytes = bytes; req.stdin = td.decode(bytes); }
    block = null;
  };
  for (const raw of lines) {
    const line = raw.replace(/\r/g, "");
    if (block) {
      if (!block.open) { if (line.startsWith("begin-base64")) block.open = true; continue; }
      if (line === "====") { finish(); continue; }
      block.b64.push(line.trim()); continue;
    }
    const tag = line.slice(0, 1); const val = line.slice(2);
    if (tag === "K") req.kind = val.trim() === "file" ? "file" : "run";
    else if (tag === "L") req.lang = val.trim();
    else if (tag === "E") req.entry = unb64s(val);
    else if (tag === "D") req.cwd = unb64s(val);
    else if (tag === "A") req.args.push(unb64s(val));
    else if (tag === "F") block = { target: "file", name: unb64s(val), b64: [], open: false };
    else if (tag === "S") block = { target: "stdin", name: "", b64: [], open: false };
    else if (tag === "H") req.sha256 = val.trim().toLowerCase();
  }
  finish();
  return req;
}

/** Text the page types into the VM to answer request `id`. */
export function encodeBridgeResponse(id: string, r: HostRunResult): string {
  const code = Number.isFinite(r.code) ? Math.max(0, Math.min(255, Math.trunc(r.code))) : 1;
  return [`@@OMNI-RES ${id}`, uuBlock("o", te.encode(r.stdout ?? "")), uuBlock("e", te.encode(r.stderr ?? "")), `X ${code}`, `@@OMNI-DONE ${id}`, ""].join("\n");
}

/** What the guest helper does with a response (mirrors its awk + uudecode; used by tests). */
export function decodeBridgeResponse(id: string, text: string): HostRunResult | undefined {
  const lines = text.replace(/\r/g, "").split("\n");
  const s = lines.indexOf(`@@OMNI-RES ${id}`); const e = lines.indexOf(`@@OMNI-DONE ${id}`, s + 1);
  if (s < 0 || e < 0) return undefined;
  const res: HostRunResult = { stdout: "", stderr: "", code: 1 };
  let cur: string[] | null = null; let which = "";
  for (const line of lines.slice(s + 1, e)) {
    if (cur) { if (line === "====") { (res as unknown as Record<string, string>)[which] = td.decode(fromBase64(cur.join(""))); cur = null; } else cur.push(line); continue; }
    if (line.startsWith("begin-base64 644 o")) { cur = []; which = "stdout"; }
    else if (line.startsWith("begin-base64 644 e")) { cur = []; which = "stderr"; }
    else if (line.startsWith("X ")) res.code = Number(line.slice(2));
  }
  return res;
}

/**
 * Splits the VM's serial output into what the terminal should show and bridge requests (which it hides).
 * Feed it chunks as they arrive; it copes with markers split across chunks.
 */
export class BridgeDemux {
  private line = "";            // the current, not yet terminated line while not capturing
  private capturing: { id: string; lines: string[]; partial: string } | null = null;
  private atLineStart = true;
  /** Requests larger than this are dropped (and reported) rather than buffered forever. */
  private maxRequestBytes: number;
  private captured = 0;
  constructor(maxRequestBytes = 64 * 1024 * 1024) { this.maxRequestBytes = maxRequestBytes; }

  feed(chunk: string): { display: string; requests: BridgeRequest[]; errors: string[] } {
    let display = ""; const requests: BridgeRequest[] = []; const errors: string[] = [];
    for (let i = 0; i < chunk.length; i++) {
      const ch = chunk[i]!;
      if (this.capturing) {
        const c = this.capturing;
        if (ch === "\n") {
          const l = c.partial.replace(/\r/g, ""); c.partial = "";
          if (l === `${END_MARK}${c.id}`) {
            try { requests.push(parseBridgeRequest(c.id, c.lines)); } catch (e) { errors.push(`bad bridge request ${c.id}: ${(e as Error).message}`); }
            this.capturing = null; this.atLineStart = true; this.captured = 0;
          } else if (l.startsWith(REQ_MARK)) { // a new request started: the previous one was cut off (helper killed)
            errors.push(`bridge request ${c.id} was interrupted`); this.capturing = { id: l.slice(REQ_MARK.length).trim(), lines: [], partial: "" }; this.captured = 0;
          } else { c.lines.push(l); this.captured += l.length + 1; }
          if (this.capturing && this.captured > this.maxRequestBytes) { errors.push(`bridge request ${this.capturing.id} exceeded ${this.maxRequestBytes} bytes`); this.capturing = null; this.captured = 0; }
        } else c.partial += ch;
        continue;
      }
      if (this.atLineStart || this.line) {
        // hold back a line while it could still be a request marker
        this.line += ch;
        const l = this.line.replace(/\r/g, "");
        if (ch === "\n") {
          const body = l.slice(0, -1);
          if (body.startsWith(REQ_MARK)) { this.capturing = { id: body.slice(REQ_MARK.length).trim(), lines: [], partial: "" }; this.captured = 0; }
          else display += this.line;
          this.line = ""; this.atLineStart = true; continue;
        }
        if (REQ_MARK.startsWith(l) || l.startsWith(REQ_MARK)) continue; // still a candidate
        display += this.line; this.line = ""; this.atLineStart = false; continue;
      }
      display += ch;
      if (ch === "\n") this.atLineStart = true;
    }
    return { display, requests, errors };
  }
}

/** Wrapper name in the VM → language id understood by the host runner. `compile` wrappers build-and-run in one go. */
export const GUEST_WRAPPERS: Record<string, { lang: string; compile?: boolean; skip?: string[] }> = {
  python: { lang: "python" }, python3: { lang: "python" },
  node: { lang: "javascript" }, nodejs: { lang: "javascript" }, deno: { lang: "javascript", skip: ["run"] }, bun: { lang: "javascript", skip: ["run"] },
  "ts-node": { lang: "typescript" }, tsx: { lang: "typescript" },
  ruby: { lang: "ruby" }, php: { lang: "php" }, perl: { lang: "perl" },
  rustc: { lang: "rust", compile: true }, "cargo-run": { lang: "rust", compile: true },
  go: { lang: "go", compile: true, skip: ["run"] },
  gcc: { lang: "c", compile: true }, cc: { lang: "c", compile: true }, clang: { lang: "c", compile: true },
  "g++": { lang: "cpp", compile: true }, "c++": { lang: "cpp", compile: true }, "clang++": { lang: "cpp", compile: true },
  zig: { lang: "zig", compile: true, skip: ["run"] },
  sqlite3: { lang: "sql" },
};

/** The guest-side helper (BusyBox sh). Installed at boot as /usr/local/bin/omni. */
export const GUEST_HELPER = String.raw`#!/bin/sh
# omni: run code on the OmniForge host runtimes (browser) from inside this VM, over the serial line.
# usage: omni run <lang> [file] [args...]   |   omni send <file>   |   <wrapper> file [args...]
T=/dev/ttyS0
b64() { printf %s "$1" | uuencode -m x | sed '1d;$d' | tr -d '\n'; }
newid() { head -c 6 /dev/urandom | hexdump -e '6/1 "%02x"'; }
reply() { # $1=id $2=tmpdir: read the host's answer from the tty
  awk -v id="$1" -v d="$2" '
    $0 == "@@OMNI-RES " id { on = 1; next }
    !on { next }
    $0 == "@@OMNI-DONE " id { exit }
    /^X / { print substr($0, 3) > (d "/code"); next }
    /^begin-base64 644 o/ { f = d "/o.b64" }
    /^begin-base64 644 e/ { f = d "/e.b64" }
    f != "" { print > f; if ($0 == "====") { close(f); f = "" } }
  ' < $T
}
finish() { stty echo < $T 2>/dev/null; rm -rf "$tmp"; }
[ -c $T ] || { echo "omni: no serial line ($T)" >&2; exit 127; }
cmd="$1"; shift 2>/dev/null
case "$cmd" in
  run) lang="$1"; shift ;;
  send) [ -f "$1" ] || { echo "omni send: no such file: $1" >&2; exit 1; }
        id=$(newid); h=$(sha256sum "$1" | cut -d' ' -f1)
        { printf '\n@@OMNI-REQ %s\nK file\nL file\nE %s\nD %s\nH %s\nF %s\n' "$id" "$(b64 "$1")" "$(b64 "$PWD")" "$h" "$(b64 "$1")"
          uuencode -m f < "$1"; printf '@@OMNI-END %s\n' "$id"; } > $T
        exit 0 ;;
  *) echo "usage: omni run <lang> [file] [args...] | omni send <file>" >&2; exit 2 ;;
esac
[ -n "$lang" ] || { echo "omni: which language?" >&2; exit 2; }
id=$(newid); tmp=/tmp/omni.$id; mkdir -p "$tmp"
trap 'finish; exit 130' INT TERM
entry=""
if [ "$1" = "-c" ] && [ -n "$2" ]; then printf '%s\n' "$2" > "$tmp/main"; entry="__omni_c"; shift 2; cp "$tmp/main" "$tmp/__omni_c"; fi
if [ -z "$entry" ]; then
  while [ $# -gt 0 ]; do case "$1" in -o) shift 2 ;; -*) shift ;; *) entry="$1"; shift; break ;; esac; done
fi
[ -n "$entry" ] || { echo "omni: interactive $lang is not available over the bridge - pass a file (e.g. $lang main.x) or -c 'code'" >&2; rm -rf "$tmp"; exit 2; }
if [ "$entry" != "__omni_c" ] && [ ! -f "$entry" ]; then echo "omni: $entry: no such file" >&2; rm -rf "$tmp"; exit 2; fi
stdin_file=""
if [ ! -t 0 ]; then cat > "$tmp/stdin"; stdin_file="$tmp/stdin"; fi
stty -echo < $T 2>/dev/null
{
  printf '\n@@OMNI-REQ %s\nK run\nL %s\nE %s\nD %s\n' "$id" "$lang" "$(b64 "$entry")" "$(b64 "$PWD")"
  for a in "$@"; do printf 'A %s\n' "$(b64 "$a")"; done
  if [ "$entry" = "__omni_c" ]; then printf 'F %s\n' "$(b64 __omni_c)"; uuencode -m f < "$tmp/__omni_c"; fi
  n=0
  for f in "$entry" *; do
    [ -f "$f" ] || continue
    [ "$f" = "$entry" ] && [ $n -gt 0 ] && continue
    s=$(wc -c < "$f"); [ "$s" -le 4194304 ] || continue
    n=$((n + 1)); [ $n -le 64 ] || break
    printf 'F %s\n' "$(b64 "$f")"; uuencode -m f < "$f"
  done
  if [ -n "$stdin_file" ]; then echo S; uuencode -m s < "$stdin_file"; fi
  printf '@@OMNI-END %s\n' "$id"
} > $T
reply "$id" "$tmp"
code=1; [ -f "$tmp/code" ] && code=$(cat "$tmp/code")
[ -f "$tmp/o.b64" ] && uudecode -o "$tmp/o" "$tmp/o.b64" && cat "$tmp/o"
[ -f "$tmp/e.b64" ] && uudecode -o "$tmp/e" "$tmp/e.b64" && cat "$tmp/e" >&2
finish
exit "$code"
`;

/** Shell text that installs `omni` and its wrappers (run once per boot through the upload path). */
export function guestWrapperScript(name: string): string {
  const w = GUEST_WRAPPERS[name]; if (!w) throw new Error(`no wrapper ${name}`);
  const skip = (w.skip ?? []).map((s) => `[ "$1" = ${s} ] && shift\n`).join("");
  return `#!/bin/sh\n# ${name} -> OmniForge host runtime (${w.lang}${w.compile ? ", builds and runs in one step; no binary is written here" : ""})\n${skip}exec omni run ${w.lang} "$@"\n`;
}
