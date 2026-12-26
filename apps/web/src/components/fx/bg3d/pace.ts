/**
 * When and how finely a 3D background draws (no three.js or DOM here, so it can be unit-tested on its own). A background is decoration
 * that may stay on for hours: it draws about FPS_MAX frames a second whatever the display's refresh rate, slows down when the window
 * loses focus and rests after BLUR_REST_MS without it, and gives up resolution on a GPU that cannot keep up.
 */
export const DPR_MAX = 1.5;
/** Most pixels a background draws, so a 4K or 5K window does not cost several times what a laptop's does. */
export const PIXELS_MAX = 5_000_000;
export const FPS_MAX = 60;
export const FPS_BLURRED = 30;
export const BLUR_REST_MS = 60_000;
/** Shares of the full pixel ratio, best first. */
export const QUALITY_STEPS = [1, 0.7, 0.5] as const;

/** Whether a new frame is due. The slack covers frames landing early, and lets a 75 Hz display draw every frame instead of every other one. */
export const frameDue = (sinceLast: number, fps: number = FPS_MAX) => sinceLast >= 1000 / fps - 4;

/** The canvas pixel ratio for a host of w × h CSS pixels at a quality step. */
export function pixelRatio(dpr: number, w: number, h: number, step = 0): number {
  const full = Math.min(dpr > 0 ? dpr : 1, DPR_MAX, Math.sqrt(PIXELS_MAX / Math.max(1, w * h)));
  return full * QUALITY_STEPS[Math.min(step, QUALITY_STEPS.length - 1)]!;
}

const WINDOW = 40, SLOW_MS = 34, SLOW_SHARE = 0.7;
/**
 * Watches frame intervals and steps quality down when most of a window of frames ran slower than about 30 a second. It counts slow frames
 * rather than averaging, so one long stall does not lower quality, and never steps back up, so it cannot flip back and forth.
 */
export function qualityGovernor() {
  let step = 0, n = 0, slow = 0;
  return {
    get step() { return step; },
    /** Feed one frame interval in ms; true when the quality step just changed. */
    frame(ms: number): boolean {
      n++; if (ms > SLOW_MS) slow++;
      if (n < WINDOW) return false;
      const drop = slow >= WINDOW * SLOW_SHARE && step < QUALITY_STEPS.length - 1;
      n = 0; slow = 0; if (drop) step++;
      return drop;
    },
  };
}

/** After the GPU context is lost: restart, unless it was lost more than `max` times in the last minute (then stay on the CSS look). */
export function afterLoss(times: number[], now: number, max = 3): { times: number[]; retry: boolean } {
  const recent = [...times.filter((t) => now - t < 60_000), now];
  return { times: recent, retry: recent.length <= max };
}
