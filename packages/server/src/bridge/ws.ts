/**
 * A minimal RFC 6455 WebSocket server endpoint on top of node:http's "upgrade" event (works the same under Node and the Bun-compiled engine;
 * no dependency). Supports text/binary frames, fragmentation, ping/pong, close handshake, client masking (required) and a frame size limit.
 */
import crypto from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

export interface WsConn {
  sendText(s: string): void;
  sendBinary(b: Uint8Array): void;
  close(code?: number, reason?: string): void;
  onText(cb: (s: string) => void): void;
  onBinary(cb: (b: Buffer) => void): void;
  onClose(cb: (code: number) => void): void;
  readonly open: boolean;
  /** Bytes queued in the socket (backpressure). */
  readonly buffered: number;
}

/** Reject an upgrade with a plain HTTP status (the browser sees a failed handshake). */
export function rejectUpgrade(socket: Duplex, status: number, message: string) {
  const text = { 400: "Bad Request", 401: "Unauthorized", 403: "Forbidden", 404: "Not Found", 429: "Too Many Requests" }[status] ?? "Error";
  try { socket.end(`HTTP/1.1 ${status} ${text}\r\nContent-Type: text/plain; charset=utf-8\r\nConnection: close\r\nContent-Length: ${Buffer.byteLength(message)}\r\n\r\n${message}`); } catch { /* gone */ }
  setTimeout(() => socket.destroy(), 1000).unref();
}

function frame(op: number, payload: Buffer): Buffer {
  const n = payload.length;
  const head = n < 126 ? Buffer.from([0x80 | op, n]) : n < 65536 ? Buffer.from([0x80 | op, 126, n >> 8, n & 255]) : (() => { const h = Buffer.alloc(10); h[0] = 0x80 | op; h[1] = 127; h.writeBigUInt64BE(BigInt(n), 2); return h; })();
  return Buffer.concat([head, payload]);
}

export function acceptWebSocket(req: IncomingMessage, socket: Duplex, head: Buffer, o: { maxMessageBytes?: number } = {}): WsConn | null {
  const key = req.headers["sec-websocket-key"];
  if (req.headers.upgrade?.toLowerCase() !== "websocket" || typeof key !== "string" || req.headers["sec-websocket-version"] !== "13") { rejectUpgrade(socket, 400, "Expected a WebSocket upgrade"); return null; }
  const accept = crypto.createHash("sha1").update(key + GUID).digest("base64");
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  const max = o.maxMessageBytes ?? 1_000_000;
  let buf: Buffer = head?.length ? Buffer.from(head) : Buffer.alloc(0);
  let open = true; let closeSent = false;
  let frag: { op: number; parts: Buffer[]; size: number } | null = null;
  const textCbs: ((s: string) => void)[] = []; const binCbs: ((b: Buffer) => void)[] = []; const closeCbs: ((c: number) => void)[] = [];
  let closedCode = 1006;
  const write = (b: Buffer) => { if (!socket.destroyed) socket.write(b); };
  const finish = () => { if (!open) return; open = false; for (const c of closeCbs) c(closedCode); };
  const close = (code = 1000, reason = "") => {
    if (!closeSent && !socket.destroyed) { closeSent = true; const r = Buffer.from(reason.slice(0, 100)); const p = Buffer.alloc(2 + r.length); p.writeUInt16BE(code, 0); r.copy(p, 2); write(frame(0x8, p)); }
    closedCode = code; setTimeout(() => socket.destroy(), 2000).unref(); finish();
  };
  const deliver = (op: number, data: Buffer) => { if (op === 1) { const s = data.toString("utf8"); for (const c of textCbs) c(s); } else for (const c of binCbs) c(data); };
  const parse = () => {
    for (;;) {
      if (!open) { buf = Buffer.alloc(0); return; } // closed or refused: nothing after that is read, delivered or kept
      if (buf.length < 2) return;
      const fin = (buf[0]! & 0x80) !== 0; const op = buf[0]! & 0x0f; const masked = (buf[1]! & 0x80) !== 0; let len = buf[1]! & 0x7f; let off = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (buf.length < 10) return; const big = buf.readBigUInt64BE(2); if (big > BigInt(max)) return close(1009, "Message too big"); len = Number(big); off = 10; }
      if (!masked) return close(1002, "Client frames must be masked");
      if (buf[0]! & 0x70) return close(1002, "Reserved bits set");
      if (op >= 0x8 && (!fin || len > 125)) return close(1002, "Invalid control frame");
      if (len > max) return close(1009, "Message too big");
      if (buf.length < off + 4 + len) return;
      const mask = buf.subarray(off, off + 4); const data = Buffer.from(buf.subarray(off + 4, off + 4 + len));
      for (let i = 0; i < data.length; i++) data[i]! ^= mask[i & 3]!;
      buf = buf.subarray(off + 4 + len);
      if (op === 0x8) { closedCode = data.length >= 2 ? data.readUInt16BE(0) : 1005; if (!closeSent) { closeSent = true; write(frame(0x8, data.subarray(0, 2))); } socket.end(); finish(); return; }
      if (op === 0x9) { write(frame(0xa, data)); continue; }
      if (op === 0xa) continue;
      if (op === 0x0) { if (!frag) return close(1002, "Unexpected continuation"); if (data.length) frag.parts.push(data); frag.size += data.length; if (frag.size > max) return close(1009, "Message too big"); if (fin) { const f = frag; frag = null; deliver(f.op, Buffer.concat(f.parts)); } continue; }
      if (op === 0x1 || op === 0x2) { if (frag) return close(1002, "Interleaved message"); if (fin) deliver(op, data); else frag = { op, parts: [data], size: data.length }; continue; }
      return close(1002, "Unknown opcode");
    }
  };
  socket.on("data", (d: Buffer) => { buf = buf.length ? Buffer.concat([buf, d]) : d; try { parse(); } catch { close(1011, "Internal error"); } });
  socket.on("close", finish); socket.on("error", () => { socket.destroy(); finish(); });
  queueMicrotask(parse);
  return {
    sendText: (s) => { if (open) write(frame(0x1, Buffer.from(s, "utf8"))); },
    sendBinary: (b) => { if (open) write(frame(0x2, Buffer.from(b.buffer, b.byteOffset, b.byteLength))); },
    close, onText: (cb) => void textCbs.push(cb), onBinary: (cb) => void binCbs.push(cb), onClose: (cb) => void closeCbs.push(cb),
    get open() { return open; },
    get buffered() { return (socket as unknown as { writableLength?: number }).writableLength ?? 0; },
  };
}
