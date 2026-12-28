/** A tiny raw WebSocket client for tests: full control over Host/Origin headers and access to the HTTP status of a rejected handshake. */
import crypto from "node:crypto";
import http from "node:http";
import type { Duplex } from "node:stream";

export interface TestWs { texts: string[]; output: () => string; sendJson(o: unknown): void; sendBinary(b: Uint8Array): void; /** everything received in binary frames so far */ bytes(): Buffer; close(): void; closed: Promise<void>; waitFor(re: RegExp, ms?: number): Promise<string>; waitText(pred: (s: string) => boolean, ms?: number): Promise<string> }

function frame(op: number, payload: Buffer): Buffer {
  const mask = crypto.randomBytes(4); const n = payload.length;
  const head = n < 126 ? Buffer.from([0x80 | op, 0x80 | n]) : Buffer.from([0x80 | op, 0x80 | 126, n >> 8, n & 255]);
  const body = Buffer.from(payload); for (let i = 0; i < body.length; i++) body[i]! ^= mask[i & 3]!;
  return Buffer.concat([head, mask, body]);
}

export function connectWs(port: number, path: string, headers: Record<string, string> = {}): Promise<{ status: number; body?: string; ws?: TestWs }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path, headers: { host: `127.0.0.1:${port}`, connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13", "sec-websocket-key": crypto.randomBytes(16).toString("base64"), ...headers } });
    req.on("response", (res) => { let b = ""; res.on("data", (d) => (b += d)); res.on("end", () => resolve({ status: res.statusCode ?? 0, body: b })); });
    req.on("error", reject);
    req.on("upgrade", (_res, socket: Duplex, head) => {
      let buf = Buffer.from(head); const texts: string[] = []; const bins: Buffer[] = []; const waiters = new Set<() => void>();
      let closedResolve!: () => void; const closed = new Promise<void>((r) => (closedResolve = r));
      const parse = () => {
        for (;;) {
          if (buf.length < 2) return; const op = buf[0]! & 15; let len = buf[1]! & 127; let off = 2;
          if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; } else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
          if (buf.length < off + len) return; const data = buf.subarray(off, off + len); buf = buf.subarray(off + len);
          if (op === 1) texts.push(data.toString("utf8")); else if (op === 2) bins.push(Buffer.from(data)); else if (op === 8) { socket.end(); }
          for (const w of waiters) w();
        }
      };
      socket.on("data", (d: Buffer) => { buf = Buffer.concat([buf, d]); parse(); });
      socket.on("close", () => { closedResolve(); for (const w of waiters) w(); });
      const output = () => Buffer.concat(bins).toString("utf8");
      const until = <T>(get: () => T | undefined, ms: number, what: string) => new Promise<T>((res, rej) => {
        const check = () => { const v = get(); if (v !== undefined) { waiters.delete(check); clearTimeout(t); res(v); } };
        const t = setTimeout(() => { waiters.delete(check); rej(new Error(`timed out waiting for ${what}; output so far: ${JSON.stringify(output().slice(-600))} texts: ${JSON.stringify(texts)}`)); }, ms);
        waiters.add(check); check();
      });
      const ws: TestWs = {
        texts, output, closed,
        sendJson: (o) => socket.write(frame(1, Buffer.from(JSON.stringify(o)))),
        sendBinary: (b) => socket.write(frame(2, Buffer.from(b))), bytes: () => Buffer.concat(bins),
        close: () => { socket.write(frame(8, Buffer.from([0x03, 0xe8]))); },
        waitFor: (re, ms = 10_000) => until(() => { const m = re.exec(output()); return m ? m[0] : undefined; }, ms, String(re)),
        waitText: (pred, ms = 10_000) => until(() => texts.find(pred), ms, "text message"),
      };
      parse();
      resolve({ status: 101, ws });
    });
    req.end();
  });
}
