import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  PTP_CONTAINER, PTP_OP, PTP_READ_ONLY_OPS, PTP_RESPONSE, PtpError, PtpReader, classifyPtpDevice, encodePtpContainer,
  parseDeviceInfo, parsePtpContainer, parseStorageIds, parseStorageInfo, ptpCommand, ptpDevicePropName, ptpDeviceToSensed,
  ptpEventName, ptpOpName, ptpResponse, ptpResponseName, ptpVendorExtensionName, readPtpIdentity, u64ToNumber,
  type PtpIo,
} from "../src/hardware/devices/ptp";

interface Fixture {
  devices: Array<{
    name: string; usb: { vendorId: number; productId: number }; expectedKind: string; behaviour: string[];
    deviceInfoHex: string; deviceInfo: Record<string, unknown>; storageIdsHex: string; storageIds: number[];
    storages: Array<{ id: number; available: boolean; infoHex: string | null; info: Record<string, unknown> | null }>;
    session: Array<{ host: string; device: string[] }>;
  }>;
  real: Array<{ name: string; deviceInfoHex: string; deviceInfo: Record<string, unknown>; expectedKind: string }>;
  commands: Array<{ code: number; tid: number; params: number[]; hex: string }>;
  responses: Array<{ type: number; code: number; tid: number; params: number[]; hex: string }>;
}
const fx: Fixture = JSON.parse(readFileSync(join(__dirname, "fixtures/devices/ptp/expected.json"), "utf8"));
const unhex = (h: string) => new Uint8Array(h.match(/../g)?.map((b) => parseInt(b, 16)) ?? []);
const tohex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

/** A scripted device: each host command must match the script; the device's answers are then queued as USB transfers. */
function fakeDevice(script: Array<{ host: string; device: string[] }>, packet = 512) {
  const sent: string[] = [];
  const transfers: Uint8Array[] = [];
  let step = 0;
  let waiting: (() => void) | undefined;
  const io: PtpIo = {
    async send(b) {
      const h = tohex(b);
      sent.push(h);
      const s = script[step++];
      if (!s) throw new Error(`unexpected extra command ${h}`);
      expect(h).toBe(s.host);
      for (const d of s.device) transfers.push(unhex(d));
      waiting?.();
    },
    async receive(maxLen) {
      while (!transfers.length) await new Promise<void>((r) => { waiting = r; }); // hangs when the script has nothing
      const t = transfers[0]!;
      const n = Math.min(maxLen, packet, t.length);
      const out = t.slice(0, n);
      if (n === t.length) transfers.shift(); else transfers[0] = t.slice(n);
      return out;
    },
  };
  return { io, sent, remaining: () => script.length - step };
}

