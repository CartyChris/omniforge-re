// Run with `bun` by terminal.test.ts: exercises the native Bun PTY backend (the one the compiled desktop engine uses).
import { spawnPty } from "../../src/bridge/pty";

const p = spawnPty({ file: "/bin/bash", args: ["--noprofile", "--norc", "-i"], cols: 80, rows: 24, backend: "bun", env: { PATH: process.env.PATH ?? "/usr/bin:/bin", TERM: "xterm-256color", PS1: "$ " } });
let out = "";
p.onData((d) => { out += new TextDecoder().decode(d); });
const wait = (re: RegExp) => new Promise<void>((res, rej) => { const t = Date.now(); const i = setInterval(() => { if (re.test(out)) { clearInterval(i); res(); } else if (Date.now() - t > 8000) { clearInterval(i); rej(new Error("timeout " + re + " " + JSON.stringify(out.slice(-300)))); } }, 20); });
p.write("echo $((6*7))\n"); await wait(/[\r\n]42\r?\n/);
p.resize(132, 43); p.write("stty size\n"); await wait(/43 132/);
p.write("sleep 30\n"); await new Promise((r) => setTimeout(r, 300)); p.write("\x03"); p.write("echo after-int\n"); await wait(/[\r\n]after-int/);
const code = await new Promise<number | null>((res) => { p.onExit(res); p.write("exit 7\n"); });
console.log(JSON.stringify({ backend: p.backend, code, ok: true }));
process.exit(0);
