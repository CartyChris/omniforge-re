// Bundled into index.html as `window.OFDev` by scripts/build-artifact.mjs — the same tested parsers the web app and the engine use.
export { hostScan, HOST_SOURCES, HOST_SOURCE_LABEL } from "../../packages/core/src/hardware/devices/hostscan.js";
export { classifyUsb, usbVendor, parseMediaDeviceLabel, parseGamepadId } from "../../packages/core/src/hardware/devices/usb.js";
export { KIND_LABEL, KIND_ORDER, mergeDevices, diffInventory } from "../../packages/core/src/hardware/devices/inventory.js";
export { readExif, cameraFromFolder } from "../../packages/core/src/hardware/devices/exif.js";
