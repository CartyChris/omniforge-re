/** Serial-terminal helpers for the Hardware Lab (pure: line endings, hex input/output, USB descriptor names). */

export const BAUD_RATES = [300, 1200, 2400, 4800, 9600, 19200, 38400, 57600, 74880, 115200, 230400, 460800, 921600, 1000000, 2000000] as const;
export type LineEnding = "none" | "lf" | "cr" | "crlf";
export const LINE_ENDINGS: Record<LineEnding, { label: string; bytes: string }> = { none: { label: "No line ending", bytes: "" }, lf: { label: "Newline (LF)", bytes: "\n" }, cr: { label: "Carriage return (CR)", bytes: "\r" }, crlf: { label: "Both (CR+LF)", bytes: "\r\n" } };

/** Bytes to send for one line typed in the terminal. */
export function encodeLine(text: string, ending: LineEnding): Uint8Array {
  return new TextEncoder().encode(text + LINE_ENDINGS[ending].bytes);
}

/** Parse "DE AD be,ef 0x01" into bytes; throws on anything that is not a byte. */
export function parseHexBytes(s: string): Uint8Array {
  const parts = s.trim().split(/[\s,]+/).filter(Boolean).map((p) => p.replace(/^0x/i, ""));
  const out: number[] = [];
  for (const p of parts) {
    if (!/^[0-9a-f]+$/i.test(p) || p.length % 2) throw new Error(`“${p}” is not a whole number of hex bytes`);
    for (let i = 0; i < p.length; i += 2) out.push(parseInt(p.slice(i, i + 2), 16));
  }
  return new Uint8Array(out);
}

export const hexByte = (b: number, w = 2) => b.toString(16).toUpperCase().padStart(w, "0");
/** Classic 16-bytes-per-line hex dump with an ASCII column. */
export function hexDump(bytes: Uint8Array, offset = 0): string {
  const lines: string[] = [];
  for (let i = 0; i < bytes.length; i += 16) {
    const row = bytes.subarray(i, i + 16);
    lines.push(`${hexByte(offset + i, 8)}  ${Array.from(row, (b) => hexByte(b)).join(" ").padEnd(47)}  ${Array.from(row, (b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : ".")).join("")}`);
  }
  return lines.join("\n");
}

/** USB class codes (usb.org) → names, for the descriptor viewer. */
const USB_CLASSES: Record<number, string> = { 0x00: "Per-interface", 0x01: "Audio", 0x02: "Communications (CDC)", 0x03: "HID", 0x05: "Physical", 0x06: "Image", 0x07: "Printer", 0x08: "Mass storage", 0x09: "Hub", 0x0a: "CDC data", 0x0b: "Smart card", 0x0d: "Content security", 0x0e: "Video", 0x0f: "Personal healthcare", 0x10: "Audio/Video", 0x11: "Billboard", 0x12: "USB-C bridge", 0xdc: "Diagnostic", 0xe0: "Wireless controller", 0xef: "Miscellaneous", 0xfe: "Application specific", 0xff: "Vendor specific" };
export const usbClassName = (c: number) => USB_CLASSES[c] ?? `Class 0x${hexByte(c)}`;

/** Well-known USB-serial bridge / board vendor IDs (for labelling ports; not used for filtering). */
const USB_VENDORS: Record<number, string> = { 0x2341: "Arduino", 0x2a03: "Arduino (.org)", 0x303a: "Espressif", 0x10c4: "Silicon Labs (CP210x)", 0x1a86: "WCH (CH340/CH9102)", 0x0403: "FTDI", 0x2e8a: "Raspberry Pi (Pico)", 0x239a: "Adafruit", 0x1366: "SEGGER", 0x0483: "STMicroelectronics", 0x16c0: "Teensy / V-USB", 0x1915: "Nordic Semiconductor" };
export const usbVendorName = (vid?: number) => (vid === undefined ? undefined : USB_VENDORS[vid]);

/** One chunk of the serial log, in the order it crossed the wire. */
export interface SerialLogEntry { t: number; dir: "rx" | "tx"; bytes: Uint8Array }
/**
 * The saved log: one line per chunk with its time, direction, hex and text. The text is decoded as one stream per direction, because the
 * port cuts chunks anywhere: a character split over two chunks appears once, on the line of the chunk that completes it.
 */
export function serialLogText(entries: SerialLogEntry[]): string {
  const dec = { rx: new TextDecoder(), tx: new TextDecoder() };
  return entries.map((e) => `${new Date(e.t).toISOString()} ${e.dir.toUpperCase()} ${Array.from(e.bytes, (b) => hexByte(b)).join(" ")}  |${dec[e.dir].decode(e.bytes, { stream: true }).replace(/[\x00-\x1f\x7f]/g, ".")}|\n`).join("");
}

/** Read errors after which Web Serial opens a fresh stream on the same port (line noise, usually a wrong baud rate); any other error means it is gone. */
const SERIAL_LINE_ERRORS: Record<string, string> = { BreakError: "break signal", BufferOverrunError: "data arrived faster than it was read", FramingError: "framing error — check the baud rate", ParityError: "parity error — check the baud rate" };
export const serialLineError = (e: unknown): string | null => SERIAL_LINE_ERRORS[(e as Error | undefined)?.name ?? ""] ?? null;
