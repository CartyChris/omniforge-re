// Runs the page's own chat code against a tiny stand-in for the DOM: node --test apps/claude-artifact/chat.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const html = fs.readFileSync(new URL("./index.html", import.meta.url), "utf8");
const cut = (a, b) => { const i = html.indexOf(a), j = html.indexOf(b, i); assert.ok(i > 0 && j > i, `missing ${a}`); return html.slice(i, j); };
const code = cut("/* ---- chat ---- */", "/** All files written so far") + "\nlet pendingSteer = null;\nconst setStatus = () => {};\n"
  + cut('$("#q").onkeydown', "/* ---- RE Lab");

function page(sample) {
  const els = {}, bubble = { innerHTML: "" };
  const el = () => ({ innerHTML: "", textContent: "", value: "", hidden: true, scrollTop: 0, scrollHeight: 0, clientHeight: 0, classList: { add() {}, remove() {} }, lastElementChild: { querySelector: () => bubble } });
  const $ = (s) => (els[s] ??= el());
  const api = new Function("$", "sample", "setTimeout", `
    const esc = (s) => String(s ?? "").replace(/</g, "&lt;"), md = esc, errText = (e) => e.message, standing = () => "", inlineFiles = () => "", opts = (o) => o, imgs = () => undefined, tools = () => undefined;
    const showApplied = () => {}, drawChips = () => {}, saveTurns = () => {}, updatePreview = () => {}, previewSource = () => "", drawPreview = () => {}, missionAfter = () => {}, saveDraft = () => {};
    const pv = { order: [] }; let turns = [{ role: "user", content: "hi" }], files = [], busy = false, answerOk = false, ctl = null;
    ${code}
    return { ask, turns: () => turns, files: (f) => (f ? (files = f) : files), undo: () => cleared };`)($, sample, (f, ms) => setTimeout(f, ms).unref()); // the 30 s Undo timer must not keep the test process open
  return { ...api, els, bubble };
}

test("clearing the chat during an answer keeps the partial answer out of the new chat", async () => {
  let stop; const p = page(() => new Promise((_, no) => { stop = no; }));
  const done = p.ask(); p.els["#clear"].onclick(); stop(Object.assign(new Error("x"), { code: "cancelled", text: "half" })); await done;
  assert.deepEqual(p.turns(), []);
  assert.equal(p.undo().length, 2); // Undo still brings it back
});

test("a failed answer says why in the conversation, as text, and offers another try", async () => {
  let n = 0; const p = page(async () => { if (n++) return { text: "fine" }; throw new Error("<img src=x>"); });
  await p.ask();
  const log = p.els["#log"];
  assert.match(log.innerHTML, /data-retry/); assert.ok(!log.innerHTML.includes("<img")); assert.ok(log.innerHTML.includes("&lt;img src=x>"));
  await log.onclick({ target: { closest: () => null, dataset: { retry: "1" } } }); await new Promise((r) => setTimeout(r, 5));
  assert.equal(p.turns().at(-1).content, "fine"); assert.doesNotMatch(log.innerHTML, /data-retry/);
});

test("streaming redraws only the answer being written", async () => {
  let writes = 0, last = ""; let finish; const p = page((_, o) => { for (let i = 0; i < 50; i++) o.onText({ text: "t".repeat(i + 1) }); return new Promise((r) => { finish = r; }); });
  p.els["#log"] = { scrollTop: 0, scrollHeight: 0, clientHeight: 0, lastElementChild: { querySelector: () => p.bubble }, onclick: null, set innerHTML(v) { writes++; last = v; }, get innerHTML() { return last; } };
  const done = p.ask(); await new Promise((r) => setTimeout(r, 120));
  assert.equal(writes, 1); assert.equal(p.bubble.innerHTML, "t".repeat(50));
  finish({ text: "done" }); await done; assert.equal(writes, 2);
});

test("a file attached while an answer is being written is kept for the next message", async () => {
  let finish; const p = page(() => new Promise((r) => { finish = r; }));
  p.files([{ name: "sent.js" }]); const done = p.ask(); p.files().push({ name: "next.js" });
  finish({ text: "ok" }); await done;
  assert.deepEqual(p.files().map((f) => f.name), ["next.js"]);
});

test("Enter while an answer is being written does not stop it", async () => {
  let finish, submitted = 0; const p = page(() => new Promise((r) => { finish = r; })); const done = p.ask();
  p.els["#form"] = { requestSubmit: () => { submitted++; } };
  const enter = () => p.els["#q"].onkeydown({ key: "Enter", preventDefault() {} });
  enter(); assert.equal(submitted, 0); finish({ text: "ok" }); await done; enter(); assert.equal(submitted, 1);
});

test("a key typed where storage is blocked works until the page closes, and can be forgotten", () => {
  const src = cut("const unsaved = new Map()", "function saveWarn") + cut('const KEYS = "of.providers"', "function activeProvider");
  const blocked = () => { throw new Error("blocked"); };
  const k = new Function("localStorage", "saveWarn", `${src}; return keyStore;`)({ getItem: blocked, setItem: blocked, removeItem: blocked }, () => {});
  assert.equal(k.set({ active: "custom" }), false); assert.equal(k.get().active, "custom");
  k.forget(); assert.deepEqual(k.get(), {});
});

test("Stop ends the wait for a running tool, and no further tool starts", async () => {
  const src = cut("async function callTool", "const MAX_ROUNDS");
  const callTool = new Function("fail", `${src}; return callTool;`)((code) => Object.assign(new Error(code), { code }));
  let runs = 0; const tools = [{ name: "slow", execute: () => { runs++; return new Promise(() => {}); } }, { name: "ok", execute: () => ({ a: 1 }) }];
  const c = new AbortController(); const wait = callTool(tools, "slow", {}, c.signal); c.abort();
  await assert.rejects(wait, { code: "cancelled" }); await assert.rejects(callTool(tools, "slow", {}, c.signal), { code: "cancelled" }); assert.equal(runs, 1);
  assert.deepEqual(await callTool(tools, "ok", {}, new AbortController().signal), { error: false, out: '{"a":1}' });
});
