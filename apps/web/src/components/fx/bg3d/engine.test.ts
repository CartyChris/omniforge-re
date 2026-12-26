import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Color } from "three";
import { SCENES, startBackground, type BgPalette } from "./engine";
import { BLUR_REST_MS } from "./pace";

/** The engine's loop without a GPU: a stand-in renderer that records what it is told, on a page made of event targets and a hand-driven clock. */
const gl = vi.hoisted(() => ({ clear: "", renders: 0, disposed: 0, size: [0, 0] }));
vi.mock("three", async (original) => ({
  ...(await original<typeof import("three")>()),
  WebGLRenderer: class {
    setPixelRatio() {} setSize(w: number, h: number) { gl.size = [w, h]; } setClearColor(c: Color) { gl.clear = `#${c.getHexString()}`; }
    render() { gl.renders++; } dispose() { gl.disposed++; } forceContextLoss() {} getContext() { return { getExtension: () => null }; }
  },
}));

const DARK: BgPalette = { bg: "#101010", colors: ["#803030", "#308030", "#303080"] }, LIGHT: BgPalette = { bg: "#f0f0f0", colors: ["#c08080", "#80c080", "#8080c0"] };
let win: EventTarget & { devicePixelRatio: number }, doc: EventTarget & { hidden: boolean }, canvases: Set<EventTarget>, frames: Map<number, (t: number) => void>, now: number, onResize: () => void;
/** Run display frames at 60 Hz for `ms`. */
const run = (ms: number) => { for (let i = 0; i < ms / 16.7; i++) { now += 16.7; const due = [...frames.values()]; frames.clear(); due.forEach((f) => f(now)); } };
const begin = (over = {}) => startBackground({ clientWidth: 800, clientHeight: 600, appendChild: (c: EventTarget) => canvases.add(c) } as unknown as HTMLElement, { kind: "particles", palette: DARK, animate: true, ...over });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  Object.assign(gl, { clear: "", renders: 0, disposed: 0 }); canvases = new Set(); frames = new Map(); now = 1000; let id = 0;
  win = Object.assign(new EventTarget(), { devicePixelRatio: 1, setTimeout: (f: () => void, ms: number) => setTimeout(f, ms) });
  doc = Object.assign(new EventTarget(), { hidden: false, createElement: () => { const c = Object.assign(new EventTarget(), { dataset: {}, setAttribute() {}, getContext: () => ({ getExtension: () => null }), remove: () => canvases.delete(c) }); return c; } });
  vi.stubGlobal("window", win); vi.stubGlobal("document", doc); vi.stubGlobal("navigator", {}); vi.stubGlobal("performance", { now: () => now });
  vi.stubGlobal("requestAnimationFrame", (f: (t: number) => void) => { frames.set(++id, f); return id; }); vi.stubGlobal("cancelAnimationFrame", (n: number) => { frames.delete(n); });
  vi.stubGlobal("ResizeObserver", class { constructor(f: () => void) { onResize = f; } observe() {} disconnect() {} });
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("3D background engine", () => {
  it("slows down when the window loses focus, rests after a minute, and starts again on focus or when the pointer moves over it", async () => {
    const e = (await begin())!; const count = (ms: number) => { const n = gl.renders; run(ms); return gl.renders - n; };
    expect(count(1000)).toBeGreaterThan(55);
    win.dispatchEvent(new Event("blur")); const slow = count(1000); expect(slow).toBeGreaterThan(25); expect(slow).toBeLessThan(33);
    vi.advanceTimersByTime(BLUR_REST_MS); expect(count(1000)).toBe(0); expect(frames.size).toBe(0);
    win.dispatchEvent(new Event("pointermove")); expect(count(1000)).toBeGreaterThan(25);
    vi.advanceTimersByTime(BLUR_REST_MS); expect(count(1000)).toBe(0); // the pointer only bought another minute
    win.dispatchEvent(new Event("focus")); expect(count(1000)).toBeGreaterThan(55);
    e.dispose();
  });

  it("a theme change or a resize while at rest is drawn straight away", async () => {
    const e = (await begin())!; win.dispatchEvent(new Event("blur")); vi.advanceTimersByTime(BLUR_REST_MS); run(100);
    let n = gl.renders; e.setPalette(LIGHT); expect(gl.clear).toBe("#f0f0f0"); expect(gl.renders).toBe(n + 1);
    n = gl.renders; onResize(); expect(gl.renders).toBe(n + 1);
    e.dispose();
  });

  it("draws nothing in a hidden tab", async () => {
    const e = (await begin())!; doc.hidden = true; doc.dispatchEvent(new Event("visibilitychange")); const n = gl.renders; run(1000); expect(gl.renders).toBe(n);
    doc.hidden = false; doc.dispatchEvent(new Event("visibilitychange")); run(1000); expect(gl.renders).toBeGreaterThan(n + 55);
    e.dispose();
  });

  it("reports a lost context once and not after dispose, and repaints a still frame in the theme's colours when it comes back", async () => {
    const onLost = vi.fn(); const e = (await begin({ animate: false, onLost }))!; const canvas = [...canvases][0]!;
    canvas.dispatchEvent(new Event("webglcontextlost")); expect(onLost).toHaveBeenCalledTimes(1);
    gl.clear = "#000000"; const n = gl.renders; canvas.dispatchEvent(new Event("webglcontextrestored")); expect(gl.clear).toBe("#101010"); expect(gl.renders).toBe(n + 1);
    e.dispose(); canvas.dispatchEvent(new Event("webglcontextlost")); canvas.dispatchEvent(new Event("webglcontextrestored")); expect(onLost).toHaveBeenCalledTimes(1); expect(gl.renders).toBe(n + 1);
  });

  it("lets go of the canvas, the renderer and the loop on dispose, and also when a scene cannot be built", async () => {
    const e = (await begin())!; run(100); e.dispose(); expect(canvases.size).toBe(0); expect(gl.disposed).toBe(1); expect(frames.size).toBe(0);
    const n = gl.renders; win.dispatchEvent(new Event("blur")); win.dispatchEvent(new Event("focus")); run(500); expect(gl.renders).toBe(n);
    const broken = vi.spyOn(SCENES, "particles").mockImplementation(() => { throw new Error("no shader"); });
    await expect(begin()).rejects.toThrow("no shader"); expect(canvases.size).toBe(0); expect(gl.disposed).toBe(2);
    broken.mockRestore();
  });
});
