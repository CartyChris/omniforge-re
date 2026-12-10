/**
 * Shared shapes for connected-hardware sensing (USB/USB-C, displays/TVs, phones, cameras, network media devices).
 * Every method (WebUSB, system_profiler, sysfs, adb, SSDP, …) normalises what it saw into `SensedDevice`.
 */

export type DeviceKind =
  | "phone" | "tablet" | "camera" | "webcam" | "capture" | "display" | "tv" | "media-player" | "speaker"
  | "storage" | "audio" | "midi" | "gamepad" | "keyboard-mouse" | "hid" | "serial" | "dev-board" | "debug-probe"
  | "printer" | "network" | "bluetooth" | "hub" | "dock" | "smartcard" | "dfu" | "other";

export type Transport = "usb" | "thunderbolt" | "bluetooth" | "hdmi" | "displayport" | "network" | "nfc" | "internal" | "unknown";

/** One USB interface (alternate setting) — class/subclass/protocol are the usb.org codes. */
export interface UsbIface { class: number; subclass: number; protocol: number; name?: string }

/** What a classifier needs to know about a USB device; every field is optional because each method sees a different subset. */
export interface UsbFacts {
  vendorId?: number; productId?: number;
  deviceClass?: number; deviceSubclass?: number; deviceProtocol?: number;
  interfaces?: UsbIface[];
  manufacturer?: string; product?: string; serial?: string;
}

export interface UsbClassification {
  kind: DeviceKind;
  /** Operating modes recognised from interfaces/IDs, e.g. "MTP", "PTP", "ADB", "fastboot", "Apple usbmux", "UVC", "DFU", "USB-C alternate mode (Billboard)". */
  modes: string[];
  /** Human-readable evidence for the decision, in the order it was applied. */
  reasons: string[];
  /** Vendor name from OmniForge's curated table (undefined when unknown). */
  vendor?: string;
}

export interface SensedDevice {
  /** Stable identity for diffing across scans (e.g. "usb:05ac:12a8:<serial>" or "net:uuid:<udn>"). */
  id: string;
  name: string;
  kind: DeviceKind;
  transport: Transport;
  /** Which methods saw it ("webusb", "system_profiler", "sysfs", "adb", "ssdp", "mdns", …). */
  via: string[];
  vendor?: string; vendorId?: number; productId?: number; serial?: string;
  modes?: string[];
  /** Free-form facts worth showing (model, OS version, resolution, address, speed…). */
  details?: Record<string, string>;
  reasons?: string[];
}
