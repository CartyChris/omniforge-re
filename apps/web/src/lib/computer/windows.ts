/** Where the desktop's windows may be: pure geometry, so a window can never be lost outside the desktop. */
export const MIN_W = 300;
export const MIN_H = 200;
export interface WinRect { x: number; y: number; w: number; h: number }
export interface DeskSize { width: number; height: number }

const clamp = (v: number, max: number) => Math.max(0, Math.min(v, max));

/**
 * The window as it is shown on this desktop: made smaller first (so windows side by side stay so), then moved, until all of
 * it is on the desktop. The kept position and size are not changed, so a bigger browser window brings them back.
 */
export function fitWindow<T extends WinRect>(r: T, d: DeskSize): T {
  if (!(d.width > 0 && d.height > 0)) return r; // not laid out yet
  const x = Math.max(0, r.x); const y = Math.max(0, r.y);
  const w = Math.min(r.w, Math.max(MIN_W, d.width - x)); const h = Math.min(r.h, Math.max(MIN_H, d.height - y));
  return { ...r, x: clamp(x, d.width - w), y: clamp(y, d.height - h), w, h };
}

/** The window moved by dx, dy, all of it still on the desktop. */
export function moveWindow<T extends WinRect>(r: T, dx: number, dy: number, d: DeskSize): T {
  return { ...r, x: clamp(r.x + dx, d.width - r.w), y: clamp(r.y + dy, d.height - r.h) };
}

/** The window resized by dx, dy: at least the minimum size, at most up to the desktop's right and bottom edges. */
export function resizeWindow<T extends WinRect>(r: T, dx: number, dy: number, d: DeskSize): T {
  return { ...r, w: Math.max(MIN_W, Math.min(d.width - r.x, r.w + dx)), h: Math.max(MIN_H, Math.min(d.height - r.y, r.h + dy)) };
}
