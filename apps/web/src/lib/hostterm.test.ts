import { describe, expect, it } from "vitest";
import { bufferText, leavesTerminal } from "./hostterm";

const row = (text: string, isWrapped = false) => ({ isWrapped, translateToString: (trim?: boolean) => (trim ? text.trimEnd() : text) });
const buffer = (rows: ReturnType<typeof row>[]) => ({ length: rows.length, getLine: (i: number) => rows[i] });

describe("host terminal", () => {
  it("saves wrapped rows as one line and drops the empty rows below the output", () => {
    expect(bufferText(buffer([row("$ echo hi there "), row("you     ", true), row("hi   "), row("     "), row("     ")]))).toBe("$ echo hi there you\nhi\n");
    expect(bufferText(buffer([]))).toBe("\n");
  });
  it("leaves the terminal only on Ctrl+Shift+L", () => {
    const k = { type: "keydown", ctrlKey: true, shiftKey: true, altKey: false, metaKey: false, key: "L" };
    expect(leavesTerminal(k)).toBe(true);
    expect(leavesTerminal({ ...k, shiftKey: false, key: "l" })).toBe(false); // plain Ctrl+L clears the screen in a shell
    expect(leavesTerminal({ ...k, type: "keyup" })).toBe(false);
  });
});
