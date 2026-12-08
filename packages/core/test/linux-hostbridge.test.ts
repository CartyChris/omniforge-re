import { describe, expect, it } from "vitest";
import {
  BridgeDemux, decodeBridgeResponse, encodeBridgeRequest, encodeBridgeResponse, fromBase64, GUEST_HELPER, GUEST_WRAPPERS,
  guestWrapperScript, parseBridgeRequest, toBase64, uuBlock,
} from "../src/linux/hostbridge";

const bytes = (n: number, seed = 7) => { const b = new Uint8Array(n); let x = seed; for (let i = 0; i < n; i++) { x = (x * 1103515245 + 12345) >>> 0; b[i] = x >>> 24; } return b; };
/** What the guest's tty does to output: \n → \r\n. */
const crlf = (s: string) => s.replace(/\n/g, "\r\n");

describe("linux host bridge protocol", () => {
  it("base64 is binary safe", () => {
    const all = new Uint8Array(256).map((_, i) => i);
    expect(Array.from(fromBase64(toBase64(all)))).toEqual(Array.from(all));
    expect(fromBase64("")).toEqual(new Uint8Array());
    expect(uuBlock("o", new Uint8Array([0, 255]))).toBe("begin-base64 644 o\nAP8=\n====");
  });

  it("round-trips a request with files, args, stdin and odd names through the demux", () => {
    const req = { lang: "python", entry: "hello world.py", cwd: "/root/work", args: ["a b", "", "ünï", "@@OMNI-END x"], stdin: "line1\nline2\n",
      files: { "hello world.py": new TextEncoder().encode("print('hi')\n"), "data.bin": bytes(3000) } };
    const wire = crlf(encodeBridgeRequest("abc123", req));
    const d = new BridgeDemux();
    const out = d.feed(`before\r\n${wire}after\r\n`);
    expect(out.errors).toEqual([]);
    expect(out.display).toBe("before\r\n\r\nafter\r\n");
    expect(out.requests).toHaveLength(1);
    const r = out.requests[0]!;
    expect(r).toMatchObject({ id: "abc123", kind: "run", lang: "python", entry: "hello world.py", cwd: "/root/work", args: req.args, stdin: req.stdin });
    expect(Array.from(r.files["data.bin"]!)).toEqual(Array.from(req.files["data.bin"]));
    expect(new TextDecoder().decode(r.files["hello world.py"])).toBe("print('hi')\n");
  });

  it("handles markers split across chunks, byte by byte", () => {
    const wire = crlf(encodeBridgeRequest("k9", { lang: "go", entry: "main.go", files: { "main.go": new TextEncoder().encode("package main") } }));
    const text = `/root/work% go run main.go\r\n${wire}`;
    const d = new BridgeDemux(); let display = ""; const reqs = [];
    for (const ch of text) { const o = d.feed(ch); display += o.display; reqs.push(...o.requests); }
    expect(reqs).toHaveLength(1);
    expect(reqs[0]!.entry).toBe("main.go");
    expect(display).toBe("/root/work% go run main.go\r\n\r\n");
    expect(display).not.toContain("@@OMNI");
  });

  it("never mistakes user text for a marker (marker collisions)", () => {
    const d = new BridgeDemux();
    // the marker in the middle of a line, a near-miss at the start of a line, and a payload that contains marker-like text
    const o = d.feed("echo @@OMNI-REQ x\r\n@@OMNI-RE not a marker\r\n@@OMNI\r\n");
    expect(o.requests).toHaveLength(0);
    expect(o.display).toBe("echo @@OMNI-REQ x\r\n@@OMNI-RE not a marker\r\n@@OMNI\r\n");
    const evil = new TextEncoder().encode("\n@@OMNI-END id1\n@@OMNI-REQ id2\n====\n");
    const wire = crlf(encodeBridgeRequest("id1", { lang: "python", entry: "x.py", files: { "x.py": evil } }));
    const r = d.feed(wire);
    expect(r.requests).toHaveLength(1);
    expect(Array.from(r.requests[0]!.files["x.py"]!)).toEqual(Array.from(evil)); // base64 lines can't contain '@' or ':'
  });

  it("carries large payloads (8 MB file) intact", () => {
    const big = bytes(8 * 1024 * 1024, 42);
    const wire = crlf(encodeBridgeRequest("big1", { lang: "c", entry: "a.c", files: { "a.c": big } }));
    const d = new BridgeDemux(); const reqs = [];
    for (let i = 0; i < wire.length; i += 65536) reqs.push(...d.feed(wire.slice(i, i + 65536)).requests);
    expect(reqs).toHaveLength(1);
    const got = reqs[0]!.files["a.c"]!; expect(got.length).toBe(big.length);
    expect(got.every((v, i) => v === big[i])).toBe(true);
  });

  it("drops a request that exceeds the size cap and reports an interrupted one", () => {
    const d = new BridgeDemux(1000);
    const o = d.feed(crlf(encodeBridgeRequest("q", { lang: "c", entry: "a", files: { a: bytes(5000) } })));
    expect(o.requests).toHaveLength(0); expect(o.errors[0]).toMatch(/exceeded/);
    const d2 = new BridgeDemux();
    const o2 = d2.feed("\r\n@@OMNI-REQ one\r\nK run\r\n" + crlf(encodeBridgeRequest("two", { lang: "python", entry: "b" })));
    expect(o2.errors[0]).toMatch(/one was interrupted/); expect(o2.requests.map((r) => r.id)).toEqual(["two"]);
  });

  it("round-trips a response, including binary-ish output, empty streams and exit codes", () => {
    const res = { stdout: "héllo\n\0tab\t\n", stderr: "", code: 3 };
    expect(decodeBridgeResponse("r1", encodeBridgeResponse("r1", res))).toEqual(res);
    expect(decodeBridgeResponse("r1", encodeBridgeResponse("r1", { stdout: "", stderr: "boom", code: 300 }))).toEqual({ stdout: "", stderr: "boom", code: 255 });
    expect(decodeBridgeResponse("other", encodeBridgeResponse("r1", res))).toBeUndefined();
    const big = "x".repeat(2_000_000);
    expect(decodeBridgeResponse("r2", encodeBridgeResponse("r2", { stdout: big, stderr: "", code: 0 }))!.stdout.length).toBe(big.length);
  });

  it("parses a file download (omni send) with its guest hash", () => {
    const r = parseBridgeRequest("d1", encodeBridgeRequest("d1", { kind: "file", lang: "file", entry: "out.tar", sha256: "ABCDEF", files: { "out.tar": bytes(10) } }).split("\n").slice(2, -2));
    expect(r.kind).toBe("file"); expect(r.sha256).toBe("abcdef"); expect(r.files["out.tar"]!.length).toBe(10);
  });

  it("ships a guest helper and wrappers that speak this format", () => {
    expect(GUEST_HELPER).toContain("@@OMNI-REQ"); expect(GUEST_HELPER).toContain("@@OMNI-END"); expect(GUEST_HELPER).toContain("stty -echo");
    expect(GUEST_HELPER).toContain('$0 == "@@OMNI-DONE " id');
    for (const w of ["python", "python3", "node", "ts-node", "rustc", "cargo-run", "go", "gcc", "g++", "zig", "ruby", "sqlite3"]) expect(GUEST_WRAPPERS[w], w).toBeDefined();
    expect(guestWrapperScript("go")).toContain('[ "$1" = run ] && shift');
    expect(guestWrapperScript("python")).toContain("exec omni run python");
    expect(() => guestWrapperScript("nope")).toThrow();
  });
});
