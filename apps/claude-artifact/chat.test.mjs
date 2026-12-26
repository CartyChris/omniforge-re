// Runs the page's own chat code against a tiny stand-in for the DOM: node --test apps/claude-artifact/chat.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const html = fs.readFileSync(new URL("./index.html", import.meta.url), "utf8");
const cut = (a, b) => { const i = html.indexOf(a), j = html.indexOf(b, i); assert.ok(i > 0 && j > i, `missing ${a}`); return html.slice(i, j); };
const code = cut("/* ---- chat ---- */", "/** All files written so far") + "\nlet pendingSteer = null;\nconst setStatus = () => {};\n"
  + cut("let cleared = null", "/* ---- RE Lab");

function page(sample) {
  const els = {}, bubble = { innerHTML: "" };
  const el = () => ({ innerHTML: "", textContent: "", value: "", hidden: true, scrollTop: 0, scrollHeight: 0, clientHeight: 0, classList: { add() {}, remove() {} }, lastElementChild: { querySelector: () => bubble } });
  const $ = (s) => (els[s] ??= el());
  const api = new Function("$", "sample", `
    const esc = (s) => String(s ?? "").replace(/</g, "&lt;"), md = esc, errText = (e) => e.message, standing = () => "", inlineFiles = () => "", opts = (o) => o, imgs = () => undefined, tools = () => undefined;
    const showApplied = () => {}, drawChips = () => {}, saveTurns = () => {}, updatePreview = () => {}, previewSource = () => "", drawPreview = () => {}, missionAfter = () => {}, saveDraft = () => {};
    const pv = { order: [] }; let turns = [{ role: "user", content: "hi" }], files = [], busy = false, answerOk = false, ctl = null;
    ${code}
    return { ask, turns: () => turns, undo: () => cleared };`)($, sample);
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
