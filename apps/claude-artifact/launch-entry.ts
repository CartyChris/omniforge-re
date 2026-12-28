/** The Launch tab of the single-file versions: the web app's own detection, engines, library and session, with a small page around them. */
import { allWays, BOXEDWINE, browserEngineCache, downloadSize, engineFilesFor, inspectFile, inspectInZip, LAUNCH_SANDBOX, LaunchSession, loadEngineFiles, prepareLaunch, RETRO_SYSTEMS, systemById, type Inspected, type LaunchSettings, type LaunchWay } from "../../packages/core/src/launch/index";
import { library, programId, type Hand, type LaunchItem } from "../web/src/lib/launch/library";
import { exitFull, fullElement, requestFull } from "../web/src/lib/launch/fullscreen";
import { PRESETS } from "../web/src/lib/launch/presets";
import { hold, openTab, tabLabel, takeHand } from "../web/src/lib/launch/tab";

declare const OF_LAUNCH_FRAME: string; // launch-frame.html with its policy, put in by scripts/build-artifact.mjs
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const h = (tag: string, p: Record<string, unknown> = {}, ...kids: (Node | string)[]) => { const e = Object.assign(document.createElement(tag), p); e.append(...kids); return e; };
const btn = (label: string, onclick: () => void, cls = "btn ghost") => h("button", { className: cls, type: "button", textContent: label, onclick }) as HTMLButtonElement;
const mb = (n: number) => `${Math.max(1, Math.round(n / 1e6))} MB`; const keyOf = (w: LaunchWay) => [w.engine, w.system, w.media].join(":");
const save = (b: Blob, name: string) => { const a = document.createElement("a"); a.href = URL.createObjectURL(b); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60_000); };
const say = (t: string, bad = false) => { const e = $("laNote"); e.textContent = t; e.style.color = bad ? "var(--bad)" : ""; };
const err = (e: unknown) => say((e as Error).message, true);

let picked: { file: File; look: Inspected } | null = null; let way: LaunchWay | null = null; let wineZip: File | null = null; let live: { item: LaunchItem; s: LaunchSession | null; stop: AbortController; free?: () => void; timer?: ReturnType<typeof setTimeout>; web?: Record<string, string> } | null = null;
/** Inside claude.ai the page is a frame without an address of its own, so a tab cannot be opened on it. */
const tabs = () => window.top === window; const solo = () => $("laPlayer").classList.contains("solo");
/** Moves a program to a tab of its own: this same file, opened to show nothing but the player. */
const toTab = (item: LaunchItem, pack: () => Promise<Hand>, left?: () => void) => void openTab(item.title, (t) => `#play=${t}`, async () => ({ ...(await pack()), wineZip: item.way.engine === "wine" ? wineZip ?? undefined : undefined }), left).then(() => say(""), err);
/** Full screen where the browser has it, otherwise the player fills the window. */
async function full() { const p = $("laPlayer"); if (fullElement()) return exitFull(); if (p.classList.contains("fill")) p.classList.remove("fill"); else if (!(await requestFull(p)) && !solo()) p.classList.add("fill"); isFull(); }
const isFull = () => { const b = document.getElementById("laFull"); if (b) b.textContent = fullElement() === $("laPlayer") || $("laPlayer").classList.contains("fill") ? "Leave full screen" : "Full screen"; };
/** claude.ai pages may not read files from other hosts; a downloaded copy of this page may. Asked once, by reading the smallest engine file. */
let canFetch: Promise<boolean> | null = null; const reach = () => (canFetch ??= fetch("https://cdn.jsdelivr.net/npm/v86@0.5.530/package.json", { method: "HEAD", credentials: "omit" }).then(() => true, () => false));
const BLOCKED = "This page may not download engines (claude.ai allows no other hosts). HTML5 games and web apps run here. For everything else, open the portable file or the web app: the same tab works there.";

