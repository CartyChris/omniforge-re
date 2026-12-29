import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fitToContainer } from "./editorLayout";

let resized: () => void; let watching: unknown; const frames = new Map<number, () => void>(); let id = 0;
beforeEach(() => {
  frames.clear(); watching = null;
  vi.stubGlobal("ResizeObserver", class { constructor(f: () => void) { resized = f; } observe(e: unknown) { watching = e; } disconnect() { watching = null; } });
  vi.stubGlobal("requestAnimationFrame", (f: () => void) => { frames.set(++id, f); return id; }); vi.stubGlobal("cancelAnimationFrame", (n: number) => { frames.delete(n); });
});
afterEach(() => { vi.unstubAllGlobals(); });
const nextFrame = () => { const due = [...frames.values()]; frames.clear(); due.forEach((f) => f()); };

describe("an editor as large as its container", () => {
  const open = () => { let dispose = () => {}; const box = {} as HTMLElement; const layout = vi.fn(); fitToContainer({ layout, getContainerDomNode: () => box, onDidDispose: (f) => { dispose = f; } }); return { layout, box, close: () => dispose() }; };
  it("is laid out at once, then in the frame after a resize: never while sizes are being reported, and once however many reports come", () => {
    const e = open(); expect(watching).toBe(e.box); expect(e.layout).toHaveBeenCalledTimes(1);
    resized(); resized(); expect(e.layout).toHaveBeenCalledTimes(1); nextFrame(); expect(e.layout).toHaveBeenCalledTimes(2); nextFrame(); expect(e.layout).toHaveBeenCalledTimes(2);
  });
  it("is left alone once it is closed, also when a resize was waiting", () => {
    const e = open(); resized(); e.close(); nextFrame(); expect(e.layout).toHaveBeenCalledTimes(1); expect(watching).toBeNull();
  });
});
