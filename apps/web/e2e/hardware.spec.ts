import fs from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import { chromium, expect, test, type Page } from "@playwright/test";
import { noErrors, prepare, underProductionCsp } from "./helpers";

const UI_TOKEN = "ui-token-for-e2e-0123456789abcdef";
const BRIDGE = "http://127.0.0.1:4466";
const go = (page: Page, s: string) => page.goto(`/#/hardware?s=${s}`);

/** Remove the device APIs so the honest "not supported" states render deterministically (headless Chromium has some of them). */
async function withoutDeviceApis(page: Page) {
  await page.addInitScript(() => {
    for (const k of ["serial", "usb", "hid", "bluetooth", "requestMIDIAccess", "ml"]) { try { Object.defineProperty(Navigator.prototype, k, { get: () => undefined, configurable: true }); } catch { /* not present */ } }
  });
}

/**
 * Deterministic fakes of Web Serial / WebUSB / WebHID / Web Bluetooth with the real API shapes, so the UI flows can be driven without
 * hardware. These stubs exist only in this test (init script); the product code talks to the real browser APIs.
 */
async function withFakeDevices(page: Page) {
  await page.addInitScript(() => {
    const w = window as any; w.__serialWritten = [] as number[];
    let push: ((b: Uint8Array) => void) | null = null;
    const port = {
      readable: null as ReadableStream | null, writable: null as WritableStream | null, signals: [] as unknown[],
      getInfo: () => ({ usbVendorId: 0x303a, usbProductId: 0x1001 }),
      async open(o: { baudRate: number }) {
        w.__serialBaud = o.baudRate;
        this.readable = new ReadableStream<Uint8Array>({ start(c) { push = (b) => c.enqueue(b); c.enqueue(new TextEncoder().encode("hello from fake board\r\n")); } });
        this.writable = new WritableStream<Uint8Array>({ write(chunk) { w.__serialWritten.push(...chunk); push?.(new TextEncoder().encode(`echo:${new TextDecoder().decode(chunk).trim()}\r\n`)); } });
      },
      async close() { this.readable = null; this.writable = null; },
      async setSignals(s: unknown) { this.signals.push(s); },
    };
    const serialApi = { requestPort: async () => port, getPorts: async () => [] }; Object.defineProperty(Navigator.prototype, "serial", { configurable: true, get: () => serialApi }); // a singleton, like the real API

    const usbDev = { vendorId: 0x2e8a, productId: 0x000a, productName: "Pico", manufacturerName: "Raspberry Pi", serialNumber: "E66138935F", usbVersionMajor: 2, usbVersionMinor: 1, usbVersionSubminor: 0, deviceClass: 0xef, deviceSubclass: 2, deviceProtocol: 1, deviceVersionMajor: 1, deviceVersionMinor: 0, deviceVersionSubminor: 0,
      configurations: [{ configurationValue: 1, configurationName: "", interfaces: [{ interfaceNumber: 0, claimed: false, alternates: [{ alternateSetting: 0, interfaceClass: 2, interfaceSubclass: 2, interfaceProtocol: 0, interfaceName: "Board CDC", endpoints: [{ endpointNumber: 1, direction: "in", type: "interrupt", packetSize: 8 }] }] }, { interfaceNumber: 2, claimed: false, alternates: [{ alternateSetting: 0, interfaceClass: 0xff, interfaceSubclass: 0, interfaceProtocol: 0, endpoints: [] }] }] }] };
    const usbApi = { requestDevice: async () => usbDev, getDevices: async () => [] }; Object.defineProperty(Navigator.prototype, "usb", { configurable: true, get: () => usbApi }); // a singleton, like the real API

    const hidDev = Object.assign(new EventTarget(), { productName: "Macro Pad", vendorId: 0x1209, productId: 0x0001, opened: false, collections: [{ usagePage: 0x0c, usage: 0x01 }],
      async open() { this.opened = true; setTimeout(() => { const e = new Event("inputreport") as any; e.reportId = 1; e.data = new DataView(new Uint8Array([0x01, 0x2a, 0xff]).buffer); hidDev.dispatchEvent(e); }, 50); } });
    const hidApi = { requestDevice: async () => [hidDev], getDevices: async () => [] }; Object.defineProperty(Navigator.prototype, "hid", { configurable: true, get: () => hidApi }); // a singleton, like the real API

    const battery = { uuid: "00002a19-0000-1000-8000-00805f9b34fb", properties: { read: true, notify: true }, readValue: async () => new DataView(new Uint8Array([87]).buffer), addEventListener() {}, startNotifications: async () => {}, stopNotifications: async () => {} };
    const name = { uuid: "00002a29-0000-1000-8000-00805f9b34fb", properties: { read: true }, readValue: async () => new DataView(new TextEncoder().encode("Acme").buffer) };
    const svcs = [{ uuid: "0000180f-0000-1000-8000-00805f9b34fb", getCharacteristics: async () => [battery] }, { uuid: "0000180a-0000-1000-8000-00805f9b34fb", getCharacteristics: async () => [name] }];
    const btDev = { id: "dev1", name: "Fake Sensor", gatt: { connected: true, connect: async () => ({ getPrimaryServices: async () => svcs }), disconnect() {} } };
    const bluetoothApi = { getAvailability: async () => true, requestDevice: async (o: unknown) => { w.__btOptions = o; return btDev; } }; Object.defineProperty(Navigator.prototype, "bluetooth", { configurable: true, get: () => bluetoothApi }); // a singleton, like the real API
  });
}

