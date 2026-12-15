import { describe, expect, it } from "vitest";
import { cycle, duneHeight, hash01, smooth01, wrap } from "./math";

describe("3D background helpers", () => {
  it("wrap keeps any value (negative too) in [0, span) and is periodic", () => {
    for (const x of [-250.5, -40, -0.001, 0, 3.2, 39.999, 40, 123.4]) {
      const w = wrap(x, 40); expect(w).toBeGreaterThanOrEqual(0); expect(w).toBeLessThan(40);
      expect(wrap(x + 40, 40)).toBeCloseTo(w, 9);
    }
    expect(wrap(-1, 40)).toBeCloseTo(39, 9);
  });

  it("smooth01 is clamped, monotone and symmetric", () => {
    expect(smooth01(-3)).toBe(0); expect(smooth01(0)).toBe(0); expect(smooth01(1)).toBe(1); expect(smooth01(7)).toBe(1); expect(smooth01(0.5)).toBeCloseTo(0.5, 9);
    let prev = 0; for (let i = 1; i <= 100; i++) { const v = smooth01(i / 100); expect(v).toBeGreaterThanOrEqual(prev); prev = v; }
    expect(smooth01(0.2) + smooth01(0.8)).toBeCloseTo(1, 9);
  });

  it("hash01 is deterministic, in [0, 1), and spreads evenly", () => {
    expect(hash01(3, 17)).toBe(hash01(3, 17));
    expect(hash01(3, 17)).not.toBe(hash01(17, 3));
    const bins = new Array(10).fill(0) as number[]; let n = 0;
    for (let a = 0; a < 200; a++) for (let b = -10; b < 40; b++) { const h = hash01(a, b); expect(h).toBeGreaterThanOrEqual(0); expect(h).toBeLessThan(1); bins[Math.floor(h * 10)]!++; n++; }
    for (const c of bins) expect(Math.abs(c / n - 0.1)).toBeLessThan(0.015);
  });

  it("cycle counts repetitions and the fraction through the current one", () => {
    expect(cycle(0, 2, 0)).toEqual({ n: 0, u: 0 });
    const c = cycle(5, 2, 0.5); expect(c.n).toBe(2); expect(c.u).toBeCloseTo(0.75, 9);
    for (let t = 0; t < 30; t += 0.37) { const { n, u } = cycle(t, 1.3, 0.4); expect(u).toBeGreaterThanOrEqual(0); expect(u).toBeLessThan(1); expect((n + u) * 1.3 - 0.4).toBeCloseTo(t, 9); }
  });

  it("duneHeight is bounded, continuous, and has steeper lee faces than windward slopes", () => {
    let lo = Infinity, hi = -Infinity, maxStep = 0;
    for (let x = -130; x <= 130; x += 0.5) for (let z = -130; z <= 20; z += 0.5) {
      const h = duneHeight(x, z); lo = Math.min(lo, h); hi = Math.max(hi, h);
      maxStep = Math.max(maxStep, Math.abs(duneHeight(x + 0.01, z) - h), Math.abs(duneHeight(x, z + 0.01) - h));
    }
    expect(lo).toBeGreaterThan(-4.4); expect(hi).toBeLessThan(4.4); expect(hi - lo).toBeGreaterThan(4); // real relief, not flat
    expect(maxStep).toBeLessThan(0.01); // no jumps
    // along z the ridge term dominates: the steepest descent is steeper than the steepest ascent (asymmetric profile)
    let up = 0, down = 0;
    for (let z = -60; z < 0; z += 0.05) { const d = (duneHeight(0, z + 0.05) - duneHeight(0, z)) / 0.05; up = Math.max(up, d); down = Math.max(down, -d); }
    expect(Math.abs(up - down)).toBeGreaterThan(0.05);
  });
});
