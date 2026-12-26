import { describe, expect, it } from "vitest";
import { followAfterScroll } from "./followScroll";

const at = (top: number, height = 1000) => ({ top, height, client: 400 }); // the end is at top = 600

describe("followAfterScroll", () => {
  it("stops following after even a small scroll up, and stays stopped", () => {
    expect(followAfterScroll(true, 600, at(570))).toBe(false);
    expect(followAfterScroll(false, 570, at(570, 1200))).toBe(false);
  });
  it("keeps following when new text arrived but the reader did not move", () => {
    expect(followAfterScroll(true, 600, at(600, 1300))).toBe(true);
  });
  it("follows again when the reader scrolls back down near the end", () => {
    expect(followAfterScroll(false, 300, at(400))).toBe(false);
    expect(followAfterScroll(false, 400, at(530))).toBe(true);
  });
  it("treats a shrinking log (a finished answer folds its steps) as still at the end", () => {
    expect(followAfterScroll(true, 600, at(500, 900))).toBe(true);
  });
});
