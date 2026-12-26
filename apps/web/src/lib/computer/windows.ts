/** Where the desktop's windows may be: pure geometry, so a window can never be lost outside the desktop. */
export const MIN_W = 300;
export const MIN_H = 200;
export interface WinRect { x: number; y: number; w: number; h: number }
export interface DeskSize { width: number; height: number }

/** The window moved (and, only when it is larger than the desktop, shrunk) so that all of it is on the desktop. */
export function fitWindow<T extends WinRect>(r: T, d: DeskSize): T {
  if (!(d.width > 0 && d.height > 0)) return r; // not laid out yet
  const w = Math.min(r.w, Math.max(MIN_W, d.width)); const h = Math.min(r.h, Math.max(MIN_H, d.height));
  const x = Math.max(0, Math.min(r.x, d.width - w)); const y = Math.max(0, Math.min(r.y, d.height - h));
  return x === r.x && y === r.y && w === r.w && h === r.h ? r : { ...r, x, y, w, h };
}

/** The window resized by dx, dy: at least the minimum size, at most up to the desktop's right and bottom edges. */
export function resizeWindow<T extends WinRect>(r: T, dx: number, dy: number, d: DeskSize): T {
  return { ...r, w: Math.max(MIN_W, Math.min(d.width - r.x, r.w + dx)), h: Math.max(MIN_H, Math.min(d.height - r.y, r.h + dy)) };
}
