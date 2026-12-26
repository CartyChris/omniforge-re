import { describe, expect, it } from "vitest";
import { markedCommand, readMarked, SerialDecoder, SerialTranscript, toSerialBytes, vmPaths } from "../src/linux/sandbox";
import { parseContainerLimits } from "../src/machine/containers";

describe("serial terminal", () => {
  it("still finds a command's result after so much output that the transcript was trimmed", () => {
    const t = new SerialTranscript(1000); t.push("x".repeat(5000));
    const mark = t.mark();
    t.push(markedCommand("ls", "k1").replace(/\n$/, "\r\n")); t.push("\r\n__OF_BEGIN_k1\r\n"); t.push("file\r\n".repeat(20)); t.push("\r\n__OF_END_k1:0\r\n");
    expect(t.text.length).toBe(1000);
    expect(readMarked(t.since(mark), "k1")).toEqual({ output: "file\n".repeat(20), code: 0 });
  });
  it("carries non-ASCII text as UTF-8 bytes and decodes characters split across chunks", () => {
    expect(toSerialBytes("ls é")).toBe("ls \xc3\xa9");
    const d = new SerialDecoder();
    expect([..."a\xe4\xb8\xad\xf0\x9f\x98\x80"].map((b) => d.decode(b)).join("")).toBe("a中😀");
  });
  it("never lets two uploaded files land on the same path", () => {
    expect([...vmPaths(["é.txt", "è.txt", "_.txt", ".env"]).entries()]).toEqual([
      ["_.txt", "/root/work/_.txt"], [".env", "/root/work/.env"], ["é.txt", "/root/work/_-2.txt"], ["è.txt", "/root/work/_-3.txt"]]);
  });
});

describe("container limits", () => {
  it("accepts numbers in range and empty fields, and explains anything else", () => {
    expect(parseContainerLimits("2", "2048")).toEqual({ cpus: 2, memoryMb: 2048 });
    expect(parseContainerLimits("0,5", "")).toEqual({ cpus: 0.5 });
    expect(parseContainerLimits("", "")).toEqual({});
    for (const c of ["abc", "0", "-1", "1e3", "65"]) expect(parseContainerLimits(c, "2048").problem, c).toMatch(/CPUs/);
    for (const m of ["2 GB", "64", "1.5", "999999"]) expect(parseContainerLimits("2", m).problem, m).toMatch(/Memory/);
  });
});
