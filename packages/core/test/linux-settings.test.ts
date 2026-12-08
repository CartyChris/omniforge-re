import { describe, expect, it } from "vitest";
import { guestNetSetup, LINUX_IMAGE, maxUploadBytes, netDeviceConfig } from "../src/linux/sandbox";

describe("linux sandbox settings", () => {
  it("sizes the upload limit from the VM's RAM", () => {
    expect(maxUploadBytes(128)).toBe(51 * 1024 * 1024);
    expect(maxUploadBytes(512)).toBe(204 * 1024 * 1024);
    expect(maxUploadBytes(1)).toBe(maxUploadBytes(64));
    expect(maxUploadBytes(LINUX_IMAGE.memoryMb)).toBeGreaterThanOrEqual(32 * 1024 * 1024);
  });
  it("maps network modes to v86 net_device settings and validates URLs", () => {
    expect(netDeviceConfig("off")).toBeUndefined();
    expect(netDeviceConfig("fetch")).toEqual({ type: "virtio", relay_url: "fetch" });
    expect(netDeviceConfig("fetch", { corsProxy: "https://p.example/?url=" })).toEqual({ type: "virtio", relay_url: "fetch", cors_proxy: "https://p.example/?url=" });
    expect(() => netDeviceConfig("fetch", { corsProxy: "javascript:alert(1)" })).toThrow(/CORS proxy/);
    expect(netDeviceConfig("wisp", { wispUrl: "wisps://relay.example/" })).toEqual({ type: "virtio", relay_url: "wisps://relay.example/" });
    expect(() => netDeviceConfig("wisp", { wispUrl: "" })).toThrow(/Wisp/);
    expect(() => netDeviceConfig("wisp", { wispUrl: "https://x" })).toThrow(/Wisp/);
    expect(guestNetSetup("fetch")).toContain("http_proxy=http://192.168.86.1:80/");
    expect(guestNetSetup("wisp")).toBe("unset http_proxy HTTP_PROXY");
  });
});