const persist = async (all: boolean) => { const l = live; if (!l?.s) return; const only = (all ? ["state", "sram", "files"] : ["sram", "files"]).filter((k) => l.s!.can.includes(k)) as ("state" | "sram" | "files")[]; if (l.web) { await library.save(l.item.id, { webStore: l.web }); l.web = undefined; } if (only.length) await library.save(l.item.id, await l.s.save(only)); };
async function close() { const l = live; if (!l) return; if (l.s?.can.length) { say("Saving"); try { await persist(true); say(""); } catch (e) { if (!confirm(`${(e as Error).message}. Close without saving where you are?`)) return; } } shut(l); if (solo()) { window.close(); setTimeout(() => { history.replaceState(null, "", location.pathname + location.search); $("laPlayer").classList.remove("solo"); }, 250); } }
function shut(l: NonNullable<typeof live>) { clearTimeout(l.timer); l.stop.abort(); l.s?.dispose(); l.free?.(); live = null; if (fullElement()) exitFull(); $("laPlayer").classList.remove("fill"); $("laPlayer").hidden = true; $("laStage").textContent = ""; void list(); }

async function run(item: LaunchItem, file?: Blob, fresh = false) {
  if (live) { await close(); if (live) return; }
  const stop = new AbortController(); const me: NonNullable<typeof live> = { item, s: null, stop }; live = me; const bar = $("laBar"), stage = $("laStage"); $("laPlayer").hidden = false; bar.textContent = ""; stage.textContent = ""; const state = h("p", { className: "note", role: "status", id: "laState", textContent: "Getting ready" }); stage.append(state); bar.append(h("b", { textContent: item.title, style: "margin-right:auto" }), btn("Close", () => void close())); $("laKeys").hidden = true; $("laPlayer").scrollIntoView({ block: "nearest" });
  const add = (l: string, job: () => Promise<unknown>, ok = "") => { const b = btn(l, () => void job().then(() => say(ok), err).then(() => me.s?.focus())); bar.insertBefore(b, bar.lastChild); return b; };
  if (tabs() && !solo()) add(tabLabel(), async () => toTab(item, async () => { await persist(true); return { item, file, fresh: me.s?.can.length ? false : fresh }; }, () => shut(me))); add("Full screen", full).id = "laFull"; isFull();
  try {
    me.free = await hold(item.id, stop.signal, () => { state.textContent = "This program is open in another tab. Close it there, and it continues here."; });
    if (item.way.engine !== "web" && !(await reach())) throw new Error(BLOCKED);
    if (item.way.engine === "wine" && !wineZip) throw new Error("Windows programs need the Wine engine added once: use Add Wine below, then start this again.");
    const load = (names: string[]) => loadEngineFiles(names, { cache: browserEngineCache(), wineZip: wineZip ?? undefined, signal: stop.signal, onProgress: (p) => { state.textContent = p.done < p.total ? `Downloading the engine: ${mb(p.done)} of ${mb(p.total)}` : "Checking the engine"; } });
    if (item.preset === "mikeos") file = new Blob([(await load(["media/mikeos.flp"]))[0]!.bytes as Uint8Array<ArrayBuffer>]);
    const engine = await load(engineFilesFor(item.way, item.settings)); const saves = await library.saves(item.id).catch(() => ({})) as Awaited<ReturnType<typeof library.saves>>; if (fresh) delete saves.state;
    const payload = await prepareLaunch({ way: item.way, name: item.name, file, settings: item.settings, saves, bios: await library.firmware().catch(() => ({})) }, engine); stop.signal.throwIfAborted();
    const f = h("iframe", { title: `${item.title} screen`, id: "laFrame", allow: "fullscreen; autoplay; gamepad", style: "width:100%;height:100%;border:0;position:absolute;inset:0" }) as HTMLIFrameElement; f.setAttribute("sandbox", LAUNCH_SANDBOX); f.srcdoc = OF_LAUNCH_FRAME; state.style.cssText = "position:absolute;inset:0;display:grid;place-items:center;z-index:1;pointer-events:none;color:#fff";
    const s = new LaunchSession(f, payload, {
      onStatus: (t) => { state.textContent = t; }, onError: (t) => { state.hidden = false; state.textContent = `It did not start: ${t}`; }, onExit: () => { state.hidden = false; state.textContent = "The program ended."; }, onWebStore: (d) => { me.web = d; clearTimeout(me.timer); me.timer = setTimeout(() => void persist(false).catch(err), 800); },
      onStarted: (can) => {
        state.hidden = true; s.focus();
        if (["state", "sram", "files"].some((k) => can.includes(k))) add("Save", () => persist(true), "Saved"); let paused = false; if (can.includes("pause")) add("Pause", async () => { await s.run(paused ? "resume" : "pause"); paused = !paused; }); if (can.includes("reset")) add("Restart", () => s.run("reset"));
        if (item.way.engine === "pc") add("Ctrl+Alt+Del", async () => s.tap("ControlLeft", "AltLeft", "Delete")); if (can.includes("key")) keys(s, item.way.engine === "retro");
        const again = (wait: number) => { me.timer = setTimeout(async () => { const t0 = performance.now(); await persist(false).catch(() => {}); if (live === me) again(Math.max(60_000, (performance.now() - t0) * 20)); }, wait); }; if (item.way.engine !== "web") again(60_000);
      },
    });
    me.s = s; stage.append(f);
  } catch (e) { if (!stop.signal.aborted) { state.textContent = (e as Error).message; } }
}
/** Keys for a phone: held for as long as they are touched. */
function keys(s: LaunchSession, pad: boolean) {
  const row = $("laKeys"); row.textContent = ""; row.hidden = !matchMedia("(pointer: coarse)").matches; const L: [string, string][] = pad ? [["←", "ArrowLeft"], ["↑", "ArrowUp"], ["↓", "ArrowDown"], ["→", "ArrowRight"], ["A", "KeyX"], ["B", "KeyZ"], ["X", "KeyS"], ["Y", "KeyA"], ["Start", "Enter"], ["Select", "ShiftRight"]] : [["Esc", "Escape"], ["Enter", "Enter"], ["Space", "Space"], ["Ctrl", "ControlLeft"], ["Alt", "AltLeft"], ["Y", "KeyY"], ["N", "KeyN"], ["←", "ArrowLeft"], ["↑", "ArrowUp"], ["↓", "ArrowDown"], ["→", "ArrowRight"]];
  if (!pad) { // a field that brings up the phone's own keyboard; it always holds one space, so Backspace is noticed
    const t = h("input", { ariaLabel: "Type into the program", placeholder: "Type here", autocapitalize: "off", autocomplete: "off", spellcheck: false, className: "latype" }) as HTMLInputElement; t.setAttribute("autocorrect", "off");
    t.onfocus = () => { t.value = " "; }; t.onblur = () => { t.value = ""; }; t.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); void s.type("\n"); } }; t.oninput = (e) => { if ((e as InputEvent).isComposing) return; const v = t.value; t.value = " "; void s.type(!v ? "\b" : v.startsWith(" ") ? v.slice(1) : v); }; row.append(t);
  }
  for (const [label, code] of L) { const b = btn(label, () => {}); b.style.cssText = "min-width:44px;min-height:44px;touch-action:none;user-select:none"; b.onpointerdown = (e) => { e.preventDefault(); b.setPointerCapture(e.pointerId); s.key(code, true); }; b.onpointerup = b.onpointercancel = () => s.key(code, false); row.append(b); }
}

