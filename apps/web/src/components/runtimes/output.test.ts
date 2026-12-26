import { describe, expect, it } from "vitest";
import { appendChunks, outputBuffer, type Chunk } from "./output";

const out = (text: string): Chunk => ({ stream: "stdout", text });

describe("runner output", () => {
  it("joins many small prints and keeps every character in order", () => {
    const shown = appendChunks([], Array.from({ length: 10_000 }, () => out("1\n")));
    expect(shown.length).toBe(3); // 20,000 characters in pieces of 8,000
    expect(shown.map((c) => c.text).join("")).toBe("1\n".repeat(10_000));
  });
  it("does not mix stdout with stderr", () => {
    expect(appendChunks([out("a")], [{ stream: "stderr", text: "b" }, out("c")]).map((c) => c.stream)).toEqual(["stdout", "stderr", "stdout"]);
  });
  it("stops at the limit, says so once, and hands each chunk over once", () => {
    const b = outputBuffer(5);
    b.push(out("abc")); expect(b.take()).toEqual([out("abc")]); expect(b.take()).toEqual([]);
    b.push(out("defg")); b.push(out("more"));
    const t = b.take(); expect(t[0]).toEqual(out("de")); expect(t).toHaveLength(2); expect(t[1]!.text).toContain("more than 5 characters");
    b.push(out("again")); expect(b.take()).toEqual([]);
  });
});