describe("PTP containers", () => {
  it("ptpCommand matches the independent Python encoder byte for byte", () => {
    for (const c of fx.commands) expect(tohex(ptpCommand(c.code, c.tid, c.params))).toBe(c.hex);
  });
  it("parsePtpContainer reads commands, responses and events from the fixture", () => {
    for (const c of fx.commands) {
      const p = parsePtpContainer(unhex(c.hex));
      expect(p).toMatchObject({ type: 1, code: c.code, transactionId: c.tid, params: c.params, length: 12 + 4 * c.params.length });
    }
    for (const r of fx.responses) {
      const p = parsePtpContainer(unhex(r.hex));
      expect(p).toMatchObject({ type: r.type, code: r.code, transactionId: r.tid, params: r.params });
    }
    expect(tohex(ptpResponse(0x2001, 9, [0x00010001, 42]))).toBe(fx.responses[1]!.hex);
  });
  it("data containers keep the payload and ignore trailing bytes", () => {
    const c = encodePtpContainer(PTP_CONTAINER.Data, PTP_OP.GetStorageIDs, 4, new Uint8Array([1, 0, 0, 0, 1, 0, 1, 0]));
    const withJunk = new Uint8Array([...c, 0xaa, 0xbb]);
    const p = parsePtpContainer(withJunk);
    expect(p.params).toEqual([]);
    expect(parseStorageIds(p.payload)).toEqual([0x00010001]);
  });
  it("rejects malformed containers with PtpError", () => {
    expect(() => parsePtpContainer(new Uint8Array(11))).toThrow(PtpError);
    const c = ptpCommand(0x1001, 0);
    expect(() => parsePtpContainer(c.subarray(0, 11))).toThrow(/12 header bytes/);
    const long = ptpCommand(0x1002, 0, [1]); new DataView(long.buffer).setUint32(0, 400, true);
    expect(() => parsePtpContainer(long)).toThrow(/declares 400 bytes/);
    const short = ptpCommand(0x1001, 0); new DataView(short.buffer).setUint32(0, 8, true);
    expect(() => parsePtpContainer(short)).toThrow(/shorter than its header/);
    const badType = ptpCommand(0x1001, 0); new DataView(badType.buffer).setUint16(4, 9, true);
    expect(() => parsePtpContainer(badType)).toThrow(/unknown PTP container type 9/);
    const odd = encodePtpContainer(PTP_CONTAINER.Response, 0x2001, 0, new Uint8Array(3));
    expect(() => parsePtpContainer(odd)).toThrow(/parameter bytes/);
    expect(() => ptpCommand(0x1001, 0, [1, 2, 3, 4, 5, 6])).toThrow(/at most 5/);
    expect(() => ptpCommand(0x1001, -1)).toThrow(PtpError);
    expect(() => ptpCommand(0x1001, 0, [2 ** 32])).toThrow(/u32/);
  });
});

describe("PTP names", () => {
  it("names operations, responses, events, properties and vendor extensions", () => {
    expect(ptpOpName(0x1001)).toBe("GetDeviceInfo");
    expect(ptpOpName(0x9801)).toBe("GetObjectPropsSupported");
    expect(ptpOpName(0x9101)).toBe("Vendor operation 0x9101");
    expect(ptpOpName(0x1fff)).toBe("Operation 0x1FFF");
    expect(ptpResponseName(0x2001)).toBe("OK");
    expect(ptpResponseName(0x201e)).toBe("SessionAlreadyOpen");
    expect(ptpResponseName(0x2019)).toBe("DeviceBusy");
    expect(ptpResponseName(0xa809)).toBe("MTP_ObjectTooLarge");
    expect(ptpEventName(0x4008)).toBe("DeviceInfoChanged");
    expect(ptpEventName(0xc101)).toBe("Vendor event 0xC101");
    expect(ptpDevicePropName(0x5001)).toBe("BatteryLevel");
    expect(ptpDevicePropName(0xd402)).toBe("MTP_DeviceFriendlyName");
    expect([6, 1, 0xa, 0xb, 0xe, 0x11, 0x1c].map(ptpVendorExtensionName)).toEqual(["Microsoft (MTP)", "Eastman Kodak", "Nikon", "Canon", "Fujifilm", "Sony", "Panasonic"]);
    expect(ptpVendorExtensionName(0)).toBeUndefined();
    expect(PTP_OP.GetDevicePropValue).toBe(0x1015);
    expect(PTP_RESPONSE.OperationNotSupported).toBe(0x2005);
  });
  it("the runner's operation allow-list holds identity queries only", () => {
    expect([...PTP_READ_ONLY_OPS].sort()).toEqual([0x1001, 0x1002, 0x1003, 0x1004, 0x1005]);
    for (const op of [PTP_OP.DeleteObject, PTP_OP.FormatStore, PTP_OP.SendObject, PTP_OP.SetDevicePropValue, PTP_OP.GetObject, PTP_OP.InitiateCapture])
      expect(PTP_READ_ONLY_OPS.has(op)).toBe(false);
  });
});

