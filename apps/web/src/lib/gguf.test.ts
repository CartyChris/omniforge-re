import { describe, expect, it } from "vitest";
import { guardStream } from "./gguf";

async function* gen(fail?: string) { yield "a"; yield "b"; if (fail) throw new Error(fail); }
const drain = async (it: AsyncIterable<string>) => { const got: string[] = []; try { for await (const x of it) got.push(x); return { got }; } catch (e) { return { got, err: (e as Error).message }; } };

describe("guardStream", () => {
  it("passes chunks through untouched", async () => expect(await drain(guardStream(gen()))).toEqual({ got: ["a", "b"] }));
  it("turns llama.cpp's invalid-UTF-8 JSON error into a readable one, after the text already streamed", async () => {
    const r = await drain(guardStream(gen("[json.exception.type_error.316] invalid UTF-8 byte at index 3: 0xF5")));
    expect(r.got).toEqual(["a", "b"]);
    expect(r.err).toMatch(/^The model produced a byte that isn't valid text/);
  });
  it("leaves other errors as they are", async () => expect((await drain(guardStream(gen("out of memory")))).err).toBe("out of memory"));
});
