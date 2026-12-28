import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "./test";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { layoutProblems, SIZES } from "./layout";
import { CSP_ORIGIN, engines, nesRom, noErrors, prepare } from "./helpers";

/**
 * Launch: every browser engine runs a real program, under the production policies (:5174 sends them as headers). The runner
 * answers the CDN's addresses with the publisher's own files (npm registry, GitHub), once per machine, so the page's own SHA-256 checks still decide.
 */
async function open(page: Page) { const errors = await prepare(page); await page.goto(`${CSP_ORIGIN}/#/launch`); await expect(page.getByRole("heading", { name: "Launch", exact: true })).toBeVisible(); return errors; }
const pick = (page: Page, name: string, buffer: Buffer | Uint8Array) => page.getByLabel("Choose a file to launch").setInputFiles({ name, mimeType: "application/octet-stream", buffer: Buffer.from(buffer) });
const start = async (page: Page, ms = 60_000) => { await page.getByTestId("launch-picked").getByRole("button", { name: "Launch", exact: true }).click(); await running(page, ms); };
const running = async (page: Page, ms = 60_000) => { await expect(page.getByTestId("launch-frame")).toHaveCount(1, { timeout: ms }); await expect(page.getByTestId("launch-state")).toHaveCount(0, { timeout: ms }); };
const frame = (page: Page) => page.frameLocator("[data-testid=launch-frame]");
/** What the PC's text screen says. It is drawn, not written, so it is read from the machine. */
const pcText = async (page: Page) => { const f = page.frames().find((x) => x.url().includes("launch-frame")); return f ? f.evaluate(() => (window as any).vm?.screen_adapter?.get_text_screen?.().join("\n") ?? "").catch(() => "") : ""; };
const saysPc = (page: Page, t: string) => expect.poll(() => pcText(page), { timeout: 30_000 }).toContain(t);
/** Where the program's picture is, in window pixels, next to the black box it is shown in. */
async function placed(page: Page) { const box = (await page.getByTestId("launch-frame").boundingBox())!; const pic = (await frame(page).locator("canvas").first().boundingBox())!; return { box, pic, dx: pic.x + pic.width / 2 - (box.x + box.width / 2), dy: pic.y + pic.height / 2 - (box.y + box.height / 2) }; }
const fits = async (page: Page, where: string) => expect(async () => {
  const p = await placed(page); const say = `${where}: ${JSON.stringify(p)}`; expect(Math.abs(p.dx), say).toBeLessThan(2); expect(Math.abs(p.dy), say).toBeLessThan(2);
  expect(p.pic.width, say).toBeLessThanOrEqual(p.box.width + 1); expect(p.pic.height, say).toBeLessThanOrEqual(p.box.height + 1); expect(Math.min(p.box.width - p.pic.width, p.box.height - p.pic.height), say).toBeLessThan(3); // whole, and as large as it can be
}).toPass({ timeout: 8_000 });
/** Whatever the engine draws on is inside the black box and in the middle of it, on a phone upright and sideways. */
async function middle(page: Page) {
  const was = page.viewportSize()!;
  for (const n of ["phone", "phone sideways"] as const) { await page.setViewportSize(SIZES[n]); await expect(async () => {
    const c = await frame(page).locator("body").evaluate(() => { const st = document.getElementById("stage")!; const big = [...document.querySelectorAll("canvas,ruffle-player,ruffle-embed,iframe")].map((e) => e.getBoundingClientRect()).filter((r) => r.width > 20 && r.height > 20).sort((a, b) => b.width * b.height - a.width * a.height)[0]; return { W: st.clientWidth, H: st.clientHeight, x: big?.x, y: big?.y, w: big?.width ?? 0, h: big?.height ?? 0 }; });
    const say = `${n} ${JSON.stringify(c)}`; expect(c.w, say).toBeGreaterThan(100); expect(c.w, say).toBeLessThanOrEqual(c.W + 1); expect(c.h, say).toBeLessThanOrEqual(c.H + 1); expect(Math.abs(c.x! + c.w / 2 - c.W / 2), say).toBeLessThan(2); expect(Math.abs(c.y! + c.h / 2 - c.H / 2), say).toBeLessThan(2); expect(Math.min(c.W - c.w, c.H - c.h), say).toBeLessThan(4);
  }).toPass({ timeout: 8_000 }); } await page.setViewportSize(was);
}
/** The share of the program's screen that `is` accepts, from what is really on the page. */
async function share(page: Page, is: (r: number, g: number, b: number) => boolean) {
  const png = await page.getByTestId("launch-frame").screenshot(); const px = await page.evaluate(async (b64) => { const i = new Image(); i.src = `data:image/png;base64,${b64}`; await i.decode(); const c = document.createElement("canvas"); c.width = 200; c.height = 150; const g = c.getContext("2d")!; g.drawImage(i, 0, 0, 200, 150); return [...g.getImageData(0, 0, 200, 150).data]; }, png.toString("base64"));
  let n = 0; for (let i = 0; i < px.length; i += 4) if (is(px[i]!, px[i + 1]!, px[i + 2]!)) n++; return n / (px.length / 4);
}
const close = async (page: Page) => { await page.getByRole("button", { name: "Close", exact: true }).click(); await expect(page.getByTestId("launch-frame")).toHaveCount(0, { timeout: 30_000 }); };