/** The desktop shell's Tauri contract, pointing at the real e2e engine (same as desktop.spec). */
async function asDesktop(page: Page) {
  await page.addInitScript((token) => {
    let cb = 0;
    (window as any).__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
    (window as any).__TAURI_INTERNALS__ = { transformCallback: () => ++cb, unregisterCallback: () => {}, invoke: async (cmd: string) => (cmd === "bridge_info" ? { url: "http://127.0.0.1:4466", uiToken: token, version: "1.0.0" } : cmd === "plugin:event|listen" ? 1 : null) };
  }, UI_TOKEN);
}
const cors = { "access-control-allow-origin": "http://127.0.0.1:5173", "access-control-allow-headers": "authorization, x-omniforge-bridge, content-type", "access-control-allow-methods": "GET, POST, OPTIONS" };

test("Hardware Lab overview: every card renders real values or an honest 'not supported', under the production CSP, accessible, no overflow", async ({ page }) => {
  const errors = await prepare(page);
  await underProductionCsp(page);
  await page.goto("/#/hardware");
  await expect(page.getByRole("heading", { name: "Hardware Lab" })).toBeVisible();
  const cores = await page.evaluate(() => navigator.hardwareConcurrency);
  await expect(page.getByTestId("hw-cpu")).toContainText(`${cores} logical cores`);
  for (const id of ["hw-memory", "hw-platform", "hw-storage", "hw-network", "hw-battery", "hw-screen", "hw-codecs", "hw-webnn"]) {
    const card = page.getByTestId(id);
    await expect(card).toHaveAttribute("data-supported", /true|false/);
    if ((await card.getAttribute("data-supported")) === "false") await expect(card).toContainText("Not supported in this browser");
  }
  const hasBattery = await page.evaluate(() => "getBattery" in navigator);
  await expect(page.getByTestId("hw-battery")).toHaveAttribute("data-supported", String(hasBattery));
  const dpr = await page.evaluate(() => window.devicePixelRatio);
  await expect(page.getByTestId("hw-screen")).toContainText(String(dpr));
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), "horizontal overflow").toBe(true);
  await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished.catch(() => {}))));
  const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id)).toEqual([]);
  noErrors(errors);
});

