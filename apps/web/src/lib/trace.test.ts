import { describe, expect, it } from "vitest";
import { hashText, rewindPlan, textAt, type Project } from "@omniforge/core";
import { Journal, memoryKV, type KV } from "./trace";
import { INTERRUPTED_NOTE, addInterruptedAnswer, missingFinished, stepsFromEvents, type Interrupted } from "./recovery";
import { storageProblem } from "./storage";

const kvs = () => ({ runs: memoryKV(), events: memoryKV(), blobs: memoryKV() });
const clock = (t = 1_700_000_000_000) => { const c = { t, now: () => c.t }; return c; };

/** A store that refuses writes (as a full browser store does) until `ok` is set. */
function flaky(): KV & { ok: boolean; refused: number } {
  const inner = memoryKV();
  const k = { ...inner, ok: false, refused: 0, async set(key: string, v: unknown) { if (!k.ok) { k.refused++; throw Object.assign(new Error("The quota has been exceeded."), { name: "QuotaExceededError" }); } return inner.set(key, v); } };
  return k;
}

describe("run journal", () => {
  it("stores a run's text as differences and rebuilds it at any point", async () => {
    const c = clock(); const j = new Journal(kvs(), c.now);
    const id = j.start({ kind: "chat", title: "t", scope: "aichat:1", detail: "the question" });
    j.text(id, "Hello"); c.t += 10; j.text(id, "Hello, world"); c.t += 10; j.text(id, "Hello, world!");
    j.event(id, { type: "tool", id: "c1", name: "read_file", args: '{"path":"a.ts"}' });
    j.event(id, { type: "tool_result", id: "c1", name: "read_file", ok: true, output: "export const a = 1;" });
    j.end(id, "done");
    await j.flush();
    const evs = await j.events(id);
    expect(evs.map((e) => e.type)).toEqual(["start", "text", "tool", "tool_result", "end"]); // text deltas in one batch are merged
    expect(textAt(evs)).toBe("Hello, world!");
    expect(evs.every((e, i) => i === 0 || e.g > evs[i - 1]!.g)).toBe(true);
    const run = await j.run(id);
    expect(run).toMatchObject({ status: "done", tools: 1, events: 5 });
  });

  it("keeps earlier text points when the text is written in separate batches", async () => {
    const j = new Journal(kvs());
    const id = j.start({ kind: "chat", title: "t", scope: "s" });
    j.text(id, "one"); await j.flush();
    j.text(id, "one two"); await j.flush();
    j.text(id, "one three"); await j.flush(); // a rewrite, not an append
    const evs = await j.events(id);
    const at = evs.flatMap((e, i) => (e.type === "text" ? [i + 1] : [])); // "the text after event i"
    expect(at).toHaveLength(3);
    expect(textAt(evs, at[0])).toBe("one");
    expect(textAt(evs, at[1])).toBe("one two");
    expect(textAt(evs)).toBe("one three");
  });

  it("stores each file version once, by content hash, and can rewind", async () => {
    const k = kvs(); const j = new Journal(k);
    const id = j.start({ kind: "chat", title: "t", scope: "s" });
    j.files(id, [{ path: "a.ts", before: undefined, after: "v1" }]);
    const mid = j.nextG();
    j.files(id, [{ path: "a.ts", before: "v1", after: "v2" }, { path: "b.ts", before: undefined, after: "v1" }]);
    await j.flush();
    expect([...k.blobs.map.keys()].sort()).toEqual([hashText("v1"), hashText("v2")].sort());
    const refs = (await j.events(id)).filter((e) => e.type === "file").map((e) => ({ g: e.g, runId: id, path: e.path!, before: e.before ?? null, after: e.after ?? null }));
    expect(rewindPlan(refs, mid)).toEqual(new Map([["a.ts", hashText("v1")], ["b.ts", null]]));
    expect(await j.blob(hashText("v1"))).toBe("v1");
  });

  it("marks runs from a closed tab interrupted, with their text, but leaves another open tab's runs alone", async () => {
    const k = kvs(); const c = clock();
    const tabA = new Journal(k, c.now);
    const id = tabA.start({ kind: "chat", title: "Long answer", scope: "aichat:x", projectId: "p1", detail: "Write it all" });
    tabA.text(id, "Part one of the answer"); tabA.event(id, { type: "tool", id: "t1", name: "write_file", args: "{}" });
    await tabA.flush();
    const tabB = new Journal(k, c.now);
    c.t += 5_000; // tab A checked in 5 s ago: still open
    expect(await tabB.recover()).toEqual([]);
    c.t += 60_000; // tab A has gone quiet (closed, crashed or reloaded)
    const got = await tabB.recover();
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ id, status: "interrupted", text: "Part one of the answer", projectId: "p1" });
    expect((await tabB.run(id))?.status).toBe("interrupted");
    expect(await tabB.recover()).toEqual([]); // only once
  });

  it("recovers a reloaded page's runs at once (the page said goodbye), without waiting for it to go quiet", async () => {
    const k = kvs(); const c = clock();
    const before = new Journal(k, c.now);
    const id = before.start({ kind: "chat", title: "t", scope: "aichat:y" }); before.text(id, "so far"); await before.flush();
    const after = new Journal(k, c.now); c.t += 1_000;
    expect(await after.recover()).toEqual([]); // could be another open tab
    after.goneTabs.add(before.tab);
    expect((await after.recover()).map((r) => r.text)).toEqual(["so far"]);
  });

  it("does not mark its own live runs interrupted, and closes the user's edit runs as done", async () => {
    const k = kvs(); const c = clock(); const j = new Journal(k, c.now);
    j.start({ kind: "chat", title: "live", scope: "s" });
    await j.flush();
    c.t += 120_000;
    expect(await j.recover()).toEqual([]);
    const k2 = kvs(); const old = new Journal(k2, c.now);
    const e = old.start({ kind: "edit", title: "Your edits", scope: "edit" });
    await old.flush(); c.t += 120_000;
    expect(await new Journal(k2, c.now).recover()).toEqual([]);
    expect((await k2.runs.get<{ status: string }>(e))?.status).toBe("done");
  });

  it("keeps events the browser refused to store, warns, and writes them once there is room", async () => {
    const events = flaky();
    const j = new Journal({ runs: memoryKV(), events, blobs: memoryKV() });
    const id = j.start({ kind: "chat", title: "t", scope: "s" });
    j.text(id, "abc");
    await j.flush();
    expect(events.refused).toBeGreaterThan(0);
    expect(j.paused).toBe(true);
    expect(storageProblem()?.kind).toBe("full");
    expect(textAt(await j.events(id))).toBe("abc"); // still readable from memory
    events.ok = true;
    j.text(id, "abcdef");
    await j.flush();
    expect(j.paused).toBe(false);
    const stored = await j.events(id);
    expect(stored.map((e) => e.type)).toEqual(["start", "text"]); // the retried text and the new text went out as one merged event
    expect(textAt(stored)).toBe("abcdef");
  });

  it("exports a run with its file versions and imports it elsewhere", async () => {
    const a = new Journal(kvs());
    const id = a.start({ kind: "plan", title: "Build", scope: "plan:1" });
    a.text(id, "done"); a.files(id, [{ path: "index.html", before: undefined, after: "<h1>hi</h1>" }]); a.end(id, "done");
    await a.flush();
    const dump = await a.exportRun(id);
    expect(dump?.blobs[hashText("<h1>hi</h1>")]).toBe("<h1>hi</h1>");
    const b = new Journal(kvs());
    expect(await b.importRuns([dump!, { ...dump!, run: { ...dump!.run, id: "tampered" }, blobs: { [hashText("x")]: "not x" } }])).toBe(2);
    expect(textAt(await b.events(id))).toBe("done");
    expect(await b.blob(hashText("<h1>hi</h1>"))).toBe("<h1>hi</h1>");
    expect(await b.blob(hashText("x"))).toBeUndefined(); // a blob whose hash does not match is refused
    expect(await b.importRuns([dump!])).toBe(0); // already there
  });

  it("prunes old finished runs and the file versions only they used", async () => {
    const k = kvs(); const c = clock(); const j = new Journal(k, c.now);
    const old = j.start({ kind: "chat", title: "old", scope: "s" }); j.files(old, [{ path: "a", before: undefined, after: "only-old" }]); j.end(old, "done");
    const cut = j.start({ kind: "chat", title: "cut off", scope: "s2" }); j.end(cut, "interrupted");
    await j.flush();
    c.t += 40 * 86_400_000;
    const keep = j.start({ kind: "chat", title: "new", scope: "s3" }); j.files(keep, [{ path: "b", before: undefined, after: "kept" }]); j.end(keep, "done");
    await j.flush();
    expect(await j.prune({ olderThanDays: 30 })).toEqual({ runs: 1, blobs: 1 });
    expect((await j.list()).map((r) => r.title).sort()).toEqual(["cut off", "new"]);
    expect(await j.blob(hashText("kept"))).toBe("kept");
  });
});