describe("PTP datasets match the Python fixture", () => {
  for (const d of fx.devices) {
    it(`${d.name}: DeviceInfo, StorageIDs, StorageInfo`, () => {
      const info = parseDeviceInfo(unhex(d.deviceInfoHex));
      expect(info).toMatchObject(d.deviceInfo);
      expect(parseStorageIds(unhex(d.storageIdsHex))).toEqual(d.storageIds);
      for (const s of d.storages) if (s.infoHex) expect(parseStorageInfo(unhex(s.infoHex))).toEqual(s.info);
      expect(classifyPtpDevice(info).kind).toBe(d.expectedKind);
    });
  }
  for (const r of fx.real) {
    it(`real capture ${r.name}`, () => {
      const info = parseDeviceInfo(unhex(r.deviceInfoHex));
      expect(info).toMatchObject(r.deviceInfo);
      expect(info).toMatchObject({ manufacturer: "asus", model: "Nexus 7", isMtp: true, vendorExtensionName: "Microsoft (MTP)" });
      expect(classifyPtpDevice(info).kind).toBe(r.expectedKind);
    });
  }
  it("derived fields", () => {
    const byName = Object.fromEntries(fx.devices.map((d) => [d.name, parseDeviceInfo(unhex(d.deviceInfoHex))]));
    expect(byName["android-phone-mtp"]!.isMtp).toBe(true);
    expect(byName["gopro-mtp"]!.isMtp).toBe(true);
    expect(byName["canon-eos-dslr"]!).toMatchObject({ isMtp: false, vendorExtensionName: "Canon" });
    expect(byName["iphone-ptp"]!.isMtp).toBe(false);
    expect(byName["iphone-ptp"]!.vendorExtensionName).toBeUndefined();
  });
  it("u64 values above 2^53 become null instead of a silently wrong number", () => {
    expect(u64ToNumber(2n ** 53n - 1n)).toBe(Number.MAX_SAFE_INTEGER);
    expect(u64ToNumber(0xffffffffffffffffn)).toBeNull();
    const s = fx.devices[0]!.storages[0]!;
    const b = unhex(s.infoHex!);
    new DataView(b.buffer).setBigUint64(6, 0xffffffffffffffffn, true);
    expect(parseStorageInfo(b).maxCapacity).toBeNull();
  });
});

describe("PTP malformed datasets", () => {
  const good = unhex(fx.devices[0]!.deviceInfoHex);
  it("truncation anywhere throws PtpError", () => {
    for (let n = 0; n < good.length; n++) expect(() => parseDeviceInfo(good.subarray(0, n)), `cut at ${n}`).toThrow(PtpError);
    const si = unhex(fx.devices[3]!.storages[0]!.infoHex!);
    for (let n = 0; n < si.length; n++) expect(() => parseStorageInfo(si.subarray(0, n))).toThrow(PtpError);
  });
  it("a string running past the end throws", () => {
    // VendorExtensionDesc length byte at offset 8 claims 200 code units
    const b = good.slice(); b[8] = 200;
    expect(() => parseDeviceInfo(b)).toThrow(/VendorExtensionDesc needs 400 bytes/);
  });
  it("an array count too large throws before allocating", () => {
    const b = good.slice();
    new DataView(b.buffer).setUint32(11, 0xfffffff0, true); // OperationsSupported count (after desc len 0 and FunctionalMode)
    expect(() => parseDeviceInfo(b)).toThrow(/OperationsSupported claims 4294967280 elements/);
    expect(() => parseStorageIds(new Uint8Array([5, 0, 0, 0, 1, 0, 1, 0]))).toThrow(PtpError);
  });
  it("strings stop at the first NUL and accept UCS-2 outside Latin-1", () => {
    const units = [0x00e9, 0x65e5, 0x0041, 0];
    const b = new Uint8Array(1 + units.length * 2); b[0] = units.length;
    units.forEach((u, i) => { b[1 + 2 * i] = u & 0xff; b[2 + 2 * i] = u >> 8; });
    expect(new PtpReader(b).string()).toBe("é日A");
    expect(new PtpReader(new Uint8Array([0])).string()).toBe("");
  });
});

