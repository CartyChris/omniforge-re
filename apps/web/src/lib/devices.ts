/**
 * Device catalog for the live preview, from the VibeApp-AI simulator: real logical (point) sizes, corner radius,
 * camera cutout and the safe-area insets UIKit/Android report, portrait [top, right, bottom, left] and landscape.
 */
export type Cutout = "island" | "notch" | "punch" | "ipad" | "none";
export type DeviceGroup = "iPhone" | "iPad" | "Android" | "Web";
export interface Device { id: string; name: string; group: DeviceGroup; w: number; h: number; scale: number; cutout: Cutout; radius: number; safeP: [number, number, number, number]; safeL: [number, number, number, number]; year: number }
export type Orientation = "portrait" | "landscape";

const d = (id: string, name: string, group: DeviceGroup, w: number, h: number, scale: number, cutout: Cutout, radius: number, safeP: Device["safeP"], safeL: Device["safeL"], year: number): Device => ({ id, name, group, w, h, scale, cutout, radius, safeP, safeL, year });

export const DEVICES: Device[] = [
  d("iphone-17-pro-max", "iPhone 17 Pro Max", "iPhone", 440, 956, 3, "island", 62, [62, 0, 34, 0], [0, 62, 21, 62], 2025),
  d("iphone-17-pro", "iPhone 17 Pro", "iPhone", 402, 874, 3, "island", 55, [62, 0, 34, 0], [0, 62, 21, 62], 2025),
  d("iphone-17", "iPhone 17", "iPhone", 402, 874, 3, "island", 55, [62, 0, 34, 0], [0, 62, 21, 62], 2025),
  d("iphone-air", "iPhone Air", "iPhone", 420, 912, 3, "island", 58, [62, 0, 34, 0], [0, 62, 21, 62], 2025),
  d("iphone-16-pro-max", "iPhone 16 Pro Max", "iPhone", 440, 956, 3, "island", 62, [62, 0, 34, 0], [0, 62, 21, 62], 2024),
  d("iphone-16-pro", "iPhone 16 Pro", "iPhone", 402, 874, 3, "island", 55, [62, 0, 34, 0], [0, 62, 21, 62], 2024),
  d("iphone-16-plus", "iPhone 16 Plus", "iPhone", 430, 932, 3, "island", 55, [59, 0, 34, 0], [0, 59, 21, 59], 2024),
  d("iphone-16", "iPhone 16", "iPhone", 393, 852, 3, "island", 55, [59, 0, 34, 0], [0, 59, 21, 59], 2024),
  d("iphone-16e", "iPhone 16e", "iPhone", 390, 844, 3, "notch", 47, [47, 0, 34, 0], [0, 47, 21, 47], 2025),
  d("iphone-15-pro-max", "iPhone 15 Pro Max", "iPhone", 430, 932, 3, "island", 55, [59, 0, 34, 0], [0, 59, 21, 59], 2023),
  d("iphone-15-pro", "iPhone 15 Pro", "iPhone", 393, 852, 3, "island", 55, [59, 0, 34, 0], [0, 59, 21, 59], 2023),
  d("iphone-15", "iPhone 15", "iPhone", 393, 852, 3, "island", 55, [59, 0, 34, 0], [0, 59, 21, 59], 2023),
  d("iphone-14-pro", "iPhone 14 Pro", "iPhone", 393, 852, 3, "island", 55, [59, 0, 34, 0], [0, 59, 21, 59], 2022),
  d("iphone-14-plus", "iPhone 14 Plus", "iPhone", 428, 926, 3, "notch", 47, [47, 0, 34, 0], [0, 47, 21, 47], 2022),
  d("iphone-14", "iPhone 14", "iPhone", 390, 844, 3, "notch", 47, [47, 0, 34, 0], [0, 47, 21, 47], 2022),
  d("iphone-13-mini", "iPhone 13 mini", "iPhone", 375, 812, 3, "notch", 44, [50, 0, 34, 0], [0, 50, 21, 50], 2021),
  d("iphone-se3", "iPhone SE (3rd gen)", "iPhone", 375, 667, 2, "none", 0, [20, 0, 0, 0], [0, 0, 0, 0], 2022),
  d("ipad-pro-13", "iPad Pro 13\"", "iPad", 1024, 1366, 2, "ipad", 18, [24, 0, 20, 0], [24, 0, 20, 0], 2024),
  d("ipad-air-11", "iPad Air 11\"", "iPad", 820, 1180, 2, "ipad", 18, [24, 0, 20, 0], [24, 0, 20, 0], 2024),
  d("ipad-mini", "iPad mini", "iPad", 744, 1133, 2, "ipad", 18, [24, 0, 20, 0], [24, 0, 20, 0], 2024),
  d("pixel-9", "Pixel 9", "Android", 412, 923, 2.625, "punch", 48, [48, 0, 24, 0], [0, 48, 24, 48], 2024),
  d("galaxy-s25", "Galaxy S25", "Android", 360, 780, 3, "punch", 44, [40, 0, 24, 0], [0, 40, 24, 40], 2025),
  d("pixel-9-pro-xl", "Pixel 9 Pro XL", "Android", 448, 998, 3, "punch", 52, [48, 0, 24, 0], [0, 48, 24, 48], 2024),
  d("galaxy-s25-ultra", "Galaxy S25 Ultra", "Android", 412, 891, 3.5, "punch", 30, [40, 0, 48, 0], [0, 40, 48, 40], 2025),
  d("pixel-tablet", "Pixel Tablet", "Android", 800, 1280, 2, "none", 18, [24, 0, 24, 0], [24, 0, 24, 0], 2023),
  d("web-desktop", "Desktop 1440", "Web", 1440, 900, 1, "none", 0, [0, 0, 0, 0], [0, 0, 0, 0], 2026),
  d("web-laptop", "Laptop 1280", "Web", 1280, 800, 1, "none", 0, [0, 0, 0, 0], [0, 0, 0, 0], 2026),
  d("web-tablet", "Tablet 768", "Web", 768, 1024, 1, "none", 0, [0, 0, 0, 0], [0, 0, 0, 0], 2026),
];
export const DEVICE_GROUPS: DeviceGroup[] = ["iPhone", "iPad", "Android", "Web"];
/** Pseudo-devices: fill the pane, or a custom W×H. */
export const RESPONSIVE = "responsive"; export const CUSTOM = "custom";

