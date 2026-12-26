import { describe, expect, it } from "vitest";
import { fitWindow, moveWindow, resizeWindow } from "./windows";

const desk = { width: 800, height: 640 };
describe("desktop windows", () => {
  it("shows every window inside a smaller desktop: smaller first, then moved", () => {
    expect(fitWindow({ x: 10, y: 10, w: 400, h: 300, z: 3 }, desk)).toEqual({ x: 10, y: 10, w: 400, h: 300, z: 3 });
    expect(fitWindow({ x: 350, y: 16, w: 720, h: 440 }, desk)).toEqual({ x: 350, y: 16, w: 450, h: 440 });
    expect(fitWindow({ x: 1200, y: 900, w: 400, h: 300 }, desk)).toEqual({ x: 500, y: 440, w: 300, h: 200 });
    expect(fitWindow({ x: 50, y: 10, w: 400, h: 300 }, { width: 0, height: 0 })).toEqual({ x: 50, y: 10, w: 400, h: 300 }); // not laid out yet
  });
  it("moves a window up to the edges, never past them", () => {
    const r = { x: 100, y: 100, w: 400, h: 300 };
    expect(moveWindow(r, 40, -10, desk)).toEqual({ ...r, x: 140, y: 90 });
    expect(moveWindow(r, 9999, 9999, desk)).toEqual({ ...r, x: 400, y: 340 });
    expect(moveWindow(r, -9999, -9999, desk)).toEqual({ ...r, x: 0, y: 0 });
  });
  it("resizes within the minimum size and the desktop's edges", () => {
    const r = { x: 100, y: 100, w: 400, h: 300 };
    expect(resizeWindow(r, 40, -10, desk)).toEqual({ ...r, w: 440, h: 290 });
    expect(resizeWindow(r, 9999, 9999, desk)).toEqual({ ...r, w: 700, h: 540 });
    expect(resizeWindow(r, -9999, -9999, desk)).toEqual({ ...r, w: 300, h: 200 });
  });
});
