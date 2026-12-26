import { afterEach, describe, expect, it, vi } from "vitest";
import { createRegexRunner, type RegexOutcome } from "./regex";

const req = { pattern: "(a+)+$", flags: "g", text: "aaaa!", replacement: "" };
const good: RegexOutcome = { matches: { ok: true, value: [] }, replaced: { ok: true, value: "aaaa!" } };
const fake = () => ({ postMessage: vi.fn(), terminate: vi.fn(), onmessage: null as Worker["onmessage"], onerror: null as Worker["onerror"] });
type Fake = ReturnType<typeof fake>;
const say = (w: Fake, data: unknown) => (w.onmessage as unknown as (e: { data: unknown }) => void)({ data });
const setup = () => { const made: Fake[] = []; return { made, run: createRegexRunner(() => { const w = fake(); made.push(w); return w; }, 2000) }; };

afterEach(() => vi.useRealTimers());

describe("regex runner", () => {
  it("stops a pattern that never finishes, and uses a fresh worker afterwards", () => {
    vi.useFakeTimers(); const { made, run } = setup(); const done = vi.fn();
    run(req, done); vi.advanceTimersByTime(60_000); expect(done).not.toHaveBeenCalled(); // still loading: the limit has not begun
    say(made[0]!, { started: true }); vi.advanceTimersByTime(1999); expect(done).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(done).toHaveBeenCalledTimes(1); expect(done.mock.calls[0]![0].matches.error).toMatch(/Stopped after 2 seconds/); expect(made[0]!.terminate).toHaveBeenCalled();
    run(req, done); expect(made).toHaveLength(2);
  });
  it("reuses a worker that answered", () => {
    vi.useFakeTimers(); const { made, run } = setup(); const done = vi.fn();
    run(req, done); say(made[0]!, { started: true }); say(made[0]!, good); vi.advanceTimersByTime(5000);
    expect(done).toHaveBeenCalledExactlyOnceWith(good); run(req, done); expect(made).toHaveLength(1);
  });
  it("cancelling ends the worker and never reports", () => {
    const { made, run } = setup(); const done = vi.fn(); run(req, done)(); expect(made[0]!.terminate).toHaveBeenCalled(); expect(done).not.toHaveBeenCalled();
  });
});