export const deviceById = (id: string) => DEVICES.find((x) => x.id === id);
export function customDevice(w: number, h: number): Device { return d(CUSTOM, `Custom ${w}×${h}`, "Web", Math.max(120, Math.min(4000, w)), Math.max(120, Math.min(4000, h)), 1, "none", 0, [0, 0, 0, 0], [0, 0, 0, 0], 2026); }
/** Logical CSS size of the screen in an orientation. */
export const screenSize = (dev: Device, o: Orientation) => (o === "landscape" ? { w: dev.h, h: dev.w } : { w: dev.w, h: dev.h });
export const insets = (dev: Device, o: Orientation) => (o === "landscape" ? dev.safeL : dev.safeP);
/** Largest scale that fits `size` (plus bezel) in `avail`, never past 1:1. */
export function fitScale(size: { w: number; h: number }, avail: { w: number; h: number }, chrome = 0) {
  if (avail.w <= 0 || avail.h <= 0) return 1;
  return Math.min(1, avail.w / (size.w + chrome * 2), avail.h / (size.h + chrome * 2));
}
/**
 * Make a document see the device's safe areas: browsers report 0 for env(safe-area-inset-*) in a frame, so the insets
 * become CSS variables and every env(safe-area-inset-X[, fallback]) in the document reads them instead.
 */
export function applySafeArea(html: string, dev: Device | null, o: Orientation): string {
  const [t, r, b, l] = dev ? insets(dev, o) : [0, 0, 0, 0];
  const vars = `<style data-omniforge-safe-area>:root{--safe-area-inset-top:${t}px;--safe-area-inset-right:${r}px;--safe-area-inset-bottom:${b}px;--safe-area-inset-left:${l}px}</style>`;
  const out = html.replace(/env\(\s*safe-area-inset-(top|right|bottom|left)\s*(,[^)]*)?\)/g, (_m, side: string, fb?: string) => `var(--safe-area-inset-${side}${fb ?? ""})`);
  return /<head[^>]*>/i.test(out) ? out.replace(/<head[^>]*>/i, (h) => h + vars) : vars + out;
}