test("GPU: without a WebGPU adapter the page says so; the CPU baseline still runs and the GPU side is honestly 'not available'", async ({ page }) => {
  const errors = await prepare(page);
  await underProductionCsp(page);
  await go(page, "gpu");
  await expect(page.getByTestId("gpu-unsupported")).toContainText(/WebGPU: not available in this browser\. Reason: .*(no GPU adapter|navigator\.gpu is missing)/);
  await page.getByRole("radio", { name: "256²" }).click();
  await page.getByRole("button", { name: "Run benchmark" }).click();
  await expect(page.getByTestId("bench-cpu")).toHaveText(/^\d+\.\d\d GFLOP\/s$/, { timeout: 60_000 });
  await expect(page.getByTestId("bench-gpu")).toHaveText("not available");
  noErrors(errors);
});

test("GPU (real, SwiftShader via --enable-unsafe-webgpu): adapter info, WGSL matmul measured and verified against the CPU result", async () => {
  const executablePath = process.env.CHROME_PATH ?? (fs.existsSync("/opt/pw-browsers/chromium") ? "/opt/pw-browsers/chromium" : undefined);
  const browser = await chromium.launch({ executablePath, args: ["--no-sandbox", "--enable-unsafe-webgpu"] });
  try {
    const page = await browser.newPage({ baseURL: "http://127.0.0.1:5173", viewport: { width: 1440, height: 900 } });
    const errors = await prepare(page);
    await underProductionCsp(page);
    await go(page, "gpu");
    const hasAdapter = await page.evaluate(async () => !!(await (navigator as any).gpu?.requestAdapter()));
    test.skip(!hasAdapter, "this Chromium exposes no WebGPU adapter even with --enable-unsafe-webgpu");
    await expect(page.getByTestId("gpu-card")).toContainText("maxBufferSize");
    await page.getByRole("radio", { name: "256²" }).click();
    await page.getByRole("button", { name: "Run benchmark" }).click();
    await expect(page.getByTestId("bench-check")).toHaveText("GPU result matches CPU", { timeout: 90_000 });
    await expect(page.getByTestId("bench-gpu")).toHaveText(/^\d+\.\d\d GFLOP\/s$/);
    noErrors(errors);
  } finally { await browser.close(); }
});

test("device pickers: Serial, USB, HID, Bluetooth, MIDI and WebNN show 'not supported in this browser' when the APIs are missing", async ({ page }) => {
  const errors = await prepare(page);
  await withoutDeviceApis(page);
  await underProductionCsp(page);
  for (const [s, id, api] of [["serial", "serial-unsupported", "Web Serial"], ["usb", "usb-unsupported", "WebUSB"], ["hid", "hid-unsupported", "WebHID"], ["bluetooth", "bluetooth-unsupported", "Web Bluetooth"], ["midi", "midi-unsupported", "Web MIDI"]] as const) {
    await go(page, s);
    await expect(page.getByTestId(id)).toContainText(`${api}: not supported in this browser`);
  }
  await go(page, "overview");
  await expect(page.getByTestId("hw-webnn")).toHaveAttribute("data-supported", "false");
  noErrors(errors);
});

