import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Cable, Download, Plug, PlugZap, RotateCcw, Send, Trash2, Zap } from "lucide-react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { BAUD_RATES, LINE_ENDINGS, encodeLine, hexByte, hexDump, parseHexBytes, serialLineError, serialLogText, usbVendorName, type LineEnding, type SerialLogEntry } from "@omniforge/core";
import { download } from "@/lib/utils";
import { Badge, Button, Card, CardBody, CardHeader, CardTitle, Input, Progress, Segmented } from "@/components/ui/primitives";
import { Unsupported } from "./common";

type Port = any; // Web Serial types are not in TypeScript's DOM lib yet
const selectCls = "h-9 rounded-lg border border-line bg-bg px-2 text-sm text-fg";

export function SerialPanel() {
  const [serial] = useState(() => (navigator as any).serial); // read once: effects key on it
  const termEl = useRef<HTMLDivElement>(null);
  const term = useRef<Terminal | null>(null);
  const [port, setPort] = useState<Port | null>(null);
  const [open, setOpen] = useState(false);
  const [info, setInfo] = useState<{ usbVendorId?: number; usbProductId?: number } | null>(null);
  const [baud, setBaud] = useState(115200);
  const [ending, setEnding] = useState<LineEnding>("crlf");
  const [view, setView] = useState<"text" | "hex">("text");
  const [line, setLine] = useState(""); const [asHex, setAsHex] = useState(false);
  const [rx, setRx] = useState(0); const [tx, setTx] = useState(0);
  const log = useRef<SerialLogEntry[]>([]);
  const reader = useRef<any>(null); const offset = useRef(0); const viewRef = useRef(view); viewRef.current = view;
  const dec = useRef(new TextDecoder());
  // refs, declared before any early return: the unmount cleanup (close) reads them, and it only ever sees the first render's state
  const openRef = useRef(false); const portRef = useRef<Port | null>(null); const gone = useRef(false);

  useEffect(() => {
    if (!termEl.current) return;
    const t = new Terminal({ convertEol: true, fontSize: 12, fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", scrollback: 10000, disableStdin: true, theme: { background: "#0b0d12", foreground: "#d7dce5" } });
    const fit = new FitAddon(); t.loadAddon(fit); t.open(termEl.current); try { fit.fit(); } catch { /* hidden */ }
    const ro = new ResizeObserver(() => { try { fit.fit(); } catch { /* hidden */ } }); ro.observe(termEl.current);
    term.current = t;
    return () => { ro.disconnect(); t.dispose(); term.current = null; };
  }, [serial]);
  useEffect(() => { gone.current = false; return () => { gone.current = true; void close(); }; }, []); // eslint-disable-line react-hooks/exhaustive-deps

  if (!serial) return <Unsupported api="Web Serial" testId="serial-unsupported" detail="Web Serial works in Chrome, Edge and Opera on desktop (not Safari, Firefox or mobile). It talks to Arduino, ESP32, Raspberry Pi Pico and other USB-serial boards." />;

  const show = (bytes: Uint8Array) => {
    const t = term.current; if (!t) return;
    if (viewRef.current === "hex") { t.write(hexDump(bytes, offset.current) + "\n"); }
    else t.write(dec.current.decode(bytes, { stream: true }));
    offset.current += bytes.length;
  };
  const pump = async (p: Port) => {
    while (p.readable) {
      const r = p.readable.getReader(); reader.current = r;
      try {
        for (;;) { const { value, done } = await r.read(); if (done) break; if (value?.length) { log.current.push({ t: Date.now(), dir: "rx", bytes: value }); setRx((n) => n + value.length); show(value); } }
      } catch (e) {
        const noise = serialLineError(e); // the port is still there: its next `readable` carries on
        term.current?.write(noise ? `\r\n\x1b[33m[${noise}]\x1b[0m\r\n` : `\r\n\x1b[31m[read error: ${(e as Error).message}]\x1b[0m\r\n`);
        if (!noise) break;
      } finally { r.releaseLock(); reader.current = null; }
      if (!openRef.current) break;
    }
    // ended without Disconnect: the board was unplugged or reset its USB, so stop claiming "Connected" and free the port for Reconnect
    if (openRef.current && portRef.current === p) { term.current?.write("\r\n\x1b[33m[the port closed — plug the board back in and press Reconnect]\x1b[0m\r\n"); await close(); }
  };
  const choose = async () => {
    try { const p = await serial.requestPort(); if (gone.current) return; setPort(p); setInfo(p.getInfo?.() ?? null); await connect(p); }
    catch (e) { if ((e as Error).name !== "NotFoundError") toast.error((e as Error).message); }
  };
  const connect = async (p: Port = port) => {
    if (!p) return;
    try { await p.open({ baudRate: baud }); } catch (e) { toast.error(`Could not open the port: ${(e as Error).message}`); return; }
    if (gone.current) { void p.close().catch(() => {}); return; } // the page was left while the port was opening
    portRef.current = p; openRef.current = true; setOpen(true); offset.current = 0; dec.current = new TextDecoder();
    term.current?.write(`\x1b[90m[connected at ${baud} baud]\x1b[0m\r\n`);
    void pump(p);
  };
  async function close() {
    openRef.current = false;
    try { await reader.current?.cancel(); } catch { /* already closed */ }
    const p = portRef.current; portRef.current = null; // from here the port may belong to the flasher: leaving the page must not close it mid-write
    try { await p?.close(); } catch { /* already closed */ }
    setOpen(false);
  }
  const send = async () => {
    if (!port?.writable) return;
    if (port.writable.locked) { toast.error("Still sending the previous line."); return; }
    let bytes: Uint8Array;
    try { bytes = asHex ? parseHexBytes(line) : encodeLine(line, ending); } catch (e) { toast.error((e as Error).message); return; }
    const w = port.writable.getWriter();
    try { await w.write(bytes); log.current.push({ t: Date.now(), dir: "tx", bytes }); setTx((n) => n + bytes.length); setLine(""); } catch (e) { toast.error((e as Error).message); } finally { w.releaseLock(); }
  };
  const reset = async () => {
    if (!port?.setSignals) return;
    try { await port.setSignals({ dataTerminalReady: false, requestToSend: true }); await new Promise((r) => setTimeout(r, 120)); await port.setSignals({ dataTerminalReady: true, requestToSend: false }); term.current?.write("\x1b[90m[reset pulse sent (DTR/RTS)]\x1b[0m\r\n"); }
    catch (e) { toast.error(`Reset failed: ${(e as Error).message}`); }
  };
  const saveLog = () => {
    download(`serial-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.log`, serialLogText(log.current), "text/plain");
  };
  const clear = () => { term.current?.clear(); term.current?.reset(); log.current = []; setRx(0); setTx(0); offset.current = 0; };
  const vendor = usbVendorName(info?.usbVendorId);

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="flex-wrap">
          <CardTitle className="flex items-center gap-2"><Cable className="size-4" />Serial terminal</CardTitle>
          <div className="flex flex-wrap items-center gap-2">
            {port && <Badge tone={open ? "ok" : "neutral"} dot={open} title={info?.usbVendorId !== undefined ? `USB ${hexByte(info.usbVendorId, 4)}:${hexByte(info.usbProductId ?? 0, 4)}` : undefined}>{open ? "Connected" : "Closed"}{vendor ? ` · ${vendor}` : info?.usbVendorId !== undefined ? ` · ${hexByte(info.usbVendorId, 4)}:${hexByte(info.usbProductId ?? 0, 4)}` : ""}</Badge>}
            <span className="text-xs tabular-nums text-muted" data-testid="serial-counters">RX {rx} B · TX {tx} B</span>
          </div>
        </CardHeader>
        <CardBody className="space-y-3">
          <div className="flex flex-wrap items-end gap-2">
            <label className="space-y-1"><span className="block text-xs text-muted">Baud rate</span><select aria-label="Baud rate" className={selectCls} value={baud} disabled={open} onChange={(e) => setBaud(Number(e.target.value))}>{BAUD_RATES.map((b) => <option key={b} value={b}>{b}</option>)}</select></label>
            <label className="space-y-1"><span className="block text-xs text-muted">Line ending</span><select aria-label="Line ending" className={selectCls} value={ending} onChange={(e) => setEnding(e.target.value as LineEnding)}>{Object.entries(LINE_ENDINGS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select></label>
            <div className="space-y-1"><span className="block text-xs text-muted">View</span><Segmented size="sm" value={view} onChange={setView} options={[{ value: "text", label: "Text" }, { value: "hex", label: "Hex" }]} /></div>
            <div className="ml-auto flex flex-wrap gap-2">
              {!open ? <Button variant="primary" icon={<Plug className="size-4" />} onClick={port ? () => connect() : choose}>{port ? "Reconnect" : "Connect a board…"}</Button>
                : <Button variant="secondary" icon={<PlugZap className="size-4" />} onClick={close}>Disconnect</Button>}
              {port && !open && <Button variant="ghost" onClick={choose}>Other port…</Button>}
              <Button variant="ghost" icon={<RotateCcw className="size-4" />} disabled={!open} onClick={reset} title="Pulse DTR/RTS (resets most Arduino / ESP32 boards)">Reset board</Button>
            </div>
          </div>
          <div ref={termEl} data-testid="serial-terminal" className="h-72 overflow-hidden rounded-lg border border-line bg-[#0b0d12] p-2" />
          <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); void send(); }}>
            <Input aria-label="Data to send" className="min-w-0 flex-1 font-mono" placeholder={asHex ? "Hex bytes, e.g. 01 02 FF" : "Type a line to send…"} value={line} onChange={(e) => setLine(e.target.value)} disabled={!open} />
            <label className="flex items-center gap-1.5 text-xs text-muted"><input type="checkbox" checked={asHex} onChange={(e) => setAsHex(e.target.checked)} />hex</label>
            <Button type="submit" variant="secondary" icon={<Send className="size-4" />} disabled={!open}>Send</Button>
            <Button type="button" variant="ghost" icon={<Download className="size-4" />} onClick={saveLog} disabled={!log.current.length && !rx && !tx}>Save log</Button>
            <Button type="button" variant="ghost" icon={<Trash2 className="size-4" />} onClick={clear}>Clear</Button>
          </form>
          <p className="text-xs text-faint">The browser asks which port to use; OmniForge only sees the one you pick. Data stays on this device. The log records every byte sent and received with timestamps.</p>
        </CardBody>
      </Card>
      <EspFlasher port={port} busyPort={open} onBeforeFlash={close} term={term} />
    </div>
  );
}