/** Writes FILE.TXT with "OK" in it, then fills a 320×200 screen with light red and waits for a key. */
const dosProgram = () => { const code = "b43c31c9ba0000cd2189c3b440b90200ba0000cd21b43ecd21b81300cd10b800a08ec031ffb900fab00cf3aab400cd16b80300cd10b44ccd21"; const b = Buffer.from(code, "hex"); const at = 0x100 + b.length; b.writeUInt16LE(at, 5); b.writeUInt16LE(at + 9, 17); return Buffer.concat([b, Buffer.from("FILE.TXT\0OK", "latin1")]); };

test("Launch: an operating system boots from a floppy image, and its exact state survives closing and reloading", async ({ page }) => {
  await engines(page); const errors = await open(page);
  await page.getByRole("button", { name: /^MikeOS/ }).click(); await running(page);
  await saysPc(page, "Welcome to MikeOS");
  // Enter on the "OK" button opens the program menu: a state the start screen does not have
  await page.getByRole("button", { name: "Show keys" }).click(); await page.getByRole("group", { name: "Keys" }).getByRole("button", { name: "Enter", exact: true }).click();
  await saysPc(page, "KERNEL.BIN"); await close(page);
  await page.reload(); const item = page.getByTestId("launch-item").filter({ hasText: "MikeOS" }); await item.getByRole("button", { name: "Continue" }).click(); await running(page);
  await saysPc(page, "KERNEL.BIN"); await close(page);
  await item.getByRole("button", { name: "Start over" }).click(); await running(page); await saysPc(page, "Welcome to MikeOS");
  noErrors(errors.filter((e) => !/launch-frame|blob:/.test(e)));
});

test("Launch: a console cartridge is recognised by its bytes, runs, and its battery save is kept", async ({ page }) => {
  await engines(page); await open(page);
  await pick(page, "unnamed.dat", nesRom()); await expect(page.getByTestId("launch-picked")).toContainText("NES / Famicom game"); await start(page);
  await expect.poll(() => share(page, (r, g, b) => r > 120 && g < 80 && b < 80), { timeout: 20_000 }).toBeGreaterThan(0.5); await middle(page);
  await page.getByRole("button", { name: "Save", exact: true }).click(); await expect(page.getByTestId("launch-note")).toHaveText("Saved"); await close(page);
  const [sram] = await Promise.all([page.waitForEvent("download", (d) => d.suggestedFilename().endsWith(".srm")), page.getByTestId("launch-item").getByRole("button", { name: "Download save" }).click()]);
  const b = fs.readFileSync((await sram.path())!); expect(b.length).toBe(8192);
  await page.getByTestId("launch-item").getByRole("button", { name: "Continue" }).click(); await running(page); await expect.poll(() => share(page, (r, g) => r > 120 && g < 80), { timeout: 20_000 }).toBeGreaterThan(0.5);
});