describe("readPtpIdentity replays scripted devices", () => {
  for (const packet of [512, 64]) {
    for (const d of fx.devices) {
      it(`${d.name} (${packet}-byte transfers)`, async () => {
        const dev = fakeDevice(d.session, packet);
        const id = await readPtpIdentity(dev.io, { timeoutMs: 1000, busyDelayMs: 0, chunkSize: packet });
        expect(dev.remaining()).toBe(0);
        expect(dev.sent).toEqual(d.session.map((s) => s.host));
        expect(id.deviceInfo).toMatchObject(d.deviceInfo);
        expect(id.session).toBe(d.behaviour.includes("already-open") ? "already-open" : "opened");
        expect(id.storages.map((s) => s.id)).toEqual(d.storageIds);
        for (const s of d.storages) {
          const got = id.storages.find((x) => x.id === s.id)!;
          expect(got.available).toBe(s.available);
          if (d.behaviour.includes("storageinfo-unsupported")) expect(got.note).toBe("GetStorageInfo not supported");
          else if (s.info) expect(got.info).toEqual(s.info);
        }
        const sensed = ptpDeviceToSensed(id.deviceInfo, d.usb, id.storages);
        expect(sensed.kind).toBe(d.expectedKind);
        expect(sensed.id).toBe(`ptp:${d.usb.vendorId.toString(16).padStart(4, "0")}:${d.usb.productId.toString(16).padStart(4, "0")}:${d.deviceInfo.serialNumber}`);
        expect(sensed.transport).toBe("usb");
      });
    }
  }

  it("SensedDevice details for an Android phone", async () => {
    const d = fx.devices.find((x) => x.name === "android-phone-mtp")!;
    const id = await readPtpIdentity(fakeDevice(d.session).io, { timeoutMs: 1000 });
    const s = ptpDeviceToSensed(id.deviceInfo, d.usb, id.storages);
    expect(s).toMatchObject({ name: "Google Pixel 7", kind: "phone", vendor: "Google", vendorId: 0x18d1, productId: 0x4ee1, serial: "28311FDH2001KX", modes: ["MTP"], via: ["ptp"] });
    expect(s.details).toMatchObject({ model: "Pixel 7", firmware: "1.0", "operations supported": "29" });
    expect(s.details!["vendor extension"]).toContain("Microsoft (MTP) — microsoft.com: 1.0; android.com: 1.0;");
    expect(s.details!.storages).toBe("Internal shared storage: 71.5 GB free of 118 GB (Fixed RAM, read-write)");
    const canon = fx.devices[0]!;
    const c = ptpDeviceToSensed(parseDeviceInfo(unhex(canon.deviceInfoHex)), {});
    expect(c).toMatchObject({ name: "Canon EOS 5D Mark IV", kind: "camera", modes: ["PTP"] });
    expect(c.id.startsWith("ptp:????:????:")).toBe(true);
  });

  it("one data container split over many transfers, with a zero-length packet after it", async () => {
    const d = fx.devices[3]!;
    const transfers = [...d.session[0]!.device.map(unhex)];
    const data = transfers[0]!;
    const chunks = [data.subarray(0, 5), data.subarray(5, 12), data.subarray(12, 100), data.subarray(100), new Uint8Array(0), transfers[1]!];
    let sent = 0;
    const io: PtpIo = { async send() { sent++; }, async receive() { const c = chunks.shift(); if (!c) return new Promise<Uint8Array>(() => {}); return c; } };
    // only GetDeviceInfo is scripted: OpenSession then times out
    await expect(readPtpIdentity(io, { timeoutMs: 50 })).rejects.toMatchObject({ kind: "timeout" });
    expect(sent).toBe(2);
  });

  it("a silent device surfaces a readable timeout instead of hanging", async () => {
    const io: PtpIo = { async send() {}, receive: () => new Promise<Uint8Array>(() => {}) };
    const err = await readPtpIdentity(io, { timeoutMs: 30 }).catch((e) => e);
    expect(err).toBeInstanceOf(PtpError);
    expect(err.kind).toBe("timeout");
    expect(err.message).toMatch(/did not answer GetDeviceInfo within 30 ms/);
  });

  it("a stuck send times out too", async () => {
    const io: PtpIo = { send: () => new Promise<void>(() => {}), receive: () => new Promise<Uint8Array>(() => {}) };
    await expect(readPtpIdentity(io, { timeoutMs: 20 })).rejects.toThrow(/sending the command/);
  });

  it("GetDeviceInfo error responses and absurd lengths become PtpError", async () => {
    const busy = fakeDevice([{ host: tohex(ptpCommand(0x1001, 0)), device: [tohex(ptpResponse(0x2002, 0))] }]);
    await expect(readPtpIdentity(busy.io, { timeoutMs: 200 })).rejects.toMatchObject({ kind: "response", responseCode: 0x2002, message: expect.stringMatching(/GeneralError/) });
    const huge = encodePtpContainer(2, 0x1001, 0, new Uint8Array(4)); new DataView(huge.buffer).setUint32(0, 0x7fffffff, true);
    const big = fakeDevice([{ host: tohex(ptpCommand(0x1001, 0)), device: [tohex(huge)] }]);
    await expect(readPtpIdentity(big.io, { timeoutMs: 200 })).rejects.toMatchObject({ kind: "too-large" });
    const tiny = encodePtpContainer(2, 0x1001, 0); new DataView(tiny.buffer).setUint32(0, 4, true);
    const bad = fakeDevice([{ host: tohex(ptpCommand(0x1001, 0)), device: [tohex(tiny)] }]);
    await expect(readPtpIdentity(bad.io, { timeoutMs: 200 })).rejects.toMatchObject({ kind: "malformed" });
  });

  it("a device that wants a session before GetDeviceInfo, and rejects GetStorageIDs", async () => {
    const d = fx.devices[3]!;
    const [infoData] = d.session[0]!.device;
    const info = parsePtpContainer(unhex(infoData!)).payload;
    const script = [
      { host: tohex(ptpCommand(0x1001, 0)), device: [tohex(ptpResponse(0x2003, 0))] },
      { host: tohex(ptpCommand(0x1002, 0, [1])), device: [tohex(ptpResponse(0x2001, 0))] },
      { host: tohex(ptpCommand(0x1001, 1)), device: [tohex(encodePtpContainer(2, 0x1001, 1, info)), tohex(ptpResponse(0x2001, 1))] },
      { host: tohex(ptpCommand(0x1004, 2)), device: [tohex(ptpResponse(0x2005, 2))] },
      { host: tohex(ptpCommand(0x1003, 3)), device: [tohex(ptpResponse(0x2001, 3))] },
    ];
    const dev = fakeDevice(script);
    const id = await readPtpIdentity(dev.io, { timeoutMs: 500 });
    expect(dev.remaining()).toBe(0);
    expect(id.storages).toEqual([]);
    expect(id.warnings).toContain("GetStorageIDs answered OperationNotSupported");
    expect(id.transcript.map((t) => `${t.op}:${t.response}`)).toEqual([
      "GetDeviceInfo:SessionNotOpen", "OpenSession:OK", "GetDeviceInfo:OK", "GetStorageIDs:OperationNotSupported", "CloseSession:OK",
    ]);
  });

  it("an OpenSession refusal still returns the DeviceInfo", async () => {
    const d = fx.devices[4]!;
    const script = [d.session[0]!, { host: tohex(ptpCommand(0x1002, 0, [1])), device: [tohex(ptpResponse(0x2002, 0))] }];
    const id = await readPtpIdentity(fakeDevice(script).io, { timeoutMs: 500 });
    expect(id.session).toBe("not-opened");
    expect(id.deviceInfo.model).toBe("iPhone");
    expect(id.warnings[0]).toMatch(/OpenSession answered GeneralError/);
  });
});
