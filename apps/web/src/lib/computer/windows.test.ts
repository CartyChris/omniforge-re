import { describe, expect, it } from "vitest";
import { fitWindow, resizeWindow } from "./windows";

describe("desktop windows", () => {
  it("brings a window back when the desktop gets smaller, and leaves one that fits alone", () => {
    const fits = { x: 10, y: 10, w: 400, h: 300, z: 3 };
    expect(fitWindow(fits, { width: 800, height: 640 })).toBe(fits);
    expect(fitWindow({ x: 1200, y: 900, w: 400, h: 300, z: 3 }, { width: 800, height: 640 })).toEqual({ x: 400, y: 340, w: 400, h: 300, z: 3 });
    expect(fitWindow({ x: 50, y: -20, w: 900, h: 300 }, { width: 800, height: 640 })).toEqual({ x: 0, y: 0, w: 800, h: 300 });
    expect(fitWindow(fits, { width: 0, height: 0 })).toBe(fits); // hidden desktop
  });
  it("resizes within the minimum size and the desktop's edges", () => {
    const r = { x: 100, y: 100, w: 400, h: 300 };
    expect(resizeWindow(r, 40, -10, { width: 800, height: 640 })).toEqual({ x: 100, y: 100, w: 440, h: 290 });
    expect(resizeWindow(r, 9999, 9999, { width: 800, height: 640 })).toEqual({ x: 100, y: 100, w: 700, h: 540 });
    expect(resizeWindow(r, -9999, -9999, { width: 800, height: 640 })).toEqual({ x: 100, y: 100, w: 300, h: 200 });
  });
});
