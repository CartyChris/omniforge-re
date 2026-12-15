/**
 * Small pure helpers for the 3D background scenes (no three.js here, so they can be unit-tested on their own). Everything is a function
 * of its arguments only, so a scene built from them draws the same still frame every time.
 */

/** x wrapped into [0, span). */
export const wrap = (x: number, span: number) => ((x % span) + span) % span;

/** Smoothstep on 0…1 (clamped). */
export const smooth01 = (x: number) => { const k = Math.max(0, Math.min(1, x)); return k * k * (3 - 2 * k); };

/** A stable pseudo-random number in [0, 1) for an integer pair (e.g. an instance and the cycle it is on). */
export function hash01(a: number, b: number): number {
  let h = (Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b) >>> 0; h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0; h = (h ^ (h >>> 16)) >>> 0;
  return h / 4294967296;
}

/** Which repetition of a looping event (period `period`, offset `phase`) time `t` falls in, and how far through it (0…1). */
export function cycle(t: number, period: number, phase: number): { n: number; u: number } {
  const x = (t + phase) / period; const n = Math.floor(x);
  return { n, u: x - n };
}

/**
 * Height of the sand at (x, z): diagonal ridges with a gentle windward slope and a steeper lee face (a phase-modulated sine), on top of
 * slow broad swells. Bounded to roughly −4.3 … 4.3.
 */
export function duneHeight(x: number, z: number): number {
  const u = x * 0.08 + z * 0.19 + Math.sin(x * 0.021 + z * 0.013) * 2.4;
  const f = 0.5 + 0.5 * Math.sin(u + 0.75 * Math.sin(u));
  return f * f * 2.8 + Math.sin(x * 0.017 + 1.3) * 1.7 + Math.sin(z * 0.031 + x * 0.008) * 1.2 - 1.4;
}