test("Launch: a DOS program from a zip runs, reads the keyboard, and the file it wrote is kept", async ({ page }) => {
  await engines(page); await open(page);
  await pick(page, "red.zip", zipSync({ "README.TXT": strToU8("hi"), "RED.COM": dosProgram() })); await expect(page.getByTestId("launch-picked")).toContainText("DOS program");
  await page.getByRole("radio", { name: /^DOSBox/ }).check(); await start(page);
  const red = () => share(page, (r, g, b) => r > 200 && g > 50 && g < 120 && b < 120); await expect.poll(red, { timeout: 30_000 }).toBeGreaterThan(0.6); await middle(page);
  await frame(page).locator("canvas").click(); await page.keyboard.press("Space"); await expect.poll(red, { timeout: 15_000 }).toBeLessThan(0.05);
  await close(page); const [zip] = await Promise.all([page.waitForEvent("download"), page.getByTestId("launch-item").getByRole("button", { name: "Download save" }).click()]);
  const saved = unzipSync(fs.readFileSync((await zip.path())!)); const file = Object.keys(saved).find((n) => /file\.txt$/i.test(n)); expect(file, Object.keys(saved).join()).toBeTruthy(); expect(strFromU8(saved[file!]!)).toBe("OK");
});

test("Launch: a Windows program runs on Wine", async ({ page }) => {
  test.setTimeout(300_000); await engines(page); await open(page);
  await page.getByRole("button", { name: /^Minesweeper for Windows/ }).click(); await running(page, 240_000);
  // the green minefield on Wine's blue desktop
  await expect.poll(() => share(page, (r, g, b) => g > 90 && r < 60 && b < 60), { timeout: 60_000 }).toBeGreaterThan(0.01);
  await expect.poll(() => share(page, (r, g, b) => b > 130 && r < 90)).toBeGreaterThan(0.5); await middle(page);
  await close(page); await expect(page.getByTestId("launch-item").filter({ hasText: "Minesweeper" })).toContainText("Saved");
});

test("Launch: a Flash movie and a game that needs no file run", async ({ page }) => {
  await engines(page); await open(page);
  await pick(page, "movie.bin", fs.readFileSync(path.join(import.meta.dirname, "fixtures/green.swf"))); await expect(page.getByTestId("launch-picked")).toContainText("Flash movie"); await start(page);
  await expect.poll(() => share(page, (r, g, b) => g > 180 && r < 40 && b < 40), { timeout: 20_000 }).toBeGreaterThan(0.6); await middle(page); await close(page);
  await page.getByRole("button", { name: /^2048/ }).click(); await running(page);
  // the board, not RetroArch's black and green menu
  await expect.poll(() => share(page, (r, g, b) => r > 150 && g > 140 && b > 120), { timeout: 20_000 }).toBeGreaterThan(0.2); await middle(page);
});

test("Launch: the other ready-made programs start too", async ({ page }) => {
  await engines(page); await open(page);
  for (const [name, is, least] of [
    ["Anarch", (r, g, b) => Math.max(r, g, b) > 60 && !(g > r + 30 && g > b + 30), 0.08], // RetroArch's own menu (dark, green) has 0.057
    ["Gong", (r, g, b) => b > 30 && b < 80 && r < 20 && g < 20, 0.3], // its dark blue field
    ["DOS prompt", (r, g, b) => b > 120 && r < 110 && g < 110, 0.05], // DOSBox's blue welcome box
  ] as [string, (r: number, g: number, b: number) => boolean, number][]) {
    await page.getByRole("button", { name: new RegExp(`^${name}`) }).click(); await running(page);
    await expect.poll(() => share(page, is), { timeout: 20_000, message: name }).toBeGreaterThan(least); await page.getByTestId("launch-frame").screenshot({ path: path.join(test.info().outputDir, `${name}.png`) }); await close(page);
  }
});