describe("recovering interrupted chat answers", () => {
  const project = (convs: unknown[]): Project => ({ id: "p1", conversations: convs } as unknown as Project);
  const run = (o: Partial<Interrupted> = {}): Interrupted => ({ id: "run_1", kind: "chat", title: "Q", scope: "aichat:1", status: "interrupted", startedAt: 1000, endedAt: 2000, chunks: 1, events: 3, bytes: 10, files: 0, tools: 1, projectId: "p1", text: "Half an answer", lastEvents: [{ g: 1, t: 1000, type: "start", detail: "Build me a game" }, { g: 2, t: 1100, type: "tool", id: "c1", name: "write_file", args: "{}" }], ...o });

  it("adds the partial answer, its steps and the interrupted note to the chat, once", () => {
    const p = project([{ id: "aichat:1", title: "Q", messages: [{ id: "m1", role: "user", content: "Build me a game", at: "x" }] }]);
    const out = addInterruptedAnswer(p, run());
    const msgs = (out.conversations[0] as unknown as { messages: { role: string; content: string; runId?: string; interrupted?: boolean; trace?: { status: string }[] }[] }).messages;
    expect(msgs).toHaveLength(2);
    expect(msgs[1]).toMatchObject({ role: "assistant", runId: "run_1", interrupted: true });
    expect(msgs[1]!.content).toBe(`Half an answer\n\n${INTERRUPTED_NOTE}`);
    expect(msgs[1]!.trace?.[0]?.status).toBe("failed"); // the tool call never finished
    expect(addInterruptedAnswer(out, run())).toBe(out);
  });

  it("recreates a chat (with its question) that was never saved", () => {
    const out = addInterruptedAnswer(project([]), run());
    const conv = out.conversations[0] as unknown as { id: string; messages: { role: string; content: string }[] };
    expect(conv.id).toBe("aichat:1");
    expect(conv.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(conv.messages[0]!.content).toBe("Build me a game");
  });

  it("adds a cut-off continuation to the answer it was continuing", () => {
    const p = project([{ id: "aichat:1", title: "Q", messages: [{ id: "m1", role: "user", content: "Q", at: "x" }, { id: "m2", role: "assistant", content: `First half.\n\n${INTERRUPTED_NOTE}`, at: "y", runId: "run_0", interrupted: true }] }]);
    const out = addInterruptedAnswer(p, run({ id: "run_2", text: "Second half.", data: { continues: "m2" } }));
    const msgs = (out.conversations[0] as unknown as { messages: { content: string; contRuns?: string[] }[] }).messages;
    expect(msgs).toHaveLength(2);
    expect(msgs[1]!.content.startsWith("First half.")).toBe(true);
    expect(msgs[1]!.content).toContain("Second half.");
    expect(msgs[1]!.content.split(INTERRUPTED_NOTE)).toHaveLength(2); // one note, at the end
    expect(msgs[1]!.contRuns).toEqual(["run_2"]);
    expect(addInterruptedAnswer(out, run({ id: "run_2", text: "Second half.", data: { continues: "m2" } }))).toBe(out);
  });

  it("puts back a finished continuation whose save was lost, completing the answer (no interrupted note, no Continue)", () => {
    const p = { ...project([{ id: "aichat:1", title: "Q", messages: [{ id: "m1", role: "user", content: "Q", at: "x" }, { id: "m2", role: "assistant", content: `First half.\n\n${INTERRUPTED_NOTE}`, at: "y", runId: "run_0", interrupted: true }] }]), updatedAt: new Date(1500).toISOString() };
    const done = run({ id: "run_3", status: "done", text: " Second half.", data: { continues: "m2" }, endedAt: 3000 });
    const missing = missingFinished(p, [done]);
    expect(missing).toHaveLength(1);
    const out = missing.reduce(addInterruptedAnswer, p);
    const m = (out.conversations[0] as unknown as { messages: { content: string; interrupted?: boolean; contRuns?: string[] }[] }).messages[1]!;
    expect(m.content).toBe("First half. Second half.");
    expect(m.interrupted).toBe(false);
    expect(m.contRuns).toEqual(["run_3"]);
  });

  it("does not bring back a finished answer the project was saved after (the user may have deleted it)", () => {
    const p = { ...project([{ id: "aichat:1", title: "Q", messages: [] }]), updatedAt: new Date(5000).toISOString() };
    expect(missingFinished(p, [run({ status: "done", endedAt: 3000 })])).toEqual([]);
    expect(missingFinished(p, [run({ status: "done", endedAt: 6000, projectId: "other" })])).toEqual([]);
    const later = missingFinished(p, [run({ status: "error", error: "rate limited", endedAt: 6000 })]).reduce(addInterruptedAnswer, p);
    const m = (later.conversations[0] as unknown as { messages: { role: string; content: string; interrupted?: boolean }[] }).messages;
    expect(m.map((x) => x.role)).toEqual(["user", "assistant"]);
    expect(m[1]!.content).toBe("Half an answer\n\n_(error: rate limited)_");
    expect(m[1]!.interrupted).toBeUndefined();
  });

  it("rebuilds steps: finished ones keep their result, unfinished ones are marked interrupted", () => {
    const steps = stepsFromEvents([
      { g: 1, t: 0, type: "tool", id: "a", name: "read_file", args: "{}" },
      { g: 2, t: 0, type: "tool_result", id: "a", name: "read_file", ok: true, output: "\nline one" },
      { g: 3, t: 0, type: "agent", id: "w1", name: "worker", status: "running" },
    ]);
    expect(steps).toEqual([
      expect.objectContaining({ kind: "tool", id: "a", status: "ok", detail: "line one" }),
      expect.objectContaining({ kind: "subagent", id: "w1", status: "failed", detail: "interrupted" }),
    ]);
  });
});
