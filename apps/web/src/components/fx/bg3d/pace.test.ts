import { describe, expect, it } from "vitest";
import { FPS_BLURRED, afterLoss, frameDue, pixelRatio, qualityGovernor } from "./pace";

/** Frames drawn in one second on a display refreshing at `hz`. */
function drawn(hz: number, fps?: number) { let last = 0, n = 0; for (let i = 1; i <= hz; i++) { const now = (i * 1000) / hz; if (frameDue(now - last, fps)) { n++; last = now; } } return n; }

describe("3D background pacing", () => {
  it("draws every frame at 60 Hz, half of them at 120 Hz, and about 30 a second in an unfocused window", () => {
    expect(drawn(60)).toBe(60); expect(drawn(120)).toBe(60); expect(drawn(240)).toBe(60); expect(drawn(75)).toBe(75);
    expect(drawn(60, FPS_BLURRED)).toBe(30); expect(drawn(120, FPS_BLURRED)).toBe(30);
  });

  it("caps the pixel ratio at 1.5 and the whole canvas at five million pixels", () => {
    expect(pixelRatio(3, 390, 844)).toBe(1.5); expect(pixelRatio(1, 1440, 900)).toBe(1); expect(pixelRatio(0, 800, 600)).toBe(1);
    expect(pixelRatio(2, 1920, 1080)).toBe(1.5); // 4.7 million pixels
    const r = pixelRatio(2, 3840, 2160); expect(r * r * 3840 * 2160).toBeCloseTo(5_000_000, 0);
    expect(pixelRatio(2, 390, 844, 1)).toBeCloseTo(1.05, 9); expect(pixelRatio(2, 390, 844, 9)).toBeCloseTo(0.75, 9);
  });

  it("lowers quality after a steadily slow stretch, not after one stall, and stops at the lowest step", () => {
    const g = qualityGovernor();
    for (let i = 0; i < 200; i++) expect(g.frame(i === 20 ? 900 : 16.7)).toBe(false);
    expect(g.step).toBe(0);
    let drops = 0; for (let i = 0; i < 400; i++) if (g.frame(55)) drops++;
    expect(drops).toBe(2); expect(g.step).toBe(2);
  });

  it("restarts after a lost GPU context, but gives up when it keeps being lost", () => {
    let times: number[] = []; const retries: boolean[] = [];
    for (const now of [0, 1000, 2000, 3000]) { const r = afterLoss(times, now); times = r.times; retries.push(r.retry); }
    expect(retries).toEqual([true, true, true, false]);
    expect(afterLoss(times, 120_000)).toEqual({ times: [120_000], retry: true }); // old losses are forgotten
  });
});