test("Launch: the Windows desktop starts with its own programs and fills its screen", async ({ page }) => {
  test.setTimeout(150_000); await engines(page); await open(page);
  await page.getByRole("button", { name: /^Windows-style desktop/ }).click(); await running(page, 90_000);
  await expect.poll(() => share(page, (r, g, b) => r < 45 && g > 95 && g < 125 && b > 135 && b < 165), { timeout: 60_000 }).toBeGreaterThan(0.6); await middle(page); await page.waitForTimeout(3000); await page.getByTestId("launch-frame").screenshot({ path: path.join(test.info().outputDir, "desktop.png") });
});

test("Launch: a web game runs without the network or the app's data, and keeps its own settings", async ({ page }) => {
  const sent: string[] = []; page.on("request", (r) => { if (r.url().includes("tracker.example")) page.waitForTimeout(300).then(() => { if (!/csp/i.test(r.failure()?.errorText ?? "")) sent.push(`${r.url()} ${r.failure()?.errorText}`); }, () => {}); }); await open(page);
  const game = zipSync({ "game/index.html": strToU8(`<link rel=stylesheet href="css/a.css"><h1 id=t>loading</h1><img id=i src="img/x.svg"><script type=module src="js/main.js"></script>`), "game/css/a.css": strToU8("h1{color:rgb(1,2,3)}"), "game/img/x.svg": strToU8(`<svg xmlns="http://www.w3.org/2000/svg" width="7" height="7"/>`), "game/data/level.json": strToU8(`{"name":"Level 7"}`), "game/js/util.js": strToU8("export const twice=(n)=>n*2;"),
    "game/js/main.js": strToU8(`import {twice} from "./util.js"; const l=await (await fetch("data/level.json")).json(); localStorage.plays=Number(localStorage.plays||0)+1; let net="blocked"; try{ new Image().src="https://tracker.example/x.png"; const r=await fetch("https://tracker.example/"); net=r.status===404?"blocked":"open"; }catch{} let app="hidden"; try{ parent.document.title; app="visible"; }catch{} t.textContent=[l.name,twice(21),net,app,"plays "+localStorage.plays].join(" | ");`) });
  await pick(page, "game.zip", game); await expect(page.getByTestId("launch-picked")).toContainText("HTML5 game"); await start(page);
  await expect(frame(page).locator("#t")).toHaveText("Level 7 | 42 | blocked | hidden | plays 1"); await expect(frame(page).locator("#t")).toHaveCSS("color", "rgb(1, 2, 3)"); await expect.poll(() => frame(page).locator("#i").evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(7);
  await page.waitForTimeout(1000); await close(page); await page.getByTestId("launch-item").getByRole("button", { name: "Play" }).click(); await running(page); await expect(frame(page).locator("#t")).toContainText("plays 2");
  expect(sent, "nothing may leave the frame").toEqual([]);
});

test("Launch: an engine file with other contents is refused, and unknown files get an honest answer", async ({ page }) => {
  await engines(page, (url, body) => (url.endsWith("/libv86.js") ? Buffer.concat([body.subarray(0, -1), Buffer.from("!")]) : body)); await open(page);
  await page.getByRole("button", { name: /^MikeOS/ }).click(); await expect(page.getByTestId("launch-state")).toContainText("libv86.js", { timeout: 30_000 }); await expect(page.getByTestId("launch-state")).toContainText("not the expected ones"); await expect(page.getByTestId("launch-frame")).toHaveCount(0);
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await pick(page, "app.ipa", zipSync({ "Payload/A.app/A": strToU8("x") })); await expect(page.getByTestId("launch-picked")).toContainText("Nothing outside one can run them"); await expect(page.getByTestId("launch-picked").getByRole("radio")).toHaveCount(0);
});

test("Launch: with the Mac app's engine, a virtual machine starts after approval and its screen is live", async ({ page, request }) => {
  const TOKEN = "ui-token-for-e2e-0123456789abcdef", BRIDGE = "http://127.0.0.1:4466";
  const info = await (await request.get(`${BRIDGE}/bridge/launch/host`, { headers: { authorization: `Bearer ${TOKEN}` } })).json(); test.skip(!info.qemu.installed.some((q: { arch: string }) => q.arch === "x86_64"), "QEMU is not installed on this computer");
  await page.addInitScript((c) => { try { localStorage.setItem("omniforge.bridge", JSON.stringify(c)); } catch { /* sandboxed */ } }, { url: BRIDGE, token: TOKEN, kind: "ui" }); await open(page);
  // a boot sector that sets a 320×200 mode and paints it light green
  const boot = Buffer.alloc(1474560); Buffer.from("b81300cd10b800a08ec031ffb900fab00af3aaf4ebfd", "hex").copy(boot); boot.writeUInt16LE(0xaa55, 510);
  await pick(page, "green.img", boot); await page.getByRole("radio", { name: /Virtual machine/ }).check(); await page.getByTestId("launch-picked").getByRole("button", { name: "Launch", exact: true }).click();
  await expect(page.getByLabel("Use green.img as")).toBeVisible({ timeout: 20_000 }); await page.getByRole("button", { name: "Start", exact: true }).click();
  const ask = page.getByRole("dialog").or(page.getByRole("alertdialog")); await expect(ask).toContainText("virtual machine"); await ask.getByRole("button", { name: /allow|approve|start|run/i }).first().click();
  const screen = page.getByTestId("vm-screen"); await expect(page.getByRole("region", { name: "green screen" }).or(page.getByLabel("green screen"))).toContainText("Running", { timeout: 30_000 }); await expect(screen.locator("canvas")).toBeVisible();
  await expect.poll(() => screen.locator("canvas").evaluate((c: HTMLCanvasElement) => { const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i]! < 130 && d[i + 1]! > 200 && d[i + 2]! < 130) n++; return n / (d.length / 4); }), { timeout: 30_000 }).toBeGreaterThan(0.6);
  page.once("dialog", (d) => void d.accept()); await page.getByRole("button", { name: "Turn off now" }).click(); await expect(page.getByRole("list", { name: "Machines" })).toHaveCount(0, { timeout: 15_000 });
});

