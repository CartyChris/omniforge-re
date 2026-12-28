import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { CSP_ORIGIN, noErrors, prepare } from "./helpers";

/**
 * Launch: every browser engine runs a real program, under the production policies (:5174 sends them as headers). The runner
 * answers the CDN's addresses with the publisher's own files (npm registry, GitHub), once per machine, so the page's own SHA-256 checks still decide.
 */
const KEEP = path.join(os.tmpdir(), "omniforge-e2e-engines"); fs.mkdirSync(KEEP, { recursive: true });
const curl = (url: string, to: string) => { const tmp = `${to}.${crypto.randomUUID()}`; execFileSync("curl", ["-fsSL", "--retry", "3", "-o", tmp, url]); fs.renameSync(tmp, to); };
/** The same file from its publisher: the npm registry's own package, or the GitHub repository at that tag. The page still checks its SHA-256. */
function published(url: string): Buffer {
  const at = path.join(KEEP, crypto.createHash("sha256").update(url).digest("hex")); if (fs.existsSync(at)) return fs.readFileSync(at);
  const npm = /\/npm\/((?:@[^/]+\/)?[^/@]+)@([^/]+)\/(.+)$/.exec(url); const gh = /\/gh\/([^/]+\/[^/@]+)@([^/]+)\/(.+)$/.exec(url);
  if (npm) {
    const [, name, version, file] = npm as unknown as [string, string, string, string]; const tgz = path.join(KEEP, `${name.replace("/", "+")}-${version}.tgz`);
    if (!fs.existsSync(tgz)) curl(`https://registry.npmjs.org/${name}/-/${name.split("/").pop()}-${version}.tgz`, tgz);
    const tmp = `${at}.${crypto.randomUUID()}`; fs.writeFileSync(tmp, execFileSync("tar", ["-xzOf", tgz, `package/${file}`], { maxBuffer: 1 << 28 })); fs.renameSync(tmp, at);
  } else if (gh) curl(`https://raw.githubusercontent.com/${gh[1]}/${gh[2]}/${gh[3]}`, at); else throw new Error(`no publisher known for ${url}`);
  return fs.readFileSync(at);
}
async function engines(page: Page, change?: (url: string, body: Buffer) => Buffer) {
  await page.route("https://cdn.jsdelivr.net/**", async (route) => { const url = route.request().url(); const body = published(url); await route.fulfill({ status: 200, headers: { "access-control-allow-origin": "*", "content-type": "application/octet-stream" }, body: change ? change(url, body) : body }); });
}
async function open(page: Page) { const errors = await prepare(page); await page.goto(`${CSP_ORIGIN}/#/launch`); await expect(page.getByRole("heading", { name: "Launch", exact: true })).toBeVisible(); return errors; }
const pick = (page: Page, name: string, buffer: Buffer | Uint8Array) => page.getByLabel("Choose a file to launch").setInputFiles({ name, mimeType: "application/octet-stream", buffer: Buffer.from(buffer) });
const start = async (page: Page, ms = 60_000) => { await page.getByTestId("launch-picked").getByRole("button", { name: "Launch", exact: true }).click(); await running(page, ms); };
const running = async (page: Page, ms = 60_000) => { await expect(page.getByTestId("launch-frame")).toHaveCount(1, { timeout: ms }); await expect(page.getByTestId("launch-state")).toHaveCount(0, { timeout: ms }); };
const frame = (page: Page) => page.frameLocator("[data-testid=launch-frame]");
/** The share of the program's screen that `is` accepts, from what is really on the page. */
async function share(page: Page, is: (r: number, g: number, b: number) => boolean) {
  const png = await page.getByTestId("launch-frame").screenshot(); const px = await page.evaluate(async (b64) => { const i = new Image(); i.src = `data:image/png;base64,${b64}`; await i.decode(); const c = document.createElement("canvas"); c.width = 200; c.height = 150; const g = c.getContext("2d")!; g.drawImage(i, 0, 0, 200, 150); return [...g.getImageData(0, 0, 200, 150).data]; }, png.toString("base64"));
  let n = 0; for (let i = 0; i < px.length; i += 4) if (is(px[i]!, px[i + 1]!, px[i + 2]!)) n++; return n / (px.length / 4);
}
const close = async (page: Page) => { await page.getByRole("button", { name: "Close", exact: true }).click(); await expect(page.getByTestId("launch-frame")).toHaveCount(0, { timeout: 30_000 }); };

/** A 16 KB NES cartridge that paints the screen red and counts in its battery memory. */
function nesRom() {
  const prg = Buffer.alloc(16384, 0xea); Buffer.from("78d8a2ff9aa9008d00208d01202c022010fb2c022010fba93f8d0620a9008d0620a9168d0720a93f8d0620a9008d0620a9088d0120a9008d05208d0520ee00604c3dc0", "hex").copy(prg);
  const loop = prg.indexOf(Buffer.from("ee0060", "hex")); prg.writeUInt16LE(0xc000 + loop, loop + 4); for (const v of [0x3ffa, 0x3ffc, 0x3ffe]) prg.writeUInt16LE(0xc000, v);
  return Buffer.concat([Buffer.from("4e45531a010102000000000000000000", "hex"), prg, Buffer.alloc(8192)]);
}
/** Writes FILE.TXT with "OK" in it, then fills a 320×200 screen with light red and waits for a key. */
const dosProgram = () => { const code = "b43c31c9ba0000cd2189c3b440b90200ba0000cd21b43ecd21b81300cd10b800a08ec031ffb900fab00cf3aab400cd16b80300cd10b44ccd21"; const b = Buffer.from(code, "hex"); const at = 0x100 + b.length; b.writeUInt16LE(at, 5); b.writeUInt16LE(at + 9, 17); return Buffer.concat([b, Buffer.from("FILE.TXT\0OK", "latin1")]); };

