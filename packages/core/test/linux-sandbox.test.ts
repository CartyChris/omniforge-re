import { describe, expect, it } from "vitest";
import { markedCommand, pickEntry, readMarked, runCommandFor, shQuote, uploadScript, vmPath, MAX_UPLOAD_BYTES } from "../src/linux/sandbox";

describe("linux sandbox helpers", () => {
  it("quotes for sh, including single quotes", () => {
    expect(shQuote("a b")).toBe("'a b'");
    expect(shQuote("it's")).toBe(`'it'\\''s'`);
  });
  it("keeps VM paths inside the work dir", () => {
    expect(vmPath("src/main.lua")).toBe("/root/work/src/main.lua");
    expect(vmPath("../../etc/passwd")).toBe("/root/work/etc/passwd");
    expect(vmPath("/abs/x y$.sh")).toBe("/root/work/abs/x_y_.sh");
    expect(() => vmPath("../..")).toThrow();
  });
  it("uploads any bytes through a quoted base64 heredoc", () => {
    const s = uploadScript("/root/work/a.bin", new Uint8Array([0, 255, 36, 96, 10]));
    expect(s).toContain("uudecode -o '/root/work/a.bin' <<'__OMNIFORGE_EOF__'");
    expect(s).toContain("begin-base64 644 x\nAP8kYAo=\n====\n__OMNIFORGE_EOF__\n");
    expect(uploadScript("/root/work/e", new Uint8Array())).toContain("begin-base64 644 x\n====\n");
    expect(() => uploadScript("/x", new Uint8Array(MAX_UPLOAD_BYTES + 1))).toThrow(/limit/);
    expect(() => uploadScript("/x", new Uint8Array(1), "9999")).toThrow(/mode/);
  });
  it("chooses an interpreter the image has, and an entry file", () => {
    expect(runCommandFor("/root/work/main.lua")).toBe("lua '/root/work/main.lua'");
    expect(runCommandFor("x.sh")).toBe("sh 'x.sh'");
    expect(runCommandFor("x.py")).toBeNull(); // no Python in the image: say so rather than pretend
    expect(pickEntry(["README.md", "lib.lua", "main.lua"])).toBe("main.lua");
    expect(pickEntry(["a.py"])).toBeUndefined();
  });
  it("cuts a marked command's output and exit code out of the serial transcript, ignoring the echoed command line", () => {
    const cmd = markedCommand("ls", "k1");
    const echoed = cmd.replace(/\n$/, "\r\n");
    expect(readMarked(echoed, "k1")).toBeUndefined();
    const transcript = `${echoed}\r\n__OF_BEGIN_k1\r\nfile\x1b[0m\r\n\r\n__OF_END_k1:2\r\n/root% `;
    expect(readMarked(transcript, "k1")).toEqual({ output: "file\n", code: 2 });
    expect(() => markedCommand("x", "bad id")).toThrow();
  });
});