test("Launch: the program's screen is whole, centred and as large as fits, on phones and laptops, in the page and in full screen", async ({ page }) => {
  await engines(page); await open(page); await page.setViewportSize(SIZES.phone); await page.getByRole("button", { name: /^MikeOS/ }).click(); await running(page); await saysPc(page, "Welcome to MikeOS");
  const player = page.getByTestId("launch-player");
  for (const [name, v] of Object.entries(SIZES)) {
    await page.setViewportSize(v); await fits(page, name); const p = await placed(page); const s = (await player.boundingBox())!; expect(p.box.width, `${name}: the black box spans the player`).toBeGreaterThan(s.width - 4); expect(await layoutProblems(page), name).toEqual([]); if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/page-${name.replaceAll(" ", "-")}.png` });
  }
  // a browser with a full screen of its own
  await page.getByRole("button", { name: "Full screen" }).click(); await expect.poll(() => page.evaluate(() => document.fullscreenElement?.getAttribute("data-testid"))).toBe("launch-player"); await fits(page, "full screen");
  await page.getByRole("button", { name: "Leave full screen" }).click(); await expect.poll(() => page.evaluate(() => !document.fullscreenElement)).toBe(true); await fits(page, "after full screen");
  // an iPhone, where pages have none: the player takes the whole window, over the top bar and the bottom bar
  await page.evaluate(() => Object.defineProperty(document, "fullscreenEnabled", { value: false }));
  await page.getByRole("button", { name: "Full screen" }).click();
  for (const [name, v] of Object.entries(SIZES)) {
    await page.setViewportSize(v); await fits(page, `${name}, filling the window`); const s = (await player.boundingBox())!; expect([s.x, s.y, s.width, s.height], name).toEqual([0, 0, v.width, v.height]);
    expect(await page.evaluate(() => { const own = document.querySelector("[data-testid=launch-player]")!; const W = innerWidth - 3, H = innerHeight - 3; return [[3, 3], [W, 3], [3, H], [W, H]].every(([x, y]) => own.contains(document.elementFromPoint(x!, y!))); }), `${name}: nothing lies over it`).toBe(true); if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/full-${name.replaceAll(" ", "-")}.png` });
    expect(await layoutProblems(page, "[data-testid=launch-player]"), name).toEqual([]);
  }
  await page.setViewportSize(SIZES["phone sideways"]); const low = await placed(page); expect(low.box.height, "sideways, the controls are at the sides").toBe(SIZES["phone sideways"].height);
  await saysPc(page, "Welcome to MikeOS"); await page.getByRole("button", { name: "Leave full screen" }).click(); await fits(page, "back in the page"); await close(page);
});