test("Launch: an operating system boots from a floppy image, and its exact state survives closing and reloading", async ({ page }) => {
  await engines(page); const errors = await open(page);
  await page.getByRole("button", { name: /^MikeOS/ }).click(); await running(page);
  await expect(frame(page).locator("#screen")).toContainText("Welcome to MikeOS", { timeout: 30_000 });
  // Enter on the "OK" button opens the program menu: a state the start screen does not have
  await page.getByRole("button", { name: "Show keys" }).click(); await page.getByRole("group", { name: "Keys" }).getByRole("button", { name: "Enter", exact: true }).click();
  await expect(frame(page).locator("#screen")).toContainText("KERNEL.BIN"); await close(page);
  await page.reload(); const item = page.getByTestId("launch-item").filter({ hasText: "MikeOS" }); await item.getByRole("button", { name: "Continue" }).click(); await running(page);
  await expect(frame(page).locator("#screen")).toContainText("KERNEL.BIN"); await close(page);
  await item.getByRole("button", { name: "Start over" }).click(); await running(page); await expect(frame(page).locator("#screen")).toContainText("Welcome to MikeOS", { timeout: 30_000 });
  noErrors(errors.filter((e) => !/launch-frame|blob:/.test(e)));
});

test("Launch: a console cartridge is recognised by its bytes, runs, and its battery save is kept", async ({ page }) => {
  await engines(page); await open(page);
  await pick(page, "unnamed.dat", nesRom()); await expect(page.getByTestId("launch-picked")).toContainText("NES / Famicom game"); await start(page);
  await expect.poll(() => share(page, (r, g, b) => r > 120 && g < 80 && b < 80), { timeout: 20_000 }).toBeGreaterThan(0.5);
  await page.getByRole("button", { name: "Save", exact: true }).click(); await expect(page.getByTestId("launch-note")).toHaveText("Saved"); await close(page);
  const [sram] = await Promise.all([page.waitForEvent("download", (d) => d.suggestedFilename().endsWith(".srm")), page.getByTestId("launch-item").getByRole("button", { name: "Download save" }).click()]);
  const b = fs.readFileSync((await sram.path())!); expect(b.length).toBe(8192);
  await page.getByTestId("launch-item").getByRole("button", { name: "Continue" }).click(); await running(page); await expect.poll(() => share(page, (r, g) => r > 120 && g < 80), { timeout: 20_000 }).toBeGreaterThan(0.5);
});

test("Launch: a DOS program from a zip runs, reads the keyboard, and the file it wrote is kept", async ({ page }) => {
  await engines(page); await open(page);
  await pick(page, "red.zip", zipSync({ "README.TXT": strToU8("hi"), "RED.COM": dosProgram() })); await expect(page.getByTestId("launch-picked")).toContainText("DOS program");
  await page.getByRole("radio", { name: /^DOSBox/ }).check(); await start(page);
  const red = () => share(page, (r, g, b) => r > 200 && g > 50 && g < 120 && b < 120); await expect.poll(red, { timeout: 30_000 }).toBeGreaterThan(0.6);
  await frame(page).locator("canvas").click(); await page.keyboard.press("Space"); await expect.poll(red, { timeout: 15_000 }).toBeLessThan(0.05);
  await close(page); const [zip] = await Promise.all([page.waitForEvent("download"), page.getByTestId("launch-item").getByRole("button", { name: "Download save" }).click()]);
  const saved = unzipSync(fs.readFileSync((await zip.path())!)); const file = Object.keys(saved).find((n) => /file\.txt$/i.test(n)); expect(file, Object.keys(saved).join()).toBeTruthy(); expect(strFromU8(saved[file!]!)).toBe("OK");
});

test("Launch: a Windows program runs on Wine", async ({ page }) => {
  test.setTimeout(300_000); await engines(page); await open(page);
  await page.getByRole("button", { name: /^Minesweeper for Windows/ }).click(); await running(page, 240_000);
  // the green minefield on Wine's blue desktop
  await expect.poll(() => share(page, (r, g, b) => g > 90 && r < 60 && b < 60), { timeout: 60_000 }).toBeGreaterThan(0.01);
  await expect.poll(() => share(page, (r, g, b) => b > 130 && r < 90)).toBeGreaterThan(0.5);
  await close(page); await expect(page.getByTestId("launch-item").filter({ hasText: "Minesweeper" })).toContainText("Saved");
});

test("Launch: a Flash movie and a game that needs no file run", async ({ page }) => {
  await engines(page); await open(page);
  await pick(page, "movie.bin", fs.readFileSync(path.join(import.meta.dirname, "fixtures/green.swf"))); await expect(page.getByTestId("launch-picked")).toContainText("Flash movie"); await start(page);
  await expect.poll(() => share(page, (r, g, b) => g > 180 && r < 40 && b < 40), { timeout: 20_000 }).toBeGreaterThan(0.6); await close(page);
  await page.getByRole("button", { name: /^2048/ }).click(); await running(page);
  // the board, not RetroArch's black and green menu
  await expect.poll(() => share(page, (r, g, b) => r > 150 && g > 140 && b > 120), { timeout: 20_000 }).toBeGreaterThan(0.2);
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