async function show(file: File) { say("Looking at the file"); try { picked = { file, look: await inspectFile(file, file.name) }; way = picked.look.info.ways.find((w) => w.where === "browser") ?? null; say(""); draw(picked.look.programs[0]); } catch (e) { err(e); } }
function draw(program?: string) {
  const box = $("laPicked"); box.textContent = ""; box.hidden = !picked; if (!picked) return; const { look, file } = picked; const i = look.info; const settings: LaunchSettings = program ? { program } : {};
  box.append(h("h3", { textContent: i.title }), h("p", { className: "note", textContent: [i.detail, file.name].filter(Boolean).join(" · ") })); if (i.note) box.append(h("p", { textContent: i.note }));
  if (look.programs.length > 1) { const s = h("select", { ariaLabel: "Program to start" }, ...look.programs.slice(0, 200).map((p) => h("option", { value: p, textContent: p, selected: p === program }))) as HTMLSelectElement; s.onchange = () => void inspectInZip(file, file.name, s.value).then((info) => { picked = { file, look: { ...look, info } }; way = info.ways.find((w) => w.where === "browser") ?? way; draw(s.value); }, err); box.append(s); }
  const own = i.ways.filter((w) => w.where === "browser"); const all = [...own, ...allWays().filter((w) => w.where === "browser" && !own.some((x) => keyOf(x) === keyOf(w)))]; const macOnly = i.ways.length > 0 && !own.length; if (macOnly) box.append(h("p", { textContent: `This runs with the Mac app: ${i.ways.map((w) => w.label).join(", ")}.` }));
  const sel = h("select", { id: "laWay", ariaLabel: "Run it with" }, ...(own.length ? [] : [h("option", { value: "", textContent: "Choose an engine" })]), ...all.map((w) => h("option", { value: keyOf(w), textContent: w.label + (w.media ? ` (${w.media})` : ""), selected: way && keyOf(w) === keyOf(way) }))) as HTMLSelectElement; sel.onchange = () => { way = all.find((w) => keyOf(w) === sel.value) ?? null; draw(program); };
  const args = h("input", { ariaLabel: "Start-up options", placeholder: "Start-up options" }) as HTMLInputElement; const down = way ? downloadSize(engineFilesFor(way, settings)) : 0; const go = btn("Launch", () => void start({ ...settings, ...(args.value ? { args: args.value } : {}) }), "btn"); go.disabled = !way;
  box.append(h("div", { className: "toolrow" }, sel, ...(way?.engine === "dos" || way?.engine === "wine" ? [args] : []), go, btn("Cancel", () => { picked = null; draw(); }))); if (down) box.append(h("p", { className: "note", textContent: `The engine is a ${mb(down)} download the first time.` }));
  const bios = way?.system ? systemById(way.system)?.bios : undefined; if (bios) box.append(h("p", { className: "note", textContent: `${bios.required ? "Needs" : "Works better with"} your own firmware file: ${bios.files.join(" or ")}. Add it below.` }));
}
async function start(settings: LaunchSettings) { if (!picked || !way) return; const { file } = picked; const now = Date.now(); const item: LaunchItem = { id: await programId(file, file.name), name: file.name, size: file.size, title: file.name.replace(/\.[^.]+$/, ""), way, settings, addedAt: now, playedAt: now }; await library.put(item, file).catch(() => say("There is no room to keep this file, so it runs from here only.")); picked = null; draw(); await run(item, file); }