test("Launch: a running program moves to a new tab as it stands, and only one tab at a time may run it", async ({ page, context }) => {
  await engines(page); await open(page); context.on("page", (p) => void engines(p));
  await page.getByRole("button", { name: /^MikeOS/ }).click(); await running(page); await saysPc(page, "Welcome to MikeOS");
  await page.getByRole("button", { name: "Show keys" }).click(); await page.getByRole("group", { name: "Keys" }).getByRole("button", { name: "Enter", exact: true }).click(); await saysPc(page, "KERNEL.BIN");
  const [tab] = await Promise.all([context.waitForEvent("page"), page.getByRole("button", { name: "Open in a new tab", exact: true }).click()]);
  await running(tab); await saysPc(tab, "KERNEL.BIN"); expect(await tab.title()).toBe("MikeOS"); await expect(page.getByTestId("launch-frame")).toHaveCount(0); await fits(tab, "new tab");
  expect(tab.url(), "a reload does not wait for a hand-over that is used up").toMatch(/#\/play\/preset-mikeos$/); const s = (await tab.getByTestId("launch-player").boundingBox())!; expect([s.width, s.height]).toEqual([tab.viewportSize()!.width, tab.viewportSize()!.height]);
  // the first tab waits instead of running a second copy over the same saves
  await page.getByTestId("launch-item").filter({ hasText: "MikeOS" }).getByRole("button", { name: "Continue" }).click(); await expect(page.getByTestId("launch-state")).toContainText("open in another tab");
  await Promise.all([tab.waitForEvent("close"), tab.getByRole("button", { name: "Close", exact: true }).click()]); await running(page); await saysPc(page, "KERNEL.BIN"); await close(page);
});

test("Launch: a program from the library opens in a new tab with its own file, and a blocked tab is explained", async ({ page, context }) => {
  await engines(page); await open(page); context.on("page", (p) => void engines(p));
  await pick(page, "unnamed.dat", nesRom()); await start(page); await close(page);
  const [tab] = await Promise.all([context.waitForEvent("page"), page.getByTestId("launch-item").getByRole("button", { name: /^Open in a new tab/ }).click()]);
  await running(tab); await expect.poll(() => share(tab, (r, g, b) => r > 120 && g < 80 && b < 80), { timeout: 20_000 }).toBeGreaterThan(0.3);
  await tab.reload(); await running(tab); await tab.goto(`${CSP_ORIGIN}/#/play/nothing-like-this`); await tab.reload(); await expect(tab.getByRole("alert")).toContainText("not in the library"); await tab.close();
  await page.evaluate(() => { window.open = () => null; }); await page.getByTestId("launch-item").getByRole("button", { name: /^Open in a new tab/ }).click(); await expect(page.getByTestId("launch-message")).toContainText("blocked the new tab");
});

test("Launch: text typed on a phone's keyboard reaches the program as keys", async ({ page }) => {
  await open(page); await page.setViewportSize(SIZES.phone);
  await pick(page, "keys.zip", zipSync({ "index.html": strToU8("<body><pre id=k></pre><script>addEventListener('keydown',e=>{k.textContent+=(e.code)+' '})</script>") })); await start(page);
  const show = page.getByRole("button", { name: "Show keys" }); if ((await show.getAttribute("aria-pressed")) !== "true") await show.click();
  const box = page.getByLabel("Type into the program"); await box.focus(); await page.keyboard.type("dA1!"); await page.keyboard.press("Enter"); await page.keyboard.press("Backspace");
  await expect(frame(page).locator("#k")).toHaveText("KeyD ShiftLeft KeyA Digit1 ShiftLeft Digit1 Enter Backspace ");
});
