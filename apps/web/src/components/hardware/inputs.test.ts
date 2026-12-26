import { describe, expect, it } from "vitest";
import { holdStream } from "./InputsPanel";

const track = () => Object.assign(new EventTarget(), { live: true, stop() { this.live = false; } });
const stream = (...tracks: ReturnType<typeof track>[]) => ({ getTracks: () => tracks }) as unknown as MediaStream;

describe("holdStream", () => {
  it("stops every track when the card lets go, and nothing before", () => {
    const a = track(), b = track(); let ended = 0;
    const release = holdStream(stream(a, b), () => { ended++; })!;
    expect([a.live, b.live]).toEqual([true, true]);
    release();
    expect([a.live, b.live]).toEqual([false, false]);
    a.dispatchEvent(new Event("ended"));
    expect(ended).toBe(0); // the user stopped it: not reported as unplugged
  });
  it("reports a track that ends on its own (camera unplugged, permission taken back)", () => {
    const cam = track(); let ended = 0;
    holdStream(stream(cam), () => { ended++; });
    cam.dispatchEvent(new Event("ended"));
    expect(ended).toBe(1);
  });
  it("has nothing to do without a stream", () => { expect(holdStream(null, () => {})).toBeUndefined(); });
});