async function list() {
  const ul = $("laList"); const items = await library.list().catch(() => []); ul.textContent = ""; $("laLibrary").hidden = !items.length;
  for (const i of items) { const open = async (fresh: boolean) => { const f = i.preset ? undefined : await library.file(i.id); if (!i.preset && !f) return say(`The file for ${i.title} is gone. Add it again: its saves are still here.`, true); await library.patch(i.id, { playedAt: Date.now() }); await run(i, f, fresh); };
    ul.append(h("li", { className: "toolrow", style: "margin:6px 0" }, h("span", { textContent: `${i.title} · ${i.way.label}${i.saved ? " · saved" : ""}`, style: "flex:1 1 12rem;min-width:0;overflow-wrap:anywhere" }), btn(i.saved?.state ? "Continue" : "Play", () => void open(false).catch(err), "btn"), ...(tabs() ? [btn(tabLabel(), () => toTab(i, async () => { const f = i.preset ? undefined : await library.file(i.id); if (!i.preset && !f) throw new Error(`The file for ${i.title} is gone. Add it again: its saves are still here.`); await library.patch(i.id, { playedAt: Date.now() }); return { item: i, file: f }; }))] : []), ...(i.saved?.state ? [btn("Start over", () => void open(true).catch(err))] : []), ...(i.saved ? [btn("Download save", () => void library.saves(i.id).then((s) => { for (const [k, v] of Object.entries(s)) save(new Blob([v instanceof Uint8Array ? (v as Uint8Array<ArrayBuffer>) : JSON.stringify(v)]), `${i.title}.${{ state: "state", sram: "srm", files: "zip", webStore: "json" }[k] ?? k}`); }, err))] : []), btn("Remove", () => { if (live?.item.id !== i.id && confirm(`Remove ${i.title}${i.saved ? " and its saved game" : ""}?`)) void library.remove(i.id).then(list, err); }))); }
}
let ready = false;
export function init() {
  if (ready) return; ready = true;
  const file = $<HTMLInputElement>("laFile"); file.onchange = () => { const f = file.files?.[0]; file.value = ""; if (f) void show(f); };
  const drop = $("laDrop"); drop.ondragover = (e) => e.preventDefault(); drop.ondrop = (e) => { e.preventDefault(); const f = e.dataTransfer?.files[0]; if (f) void show(f); };
  for (const p of PRESETS) $("laPresets").append(Object.assign(btn(p.item.title, () => { const now = Date.now(); const item = { ...p.item, addedAt: now, playedAt: now } as LaunchItem; void library.put(item).catch(() => {}).then(() => run(item)); }), { title: p.about }));
  const wine = $<HTMLInputElement>("laWine"); $<HTMLAnchorElement>("laWineGet").href = BOXEDWINE.url; wine.onchange = () => { const f = wine.files?.[0]; if (!f) return; if (f.size !== BOXEDWINE.size) { wine.value = ""; return say(`That is not Boxedwine-26R2-Web.zip (${mb(BOXEDWINE.size)}).`, true); } wineZip = f; say("Wine added. Its files are checked when a Windows program starts."); };
  const names = [...new Set(RETRO_SYSTEMS.flatMap((s) => s.bios?.files ?? []))]; const fw = $<HTMLInputElement>("laBios"); fw.onchange = async () => { const bad: string[] = []; for (const f of fw.files ?? []) { const n = names.find((x) => x.toLowerCase() === f.name.toLowerCase()); if (n) await library.addFirmware(n, f).catch(err); else bad.push(f.name); } fw.value = ""; say(bad.length ? `No system here uses a file named ${bad.join(", ")}.` : "Firmware added", bad.length > 0); };
  $("laSystems").textContent = RETRO_SYSTEMS.map((s) => s.label + (s.exts.length ? ` (${s.exts.map((e) => `.${e}`).join(" ")})` : "")).join(", ");
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") void persist(false).catch(() => {}); }); window.addEventListener("beforeunload", (e) => { if (live?.s) e.preventDefault(); });
  for (const n of ["fullscreenchange", "webkitfullscreenchange"]) document.addEventListener(n, isFull); document.addEventListener("keydown", (e) => { if (e.key === "Escape") { $("laPlayer").classList.remove("fill"); isFull(); } });
  const token = /^#play=([\w-]+)$/.exec(location.hash)?.[1]; if (token && tabs()) void playHere(token);
  void list(); void reach().then((ok) => { if (!ok) say(BLOCKED); });
}
/** This tab was opened for one program: it shows the player alone, and starts when the other tab has saved. */
async function playHere(token: string) {
  const p = $("laPlayer"); p.classList.add("solo"); p.hidden = false; $("laStage").replaceChildren(h("p", { className: "note", id: "laState", textContent: "Waiting for the other tab to save" }));
  const hand = await takeHand(token).catch(() => null); if (hand) { wineZip = hand.wineZip ?? wineZip; document.title = hand.item.title; await run(hand.item, hand.file, hand.fresh); return; }
  history.replaceState(null, "", location.pathname + location.search); p.classList.remove("solo"); p.hidden = true; say("That program was already opened. Start it from the list.");
}
addEventListener("load", () => { if (location.hash.startsWith("#play=")) $("t-launch").click(); });