test("serial terminal (stubbed port): connect at the chosen baud, receive, send with CR+LF, hex view, reset pulse, save the log", async ({ page }) => {
  const errors = await prepare(page);
  await withFakeDevices(page);
  await underProductionCsp(page);
  await go(page, "serial");
  await page.getByLabel("Baud rate").selectOption("9600");
  await page.getByRole("button", { name: "Connect a board…" }).click();
  const term = page.getByTestId("serial-terminal").locator(".xterm-rows");
  await expect(term).toContainText("hello from fake board");
  await expect(page.getByText(/Connected · Espressif/)).toBeVisible();
  expect(await page.evaluate(() => (window as any).__serialBaud)).toBe(9600);
  await page.getByLabel("Line ending").selectOption("crlf");
  await page.getByLabel("Data to send").fill("ping");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(term).toContainText("echo:ping");
  expect(await page.evaluate(() => (window as any).__serialWritten)).toEqual([112, 105, 110, 103, 13, 10]);
  await expect(page.getByTestId("serial-counters")).toContainText("TX 6 B");
  await page.getByRole("radio", { name: "Hex" }).click();
  await page.getByLabel("hex", { exact: true }).check();
  await page.getByLabel("Data to send").fill("41 42");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(term).toContainText("65 63 68 6F 3A 41 42"); // "echo:AB" shown as a hex dump
  await page.getByRole("button", { name: "Reset board" }).click();
  await expect(term).toContainText("reset pulse sent");
  const dl = page.waitForEvent("download");
  await page.getByRole("button", { name: "Save log" }).click();
  const file = await (await dl).path();
  const log = fs.readFileSync(file, "utf8");
  expect(log).toMatch(/ RX .*\|hello from fake board\.\.\|/);
  expect(log).toMatch(/ TX 70 69 6E 67 0D 0A /);
  await expect(page.getByTestId("esp-flasher")).toContainText("esptool-js");
  await page.getByRole("button", { name: "Disconnect" }).click();
  await expect(page.getByRole("button", { name: "Reconnect" })).toBeVisible();
  noErrors(errors);
});

test("USB descriptor viewer, HID input-report monitor and Bluetooth GATT explorer (stubbed devices)", async ({ page }) => {
  const errors = await prepare(page);
  await withFakeDevices(page);
  await underProductionCsp(page);
  await go(page, "usb");
  await page.getByRole("button", { name: "Choose a USB device…" }).click();
  const d = page.getByTestId("usb-descriptor");
  await expect(d).toContainText("0x2E8A"); await expect(d).toContainText("Raspberry Pi"); await expect(d).toContainText("Miscellaneous (2/1)");
  await expect(d).toContainText("Communications (CDC)"); await expect(d).toContainText("EP1 in interrupt 8B"); await expect(d).toContainText("Vendor specific");

  await go(page, "hid");
  await page.getByRole("button", { name: "Choose a HID device…" }).click();
  await page.getByRole("button", { name: "Monitor input reports" }).click();
  await expect(page.getByTestId("hid-reports")).toContainText("#1  01 2A FF");

  await go(page, "bluetooth");
  await page.getByLabel("Extra service UUIDs").fill("181a, 6e400001-b5a3-f393-e0a9-e50e24dcca9e");
  await page.getByRole("button", { name: "Scan for a device…" }).click();
  await expect(page.getByTestId("gatt-services")).toContainText("0000180f");
  const opts = await page.evaluate(() => (window as any).__btOptions);
  expect(opts.acceptAllDevices).toBe(true);
  expect(opts.optionalServices).toEqual(expect.arrayContaining(["battery_service", 0x181a, "6e400001-b5a3-f393-e0a9-e50e24dcca9e"]));
  await page.getByRole("button", { name: "Read" }).first().click();
  await expect(page.getByTestId("gatt-value").first()).toContainText("57");
  await expect(page.getByTestId("gatt-value").first()).toContainText("(87)");
  await page.getByRole("button", { name: "Read" }).nth(1).click();
  await expect(page.getByTestId("gatt-value").nth(1)).toContainText("“Acme”");
  noErrors(errors);
});