/** ESP32 / ESP8266 flashing with esptool-js (Apache-2.0), loaded only when used. */
function EspFlasher({ port, busyPort, onBeforeFlash, term }: { port: Port | null; busyPort: boolean; onBeforeFlash: () => Promise<void>; term: React.RefObject<Terminal | null> }) {
  const [file, setFile] = useState<File | null>(null);
  const [addr, setAddr] = useState("0x10000");
  const [state, setState] = useState<"idle" | "flashing" | "done" | "error">("idle");
  const [chip, setChip] = useState<string | null>(null);
  const [prog, setProg] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  const addrOk = /^(0x[0-9a-f]+|\d+)$/i.test(addr.trim());
  const flash = async () => {
    if (!port || !file) return;
    setErr(null); setState("flashing"); setProg(0); setChip(null);
    const out = term.current;
    try {
      if (busyPort) await onBeforeFlash();
      const { ESPLoader, Transport } = await import("esptool-js");
      const transport = new Transport(port, false);
      const terminal = { clean: () => {}, writeLine: (s: string) => out?.write(`\x1b[36m${s}\x1b[0m\r\n`), write: (s: string) => out?.write(`\x1b[36m${s}\x1b[0m`) };
      const loader = new ESPLoader({ transport, baudrate: 460800, romBaudrate: 115200, terminal });
      try {
        const name = await loader.main();
        setChip(name);
        const data = new Uint8Array(await file.arrayBuffer());
        await loader.writeFlash({ fileArray: [{ data, address: Number(addr.trim()) }], flashMode: "keep", flashFreq: "keep", flashSize: "keep", eraseAll: false, compress: true, reportProgress: (_i: number, written: number, total: number) => setProg(total ? written / total : 0) } as any);
        await loader.after("hard_reset");
        setState("done"); toast.success(`Flashed ${file.name} to ${name} at ${addr}`);
      } finally { try { await transport.disconnect(); } catch { /* already closed */ } }
    } catch (e) { setErr((e as Error).message); setState("error"); }
  };
  return (
    <Card data-testid="esp-flasher">
      <CardHeader><CardTitle className="flex items-center gap-2"><Zap className="size-4" />Flash an ESP32 / ESP8266</CardTitle>{chip && <Badge tone="info">{chip}</Badge>}</CardHeader>
      <CardBody className="space-y-3">
        <p className="text-[13px] text-muted">Writes a firmware image over the serial port with <a className="underline" href="https://github.com/espressif/esptool-js" target="_blank" rel="noreferrer">esptool-js</a> (Espressif, Apache-2.0), loaded only when you flash. Use 0x0 for a merged image, 0x10000 for an Arduino/ESP-IDF app. Hold BOOT while connecting if the board does not enter download mode by itself.</p>
        <div className="flex flex-wrap items-end gap-2">
          <label className="space-y-1"><span className="block text-xs text-muted">Firmware (.bin)</span><input aria-label="Firmware file" type="file" accept=".bin,application/octet-stream" className="block w-full min-w-0 text-xs" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></label>
          <label className="space-y-1"><span className="block text-xs text-muted">Flash address</span><Input aria-label="Flash address" className="w-32 font-mono" value={addr} onChange={(e) => setAddr(e.target.value)} /></label>
          <Button variant="primary" loading={state === "flashing"} disabled={!port || !file || !addrOk} onClick={flash} title={!port ? "Connect a board first" : undefined}>Flash</Button>
        </div>
        {!port && <p className="text-xs text-faint">Connect a board in the terminal above first.</p>}
        {state === "flashing" && <Progress value={prog} />}
        {err && <p role="alert" className="text-[13px] text-bad">Flashing failed: {err}</p>}
      </CardBody>
    </Card>
  );
}
