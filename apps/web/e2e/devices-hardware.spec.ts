/**
 * Hardware Lab → Connected devices. Browser device APIs are replaced by deterministic fakes with the real API shapes (init
 * scripts, test-only); the camera answers PTP with a session scripted by the independent PTP encoder
 * (packages/core/test/fixtures/devices/ptp). The desktop part uses the real e2e engine on :4466.
 */
import fs from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { noErrors, prepare, underProductionCsp } from "./helpers";

/** Like prepare(), but seeds settings only on the first load so what the page saves survives a reload. */
async function prepareOnce(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text().slice(0, 250)}`); });
  await page.addInitScript(() => { try { if (!sessionStorage.getItem("seeded")) { sessionStorage.setItem("seeded", "1"); localStorage.setItem("omniforge.settings", JSON.stringify({ onboarded: true })); localStorage.setItem("omniforge.ack", "1"); } } catch { /* no storage */ } });
  return errors;
}

const UI_TOKEN = "ui-token-for-e2e-0123456789abcdef";
const PTP = JSON.parse(fs.readFileSync(new URL("../../../packages/core/test/fixtures/devices/ptp/expected.json", import.meta.url), "utf8"));
const canon = PTP.devices.find((d: any) => d.name === "canon-eos-dslr");
const go = (page: Page) => page.goto("/#/hardware?s=devices");
const method = (page: Page, id: string) => page.getByTestId(`method-${id}`);

async function withFakeHardware(page: Page) {
  await page.addInitScript(({ usb, session }) => {
    const w = window as any; w.__forgotten = 0; w.__ptpOps = [] as string[];
    const hex = (u: Uint8Array) => Array.from(u, (b) => b.toString(16).padStart(2, "0")).join("");
    const unhex = (h: string) => new Uint8Array(h.match(/../g)!.map((x) => parseInt(x, 16)));
    // ---- WebUSB: a Canon EOS in PTP mode whose bulk pipe replays the scripted session ----
    const queue: Uint8Array[] = [];
    const ep = [{ endpointNumber: 1, direction: "in", type: "bulk", packetSize: 512 }, { endpointNumber: 2, direction: "out", type: "bulk", packetSize: 512 }, { endpointNumber: 3, direction: "in", type: "interrupt", packetSize: 8 }];
    const camera: any = {
      vendorId: usb.vendorId, productId: usb.productId, productName: "Canon Digital Camera", manufacturerName: "Canon Inc.", serialNumber: "0C3B2A9F0E1D", usbVersionMajor: 2, usbVersionMinor: 0, usbVersionSubminor: 0,
      deviceClass: 0, deviceSubclass: 0, deviceProtocol: 0, opened: false, configuration: null,
      configurations: [{ configurationValue: 1, interfaces: [{ interfaceNumber: 0, claimed: false, alternates: [{ alternateSetting: 0, interfaceClass: 6, interfaceSubclass: 1, interfaceProtocol: 1, interfaceName: "", endpoints: ep }] }] }],
      async open() { this.opened = true; }, async close() { this.opened = false; },
      async selectConfiguration() { this.configuration = this.configurations[0]; }, async claimInterface() {}, async releaseInterface() {},
      async transferOut(_n: number, data: Uint8Array) {
        const h = hex(new Uint8Array(data.buffer ?? data, data.byteOffset ?? 0, data.byteLength));
        const step = session.find((s: any) => s.host === h);
        if (!step) throw new Error(`unexpected PTP command ${h}`);
        w.__ptpOps.push(h.slice(12, 16)); for (const r of step.device) queue.push(unhex(r));
        return { status: "ok", bytesWritten: data.byteLength };
      },
      async transferIn() { const b = queue.shift(); if (!b) return new Promise(() => {}); return { status: "ok", data: new DataView(b.buffer) }; },
      async forget() { w.__forgotten++; granted.length = 0; },
    };
    const granted: any[] = [];
    const usbApi = Object.assign(new EventTarget(), { requestDevice: async () => { if (!granted.includes(camera)) granted.push(camera); return camera; }, getDevices: async () => [...granted] });
    Object.defineProperty(Navigator.prototype, "usb", { configurable: true, get: () => usbApi });
    w.__unplugCamera = () => { granted.length = 0; const e = new Event("disconnect") as any; e.device = camera; usbApi.dispatchEvent(e); };
    // keep the grant across reloads, like the browser does
    if (sessionStorage.getItem("fake-usb-granted")) granted.push(camera);
    const origRequest = usbApi.requestDevice; usbApi.requestDevice = async () => { sessionStorage.setItem("fake-usb-granted", "1"); return origRequest(); };
    // ---- cameras & microphones: Chrome-style labels with USB ids ----
    const media = Object.assign(new EventTarget(), {
      enumerateDevices: async () => (sessionStorage.getItem("fake-media") ? [{ kind: "videoinput", label: "Logitech BRIO (046d:085e)", deviceId: "cam1", groupId: "g1" }, { kind: "audioinput", label: "Default - MacBook Pro Microphone (Built-in)", deviceId: "default", groupId: "g2" }, { kind: "audioinput", label: "Elgato Cam Link 4K (0fd9:0066)", deviceId: "mic2", groupId: "g3" }] : [{ kind: "videoinput", label: "", deviceId: "", groupId: "" }]),
      getUserMedia: async () => { sessionStorage.setItem("fake-media", "1"); return { getTracks: () => [{ stop() {} }] }; },
    });
    Object.defineProperty(Navigator.prototype, "mediaDevices", { configurable: true, get: () => media });
    // ---- Window Management: a laptop panel and a TV over HDMI ----
    w.getScreenDetails = async () => Object.assign(new EventTarget(), { screens: [
      { label: "Built-in Retina Display", width: 1512, height: 982, devicePixelRatio: 2, isInternal: true, isPrimary: true, colorDepth: 30 },
      { label: "LG TV SSCR2", width: 3840, height: 2160, devicePixelRatio: 1, isInternal: false, isPrimary: false, colorDepth: 24 },
    ] });
  }, { usb: canon.usb, session: canon.session });
}

test("browser methods: nothing until allowed; USB camera picked and identified over PTP; webcam and TV found; grants survive a reload; unplug is logged; revoke forgets", async ({ page }) => {
  const errors = await prepareOnce(page);
  await withFakeHardware(page);
  await underProductionCsp(page);
  await go(page);
  await expect(page.getByTestId("devices-empty")).toContainText("Allow at least one method");
  await expect(method(page, "desktop")).toContainText("not available here"); // no desktop app in a plain browser
  await expect(method(page, "network")).toContainText("Browsers cannot send multicast discovery");

  await method(page, "webusb").getByRole("button", { name: "Allow" }).click();
  const cameras = page.getByRole("region", { name: "Cameras" });
  const eos = cameras.getByTestId("sensed-device");
  await expect(eos).toContainText("Canon Digital Camera");
  await expect(eos).toHaveAttribute("data-kind", "camera");
  await expect(eos).toContainText("PTP");
  await eos.getByRole("button", { name: "Identify" }).click();
  await expect(eos).toContainText(canon.deviceInfo.model, { timeout: 20_000 }); // name from the camera's own GetDeviceInfo
  const ops: string[] = await page.evaluate(() => (window as any).__ptpOps);
  // only read-only operations went to the camera: GetDeviceInfo, Open/CloseSession, GetStorageIDs, GetStorageInfo (opcode bytes, little-endian)
  for (const o of ops) expect(["0110", "0210", "0310", "0410", "0510"]).toContain(o.toLowerCase());
  expect(ops.map((o) => o.toLowerCase())).toContain("0110");

  await method(page, "media").getByRole("button", { name: "Allow" }).click();
  await expect(page.getByRole("region", { name: "Webcams" })).toContainText("Logitech BRIO");
  await expect(page.getByRole("region", { name: "Capture devices" }).or(page.getByRole("region", { name: "Audio interfaces" }))).toContainText("Cam Link 4K");
  await method(page, "screens").getByRole("button", { name: "Allow" }).click();
  await expect(page.getByRole("region", { name: "TVs" })).toContainText("LG TV SSCR2");
  await expect(page.getByRole("region", { name: "Displays" })).toContainText("Built-in Retina Display");

  // grants are remembered on this device
  await page.reload();
  for (const id of ["webusb", "media", "screens"]) await expect(method(page, id)).toContainText("allowed");
  await expect(page.getByRole("region", { name: "Cameras" })).toContainText("Canon Digital Camera");

  // unplug → removed from the list and logged
  await page.evaluate(() => (window as any).__unplugCamera());
  await expect(page.getByTestId("device-changes")).toContainText("disconnected Canon Digital Camera");
  await expect(page.getByRole("region", { name: "Cameras" })).toHaveCount(0);

  // revoke USB → the browser forgets the shared devices
  await method(page, "webusb").getByRole("button", { name: "Revoke" }).click();
  await expect(method(page, "webusb")).toContainText("off");
  const a11y = await new AxeBuilder({ page }).include("[data-testid=connected-devices]").analyze();
  expect(a11y.violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
  noErrors(errors);
});

test("desktop app: the engine's own device list, with honest notes for tools that are not installed", async ({ page }) => {
  const errors = await prepare(page);
  await page.addInitScript((token) => {
    let cb = 0;
    (window as any).__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
    (window as any).__TAURI_INTERNALS__ = { transformCallback: () => ++cb, unregisterCallback: () => {}, invoke: async (cmd: string) => (cmd === "bridge_info" ? { url: "http://127.0.0.1:4466", uiToken: token, version: "1.0.0" } : cmd === "plugin:event|listen" ? 1 : null) };
  }, UI_TOKEN);
  await underProductionCsp(page);
  await go(page);
  const d = method(page, "desktop");
  await expect(d).toContainText("off");
  const scan = page.waitForResponse((r) => r.url().includes("/bridge/devices") && r.request().method() === "GET");
  await d.getByRole("button", { name: "Allow" }).click();
  const body = await (await scan).json();
  expect(body.sources.map((s: { id: string }) => s.id)).toEqual(["usb", "displays", "cameras", "bluetooth", "thunderbolt", "storage", "android", "ios", "ptp"]);
  await expect(d).toContainText("allowed");
  // what the engine says it could not look at is shown, not hidden
  const gaps = body.sources.filter((s: { ok: boolean; note?: string }) => !s.ok && s.note);
  if (gaps.length) await expect(page.getByTestId("method-note-desktop")).toContainText(gaps[0].note);
  if (body.devices.length) await expect(page.getByTestId("sensed-device").first()).toBeVisible();
  else await expect(page.getByTestId("devices-empty")).toContainText("Nothing found yet");
  // the network scan is available with the desktop engine
  await expect(method(page, "network").getByRole("button", { name: "Allow" })).toBeVisible();
  noErrors(errors);
});

test("pairing: the desktop app makes a code, lists paired sites and grants “devices” per site", async ({ page, request }) => {
  const errors = await prepare(page);
  await page.addInitScript((token) => {
    let cb = 0;
    (window as any).__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
    (window as any).__TAURI_INTERNALS__ = { transformCallback: () => ++cb, unregisterCallback: () => {}, invoke: async (cmd: string) => (cmd === "bridge_info" ? { url: "http://127.0.0.1:4466", uiToken: token, version: "1.0.0" } : cmd === "plugin:event|listen" ? 1 : null) };
  }, UI_TOKEN);
  await underProductionCsp(page);
  await page.goto("/#/integrations");
  const card = page.getByTestId("paired-browsers");
  await card.scrollIntoViewIfNeeded();
  await card.getByRole("button", { name: "New pairing code" }).click();
  const code = (await card.getByTestId("pairing-code").innerText()).replace(/\W/g, "").slice(-8);
  expect(code).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
  // a website pairs with that code (as the web app would), from an allowed origin
  const paired = await request.post("http://127.0.0.1:4466/bridge/pair", { headers: { origin: "http://127.0.0.1:5174", "x-omniforge-bridge": "1", "content-type": "application/json" }, data: { code } });
  expect(paired.ok()).toBe(true);
  const { token } = await paired.json();
  const asSite = () => request.get("http://127.0.0.1:4466/bridge/devices?sources=ptp", { headers: { origin: "http://127.0.0.1:5174", authorization: `Bearer ${token}` } });
  expect((await asSite()).status()).toBe(403);
  const row = card.getByTestId("paired-session").filter({ hasText: "127.0.0.1:5174" });
  await expect(row).toBeVisible({ timeout: 10_000 });
  const box = row.getByRole("checkbox", { name: /Connected hardware/i });
  await box.check();
  await expect.poll(async () => (await asSite()).status()).toBe(200);
  await box.uncheck();
  await expect.poll(async () => (await asSite()).status()).toBe(403);
  await row.getByRole("button", { name: /Unpair/i }).click();
  await expect(row).toHaveCount(0);
  noErrors(errors);
});