test("desktop machine panel: bridge hardware report (mocked) shown with model-fit advice; an engine without the endpoint is explained", async ({ page }) => {
  const errors = await prepare(page);
  await asDesktop(page);
  await underProductionCsp(page);
  let respond404 = false;
  await page.route(`${BRIDGE}/bridge/system/hardware`, (route) => {
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    if (respond404) return route.fulfill({ status: 404, headers: { ...cors, "content-type": "application/json" }, body: JSON.stringify({ error: "not found" }) });
    return route.fulfill({ status: 200, headers: { ...cors, "content-type": "application/json" }, body: JSON.stringify({
      os: "macOS 15.2", arch: "arm64", cpu: { model: "Apple M3 Pro", cores: 12, threads: 12 }, memoryBytes: 16 * 1024 ** 3,
      gpus: [{ name: "Apple M3 Pro", vendor: "Apple", metal: "Metal 3" }], disks: [{ mount: "/", totalBytes: 994662584320, freeBytes: 412316860416 }],
      battery: { percent: 81, charging: true }, appleSilicon: true, ollama: { running: true, models: [{ name: "small-model:3b", sizeBytes: 2019393189 }, { name: "big-model:70b", sizeBytes: 42520413916 }] },
    }) });
  });
  await go(page, "machine");
  const facts = page.getByTestId("desktop-facts");
  await expect(facts).toContainText("Apple M3 Pro", { timeout: 20_000 });
  await expect(facts).toContainText("16.00 GB"); await expect(facts).toContainText("Metal 3"); await expect(facts).toContainText("81% · charging");
  await expect(facts).toContainText("running · 2 model(s)");
  await expect(page.getByTestId("fit-best")).toContainText("14B parameters");
  await expect(page.getByTestId("fit-native")).toContainText("too large");
  const ollama = page.getByTestId("fit-ollama");
  await expect(ollama.locator("li", { hasText: "small-model:3b" })).toContainText("fits");
  await expect(ollama.locator("li", { hasText: "big-model:70b" })).toContainText("too large");
  respond404 = true;
  await page.getByRole("button", { name: "Refresh" }).click();
  await expect(page.getByTestId("desktop-error")).toContainText("does not report hardware yet");
  noErrors(errors.filter((e) => !/404/.test(e))); // the browser logs the deliberate 404 as a failed resource load
});

test("without the desktop app the machine panel says what's missing and fit advice is honest about unknown memory", async ({ page }) => {
  const errors = await prepare(page);
  await underProductionCsp(page);
  await go(page, "machine");
  await expect(page.getByTestId("desktop-none")).toContainText("Not connected to the OmniForge desktop app");
  await expect(page.getByTestId("fit-card")).toContainText("Connect the desktop app");
  await expect(page.getByTestId("fit-browser")).toContainText(/Not possible in this browser|device-memory hint/);
  noErrors(errors);
});

test("Local Models → in-browser GPU models: refuses clearly without WebGPU, but the real WebLLM catalogue loads in its worker under the CSP", async ({ page }) => {
  const errors = await prepare(page);
  await underProductionCsp(page);
  await page.goto("/#/models");
  const card = page.getByTestId("webllm-card");
  await expect(card.getByTestId("webllm-unsupported")).toContainText("In-browser models can't run here");
  await expect(card.getByRole("button", { name: "Add as provider" })).toBeDisabled();
  await card.getByRole("button", { name: "Browse the model catalogue" }).click();
  const table = card.getByTestId("webllm-catalogue");
  await expect(table.locator("tr[data-model]").first()).toBeVisible({ timeout: 60_000 });
  expect(await table.locator("tr[data-model]").count()).toBeGreaterThan(20);
  await card.getByLabel("Filter in-browser models").fill("SmolLM2-135M-Instruct-q0f32");
  const row = table.locator("tr[data-model='SmolLM2-135M-Instruct-q0f32-MLC']");
  await expect(row).toContainText(/\d+\.\d GB/);
  await expect(row.getByRole("button", { name: /Download SmolLM2/ })).toBeDisabled(); // needs WebGPU: never starts a download it can't use
  await expect(row.getByRole("button", { name: /Download SmolLM2/ })).toHaveText("Can't run");
  noErrors(errors);
});

test("nav: Hardware Lab is in the sidebar/palette list and reachable with g h", async ({ page }) => {
  await prepare(page);
  await page.goto("/#/");
  await expect(page.getByRole("heading", { name: /Understand any app/ })).toBeVisible();
  await expect(async () => { await page.keyboard.press("g"); await page.keyboard.press("h"); await expect(page).toHaveURL(/#\/hardware/, { timeout: 1_000 }); }).toPass({ timeout: 15_000 });
});
