import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { expect, test, type Page, type Route } from "./test";
import { layoutProblems, SIZES } from "./layout";
import { BACKGROUNDS } from "../src/lib/backgrounds";
import { zipSync, strToU8 } from "fflate";
import { engines, nesRom, noErrors, prepare } from "./helpers";

/**
 * The portable single-file build of the Claude artifact (scripts/build-artifact.mjs), opened straight from disk (file://) at a phone
 * size. Outside Claude it has no artifact runtime, so chat goes to the provider saved under Keys, called directly with the user's key:
 * here an OpenAI-compatible server on 127.0.0.1:4599, answered by page.route (it checks the key and model, so a request without them
 * fails). The backgrounds are the web app's own list and 3D engine; three.js is served from node_modules in place of the CDN, so the
 * test needs no network. The last test checks the web app serves the same file at /portable.html and links to it from Settings.
 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const FILE = path.join(os.tmpdir(), `omniforge-portable-e2e-${process.pid}.html`);
const BASE = "http://127.0.0.1:4599/v1", KEY = "local-e2e-key-0123", MODEL = "e2e-chat-model";
const KEY_LIKE = [/sk-ant-[A-Za-z0-9_-]{20,}/, /\bsk-(?:proj-|or-v1-)?[A-Za-z0-9_-]{20,}/, /AIza[0-9A-Za-z_-]{30,}/];
const executablePath = process.env.CHROME_PATH ?? (fs.existsSync("/opt/pw-browsers/chromium") ? "/opt/pw-browsers/chromium" : undefined);

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, launchOptions: { executablePath, args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] } });
test.beforeAll(() => { execFileSync(process.execPath, [path.join(ROOT, "scripts/build-artifact.mjs"), "--portable-only", "--out", FILE], { stdio: "pipe" }); });
test.afterAll(() => { fs.rmSync(FILE, { force: true }); });

const url = () => pathToFileURL(FILE).href;
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "GET, POST, OPTIONS", "access-control-allow-private-network": "true" };
/** Fonts and the CDN stay off the network: fonts are aborted, three.js comes from apps/web's node_modules (the import map's exact version). */
async function hermetic(page: Page, { three = true } = {}) {
  const errors: string[] = []; page.on("pageerror", (e) => errors.push(e.message));
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  const version = JSON.parse(fs.readFileSync(path.join(ROOT, "apps/web/package.json"), "utf8")).dependencies.three as string;
  const dir = path.join(ROOT, "apps/web/node_modules/three");
  await page.route(`https://cdn.jsdelivr.net/npm/three@${version}/**`, (r: Route) => {
    if (!three) return r.abort();
    const rel = new URL(r.request().url()).pathname.replace(`/npm/three@${version}/`, "");
    const f = path.join(dir, rel);
    if (!f.startsWith(dir + path.sep) || !fs.existsSync(f)) return r.fulfill({ status: 404, headers: CORS });
    return r.fulfill({ status: 200, headers: { ...CORS, "content-type": "text/javascript" }, body: fs.readFileSync(f) });
  });
  return errors;
}

test("opened from disk on a phone, it chats through a saved OpenAI-compatible server, keeps the key on the device only, and forgets it", async ({ page }) => {
  const errors = await hermetic(page);
  const calls: { auth?: string; body: { model?: string; stream?: boolean; messages?: { role: string; content: unknown }[] } }[] = [];
  await page.route(`${BASE}/chat/completions`, async (route) => {
    const req = route.request();
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: CORS });
    const body = req.postDataJSON(); calls.push({ auth: req.headers()["authorization"], body });
    if (req.headers()["authorization"] !== `Bearer ${KEY}` || body.model !== MODEL) return route.fulfill({ status: 401, headers: { ...CORS, "content-type": "application/json" }, body: JSON.stringify({ error: { message: "wrong key or model" } }) });
    const sse = ["Hello from ", "the mocked ", "model."].map((t) => `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: t } }] })}\n\n`).join("")
      + `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`;
    return route.fulfill({ status: 200, headers: { ...CORS, "content-type": "text/event-stream" }, body: sse });
  });
  await page.goto(url());

  // no artifact runtime here: the direct path is chosen and the Keys panel is offered
  await expect(page.locator("html")).toHaveAttribute("data-models", "direct");
  await expect(page.locator("#keysBtn")).toBeVisible();
  await expect(page.locator("#keys")).toHaveAttribute("open", "");

  // phone layout: nothing wider than the screen, every tab on screen and touch-sized
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  for (const t of await page.getByRole("tab").all()) {
    const b = (await t.boundingBox())!; expect(b.x).toBeGreaterThanOrEqual(0); expect(b.x + b.width).toBeLessThanOrEqual(390); expect(b.height).toBeGreaterThanOrEqual(44);
  }
  const wide = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>("body *")].filter((e) => e.offsetParent && !e.closest("pre,.toolout,.codeview,#bgfx") && e.getBoundingClientRect().right > innerWidth + 1).map((e) => e.id || e.className || e.tagName).slice(0, 5));
  expect(wide).toEqual([]);

  // save an OpenAI-compatible server (base URL, key, model) and chat through it
  await page.locator("#kProv").selectOption("custom");
  await page.locator("#kBase").fill(BASE); await page.locator("#kKey").fill(KEY); await page.locator("#kModel").fill(MODEL);
  await page.locator("#kSave").click();
  await expect(page.locator("#kStatus")).toContainText("Saved on this device");
  await page.locator("#q").fill("Say hello in five words.");
  await page.locator("#send").click();
  await expect(page.locator(".msg.a .bub").last()).toHaveText("Hello from the mocked model.");
  await expect(page.locator(".msg.a .meta").last()).toContainText(MODEL);
  expect(calls.length).toBe(1);
  expect(calls[0]!.body.stream).toBe(true);
  expect(JSON.stringify(calls[0]!.body.messages?.at(-1))).toContain("Say hello in five words.");

  // persisted on this device after a reload
  await page.reload();
  await expect(page.locator("#kProv")).toHaveValue("custom");
  await expect(page.locator("#kBase")).toHaveValue(BASE);
  await expect(page.locator("#kKey")).toHaveValue(KEY);
  await expect(page.locator("#applied")).toContainText(MODEL);

  // forgotten: inputs cleared, nothing left in storage, still gone after a reload
  await page.locator("#keysBtn").click();
  await page.locator("#kForget").click();
  await expect(page.locator("#kStatus")).toContainText("forgotten");
  await expect(page.locator("#kKey")).toHaveValue(""); await expect(page.locator("#kBase")).toHaveValue("");
  expect(await page.evaluate(() => localStorage.getItem("of.providers"))).toBeNull();
  await page.reload();
  await expect(page.locator("#kKey")).toHaveValue("");
  await page.locator("#q").fill("Anyone there?"); await page.locator("#send").click();
  await expect(page.locator("#applied")).toContainText("Add an API key");
  expect(calls.length).toBe(1);

  // the file itself never holds a key, and is a phone-ready standalone page
  const html = fs.readFileSync(FILE, "utf8");
  for (const re of KEY_LIKE) expect(html, String(re)).not.toMatch(re);
  expect(html).not.toContain(KEY);
  expect(html.startsWith("<!doctype html>")).toBe(true);
  expect(html).toMatch(/<meta name="viewport" content="[^"]*viewport-fit=cover/);
  expect(html).toMatch(/<link rel="apple-touch-icon" sizes="180x180" href="data:image\/png;base64,/);
  const manifest = JSON.parse(decodeURIComponent(html.match(/<link rel="manifest" href="data:application\/manifest\+json,([^"]+)"/)![1]!));
  expect(manifest).toMatchObject({ display: "standalone", name: "OmniForge RE" });
  for (const icon of manifest.icons) expect(Buffer.from(icon.src.split(",")[1], "base64").subarray(1, 4).toString()).toBe("PNG");
  expect(errors).toEqual([]);
});

test("with an Anthropic key it streams from the Messages API with the direct-browser header and runs the page's file tools", async ({ page }) => {
  const errors = await hermetic(page);
  const bodies: { messages: { role: string; content: unknown }[]; tools?: { name: string }[]; model: string; stream: boolean }[] = []; const heads: Record<string, string>[] = [];
  const ev = (o: object) => `event: ${(o as { type: string }).type}\ndata: ${JSON.stringify(o)}\n\n`;
  await page.route("https://api.anthropic.com/v1/messages", async (route) => {
    const req = route.request();
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: CORS });
    const body = req.postDataJSON(); bodies.push(body); heads.push(req.headers());
    const first = bodies.length === 1;
    const sse = ev({ type: "message_start", message: { id: "m", role: "assistant", content: [] } }) + (first
      ? ev({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_1", name: "list_files", input: {} } }) + ev({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: "{}" } }) + ev({ type: "content_block_stop", index: 0 }) + ev({ type: "message_delta", delta: { stop_reason: "tool_use" } })
      : ev({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }) + ev({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "One file: " } }) + ev({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "notes.txt." } }) + ev({ type: "message_delta", delta: { stop_reason: "end_turn" } }))
      + ev({ type: "message_stop" });
    return route.fulfill({ status: 200, headers: { ...CORS, "content-type": "text/event-stream" }, body: sse });
  });
  await page.goto(url());
  await page.locator("#kProv").selectOption("anthropic");
  await page.locator("#kKey").fill("e2e-anthropic-key"); await page.locator("#kModel").fill("e2e-model");
  await page.locator("#kSave").click();
  await page.locator("#pick").setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("hello notes") });
  await page.locator("#q").fill("What did I attach?"); await page.locator("#send").click();
  await expect(page.locator(".msg.a .bub").last()).toHaveText("One file: notes.txt.");
  expect(bodies.length).toBe(2);
  expect(heads[0]).toMatchObject({ "x-api-key": "e2e-anthropic-key", "anthropic-version": "2023-06-01", "anthropic-dangerous-direct-browser-access": "true" });
  expect(bodies[0]).toMatchObject({ model: "e2e-model", stream: true });
  expect(bodies[0]!.tools?.map((t) => t.name)).toEqual(["list_files", "read_file", "search_files"]);
  const result = JSON.stringify(bodies[1]!.messages.at(-1));
  expect(result).toContain('"tool_result"'); expect(result).toContain("toolu_1"); expect(result).toContain("notes.txt");
  expect(errors).toEqual([]);
});

test("the background picker lists exactly the web app's backgrounds, and a 3D scene draws frames under the scrim", async ({ page }) => {
  const errors = await hermetic(page);
  await page.goto(url());
  await page.getByText("Appearance", { exact: true }).click();
  const options = await page.locator("#bgSel option").evaluateAll((os) => os.map((o) => [(o as HTMLOptionElement).value, o.textContent]));
  expect(options).toEqual(BACKGROUNDS.map((b) => [b.id, b.label]));

  const layer = page.locator("#bgfx");
  await page.locator("#bgSel").selectOption({ label: "Waves" });
  await expect(layer).toHaveAttribute("data-background", "waves");
  await expect(layer).toHaveAttribute("data-renderer", /^(webgl|webgpu)$/, { timeout: 30_000 });
  const frames = () => layer.locator("canvas").getAttribute("data-frames").then(Number);
  await expect.poll(frames).toBeGreaterThan(0);
  const f = await frames(); await expect.poll(frames).toBeGreaterThan(f); // it animates
  const reveal = Number(await layer.getAttribute("data-reveal"));
  expect(reveal).toBeGreaterThan(0); expect(reveal).toBeLessThanOrEqual(0.5);
  expect(Number(await layer.locator(".bg-scrim").evaluate((e) => getComputedStyle(e).opacity))).toBeCloseTo(1 - reveal, 2);
  await page.locator("#bgInt").fill("0");
  await expect(layer).toHaveAttribute("data-reveal", "0.00");

  // CSS backgrounds need no WebGL; the choice persists
  await page.locator("#bgSel").selectOption({ label: "Grid" });
  await expect(layer).toHaveAttribute("data-renderer", "css");
  await expect(layer.locator(".bg-css-grid")).toHaveCount(1);
  await page.reload();
  await expect(layer).toHaveAttribute("data-background", "grid");
  expect(errors).toEqual([]);
});

test("with reduced motion a 3D background draws one still frame; without three.js it falls back to the CSS gradient", async ({ page }) => {
  const errors = await hermetic(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(url());
  await page.evaluate(() => localStorage.setItem("of.look", JSON.stringify({ bg: "galaxy", bgI: 100 })));
  await page.reload();
  const layer = page.locator("#bgfx");
  await expect(layer).toHaveAttribute("data-renderer", /^(webgl|webgpu)$/, { timeout: 30_000 });
  // still frames are redrawn only when the size or colours change: the count settles and stays put
  const frames = () => layer.locator("canvas").getAttribute("data-frames").then(Number);
  await expect.poll(frames).toBeGreaterThan(0);
  await page.waitForTimeout(800); const still = await frames();
  await page.waitForTimeout(1200); expect(await frames()).toBe(still);
  expect(still).toBeLessThanOrEqual(4);
  await expect(page.locator("#bgNote")).toContainText("reduced motion");
  expect(errors).toEqual([]);

  const offline = await page.context().newPage(); await hermetic(offline, { three: false });
  await offline.goto(url());
  const l2 = offline.locator("#bgfx");
  await expect(l2).toHaveAttribute("data-renderer", "css", { timeout: 30_000 });
  await expect(l2.locator(".bg-css-gradient")).toHaveCount(1);
  await expect(offline.locator("#bgNote")).toContainText("three.js could not load");
});

test("the web app serves the portable file at /portable.html and Settings offers it as a download", async ({ page, request }) => {
  const res = await request.get("/portable.html");
  expect(res.status()).toBe(200);
  const served = await res.text();
  expect(served.startsWith("<!doctype html>")).toBe(true); expect(served).toContain("<title>OmniForge RE (portable)</title>");
  for (const re of KEY_LIKE) expect(served, String(re)).not.toMatch(re);

  const errors = await prepare(page);
  await page.goto("/#/settings");
  const link = page.getByTestId("portable-download");
  await expect(link).toHaveText("Download portable single-file version");
  const [download] = await Promise.all([page.waitForEvent("download"), link.click()]);
  expect(download.suggestedFilename()).toBe("omniforge-portable.html");
  expect(fs.readFileSync((await download.path())!, "utf8")).toBe(served);
  noErrors(errors);
});

/** WCAG contrast of two "#rrggbb"/[r,g,b] colours. */
const lum = (c: number[]) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!; };
const ratio = (a: number[], b: number[]) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x! + 0.05) / (y! + 0.05); };
/** Pixels of a screenshot (decoded in the page: no PNG library needed). */
async function pixels(page: Page, png: Buffer, r: { x: number; y: number; w: number; h: number }): Promise<number[][]> {
  return page.evaluate(async ([b64, r]) => {
    const img = new Image(); img.src = `data:image/png;base64,${b64}`; await img.decode();
    const c = document.createElement("canvas"); c.width = img.width; c.height = img.height; const x = c.getContext("2d")!; x.drawImage(img, 0, 0);
    const d = x.getImageData(r.x, r.y, r.w, r.h).data; const out: number[][] = [];
    for (let i = 0; i < d.length; i += 4) out.push([d[i]!, d[i + 1]!, d[i + 2]!]);
    return out;
  }, [png.toString("base64"), r] as const);
}

test("glass: the web app's presets, each over a moving 3D scene, keep the panel's text at its contrast minimum on the rendered pixels", async ({ page }) => {
  const errors = await hermetic(page);
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto(url());
  await page.getByText("Appearance", { exact: true }).click();
  const opts = await page.locator("#glassSel option").evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value));
  expect(opts).toEqual(["off", "frosted", "liquid", "clear", "tinted", "smoked"]);
  await page.locator("#bgSel").selectOption({ label: "Nebula" });
  await expect(page.locator("#bgfx")).toHaveAttribute("data-renderer", /^(webgl|webgpu)$/, { timeout: 30_000 });
  await page.locator("#bgInt").fill("100");
  await page.locator("#glassInt").fill("100");
  const rig = page.locator(".rig");
  const text = await page.evaluate(() => { const c = (n: string) => { const s = document.createElement("span"); s.style.color = `var(${n})`; document.body.append(s); const v = getComputedStyle(s).color; s.remove(); return v.match(/\d+/g)!.slice(0, 3).map(Number); }; return { ink: c("--ink"), muted: c("--muted") }; });
  for (const g of opts.filter((x) => x !== "off")) {
    await page.locator("#glassSel").selectOption(g);
    await expect(page.locator("html")).toHaveAttribute("data-glass", g);
    const alpha = Number(await page.locator("html").getAttribute("data-glass-alpha"));
    expect(alpha).toBeGreaterThan(0); expect(alpha).toBeLessThan(1); // translucent, not solid
    // the panel is drawn at exactly the opacity glassVars worked out (its contrast floor), not at some other value set later
    const drawn = await rig.evaluate((e) => getComputedStyle(e).backgroundColor);
    expect(Number(/rgba?\([^)]*?[,/]\s*([\d.]+)\)$/.exec(drawn)?.[1]), `${g}: panel opacity (${drawn})`).toBeCloseTo(alpha, 3);
    expect(await rig.evaluate((e) => getComputedStyle(e).backdropFilter)).toMatch(/blur\(/);
    await page.waitForTimeout(300);
    // the rig's 16px left padding holds no text: only the panel itself. Start below its rounded corner, whose light rim is not
    // behind any text (screenshot scale is the device's, 2)
    const px = await pixels(page, await rig.screenshot(), { x: 6, y: 60, w: 20, h: 900 });
    const worst = Math.min(...px.map((p) => ratio(text.muted, p)));
    expect(worst, `${g}: muted text on the panel`).toBeGreaterThanOrEqual(4.5);
    expect(Math.min(...px.map((p) => ratio(text.ink, p))), `${g}: body text on the panel`).toBeGreaterThanOrEqual(4.5);
  }
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-glass", "smoked"); // persists
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce", forcedColors: "none", contrast: "more" } as Parameters<Page["emulateMedia"]>[0]);
  await expect.poll(() => rig.evaluate((e) => getComputedStyle(e).backdropFilter)).toBe("none");
  await page.getByText("Appearance", { exact: true }).click();
  await expect(page.locator("#glassNote")).toContainText("more contrast");
  expect(errors).toEqual([]);
});

test("computer use: the portable file boots a real Linux kernel (unkernel) and runs commands, the web app's recipes and the AI operator on it", async ({ page }) => {
  test.setTimeout(300_000);
  const errors = await hermetic(page);
  // unkernel's SDK and kernel come from apps/web's node_modules in place of cdn.jsdelivr.net (the exact version the web app ships)
  const uk = JSON.parse(fs.readFileSync(path.join(ROOT, "apps/web/package.json"), "utf8")).dependencies.unkernel as string;
  const ukDir = fs.realpathSync(path.join(ROOT, "apps/web/node_modules/unkernel"));
  const cdn: string[] = [];
  await page.route(`https://cdn.jsdelivr.net/npm/unkernel@${uk}/**`, (r: Route) => {
    const rel = new URL(r.request().url()).pathname.replace(`/npm/unkernel@${uk}/`, ""); cdn.push(rel);
    const f = path.join(ukDir, rel);
    if (!f.startsWith(ukDir + path.sep) || !fs.existsSync(f)) return r.fulfill({ status: 404, headers: CORS });
    return r.fulfill({ status: 200, headers: { ...CORS, "content-type": f.endsWith(".wasm") ? "application/wasm" : "text/javascript" }, body: fs.readFileSync(f) });
  });
  // the model: OpenAI's API, mocked. First it asks to run a command; once it has the tool result it answers, quoting it.
  const calls: { tools?: { function: { name: string } }[]; messages: { role: string; content: unknown }[] }[] = [];
  await page.route("https://api.openai.com/v1/chat/completions", async (route) => {
    const req = route.request();
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: CORS });
    const body = req.postDataJSON(); calls.push(body);
    const result = body.messages.find((m: { role: string }) => m.role === "tool")?.content as string | undefined;
    const message = result === undefined
      ? { role: "assistant", content: null, tool_calls: [{ id: "call_1", type: "function", function: { name: "run_command", arguments: JSON.stringify({ command: "echo op-$((6*7)); uname -s" }) } }] }
      : { role: "assistant", content: `Done. The machine said: ${result.replace(/\n/g, " | ")}` };
    return route.fulfill({ status: 200, headers: { ...CORS, "content-type": "application/json" }, body: JSON.stringify({ choices: [{ index: 0, finish_reason: result === undefined ? "tool_calls" : "stop", message }] }) });
  });
  await page.goto(url());
  await page.locator("#kProv").selectOption("openai");
  await page.locator("#kKey").fill(KEY); await page.locator("#kModel").fill(MODEL); await page.locator("#kSave").click();
  await expect(page.locator("#kStatus")).toContainText("Saved on this device");

  await page.getByRole("tab", { name: "Computer" }).click();
  await expect(page.locator("#cuSupport")).toContainText("can run it");
  await expect(page.locator("#cuLicence")).toContainText("GPL-2.0");
  expect(cdn, "nothing is downloaded before Boot").toEqual([]);
  await page.locator("#cuBoot").click();
  await expect(page.locator("#cuState")).toContainText("Running: Linux", { timeout: 240_000 });
  expect(cdn).toContain("dist/unkernel.wasm");

  // commands run in the guest; the working directory carries over; a failing exit code is shown
  await page.locator("#cuCmd").fill("mkdir -p /tmp/w && cd /tmp/w && echo sum=$((40+2))"); await page.locator("#cuCmd").press("Enter");
  await expect(page.locator("#cuOut")).toContainText("sum=42");
  await page.locator("#cuCmd").fill("pwd; sh -c 'exit 3'"); await page.locator("#cuCmd").press("Enter");
  await expect(page.locator("#cuOut")).toContainText("[exit code 3]");
  await expect(page.locator("#cuOut")).toContainText("\n/tmp/w\n");
  await expect(page.locator("#cuPrompt")).toHaveText("/tmp/w $");

  // the web app's recipes: a pass, a failing assertion reported as FAIL, and one that cannot run here reported as SKIPPED (never PASS)
  const report = page.locator("#cuReport > .card").first();
  await page.locator("#cuRecipe").selectOption("cli-output"); await page.locator("#cuRecipeGo").click();
  await expect(report).toContainText("PASS · Run a CLI and assert output");
  await expect(report).toContainText("✓ output is exactly \"60\"");
  await page.locator('#cuParams [data-param="expect"]').fill("61"); await page.locator("#cuRecipeGo").click();
  await expect(report).toContainText("FAIL · Run a CLI and assert output");
  await expect(report).toContainText("✗ output is exactly \"61\"");
  await page.locator("#cuRecipe").selectOption("package-install"); await page.locator("#cuRecipeGo").click();
  await expect(report).toContainText("SKIPPED");
  await expect(report).toContainText("Skipped:");

  // the AI operator: the model's command runs in the guest, which computes the answer; the result goes back to the model
  await page.locator("#cuGoal").fill("Compute 6*7 in the shell and tell me the kernel name");
  await page.locator("#cuOpGo").click();
  await expect(page.locator("#cuAnswer")).toContainText("op-42", { timeout: 60_000 });
  const step = page.locator("#cuSteps li").first();
  await expect(step).toHaveClass("ok"); await expect(step).toContainText("run_command: echo op-$((6*7)); uname -s");
  await expect(step).toContainText("exit code: 0"); await expect(step).toContainText("Linux");
  await expect(page.locator("#cuOpNote")).toContainText("Done · 1 tool call");
  expect(calls[0]!.tools!.map((t) => t.function.name)).toEqual(["run_command", "read_file", "write_file"]);
  expect(String(calls[1]!.messages.find((m) => m.role === "tool")!.content)).toMatch(/^exit code: 0\nop-42\nLinux/);
  await expect(page.locator("#cuOut")).toContainText("[AI] /tmp/w $ echo op-$((6*7)); uname -s");

  await page.locator("#cuOff").click();
  await expect(page.locator("#cuState")).toHaveText("Off.");
  await expect(page.locator("#cuCmd")).toBeDisabled();
  expect(errors).toEqual([]);
});

test("computer use in the Claude artifact: the kernel comes from rt/ next to the page (an artifact can't fetch from other hosts), only the SDK module from the CDN", async ({ page }) => {
  test.setTimeout(300_000);
  const errors = await hermetic(page);
  const uk = JSON.parse(fs.readFileSync(path.join(ROOT, "apps/web/package.json"), "utf8")).dependencies.unkernel as string;
  const ukDir = fs.realpathSync(path.join(ROOT, "apps/web/node_modules/unkernel"));
  const ORIGIN = "http://artifact.test"; const seen: string[] = [];
  // the artifact's own origin: index.html and the files published next to it under rt/
  await page.route(`${ORIGIN}/**`, (r: Route) => {
    const p = new URL(r.request().url()).pathname; seen.push(p);
    if (p === "/index.html") return r.fulfill({ status: 200, headers: { "content-type": "text/html" }, body: fs.readFileSync(path.join(ROOT, "apps/claude-artifact/index.html")) });
    if (p === `/rt/unkernel/${uk}/unkernel.wasm`) return r.fulfill({ status: 200, headers: { "content-type": "application/wasm" }, body: fs.readFileSync(path.join(ukDir, "dist/unkernel.wasm")) });
    return r.fulfill({ status: 404 });
  });
  await page.route(`https://cdn.jsdelivr.net/npm/unkernel@${uk}/**`, (r: Route) => {
    const rel = new URL(r.request().url()).pathname.replace(`/npm/unkernel@${uk}/`, ""); seen.push(`cdn:${rel}`);
    const f = path.join(ukDir, rel);
    if (rel.endsWith(".wasm") || !f.startsWith(ukDir + path.sep) || !fs.existsSync(f)) return r.fulfill({ status: 404, headers: CORS });
    return r.fulfill({ status: 200, headers: { ...CORS, "content-type": "text/javascript" }, body: fs.readFileSync(f) });
  });
  await page.goto(`${ORIGIN}/index.html`);
  await page.getByRole("tab", { name: "Computer" }).click();
  await page.locator("#cuBoot").click();
  await expect(page.locator("#cuState")).toContainText("Running: Linux", { timeout: 240_000 });
  expect(seen).toContain(`/rt/unkernel/${uk}/unkernel.wasm`);
  expect(seen.filter((s) => s.startsWith("cdn:") && s.endsWith(".wasm"))).toEqual([]);
  await page.locator("#cuCmd").fill("echo artifact-$((20+22))"); await page.locator("#cuCmd").press("Enter");
  await expect(page.locator("#cuOut")).toContainText("artifact-42");
  expect(errors).toEqual([]);
});

test("work is kept: a half-typed message and the whole conversation come back after a reload, a full device says so, New conversation can be undone, and Save chat downloads it all", async ({ page }) => {
  const errors = await hermetic(page);
  await page.goto(url());
  await page.locator("#q").fill("half a question about the login flow");
  // 60 messages: more than the 40 an older version kept
  await page.evaluate(() => { localStorage.setItem("of.turns", JSON.stringify(Array.from({ length: 60 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: `message ${i + 1} ` + "x".repeat(900) })))); });
  await page.reload();
  await expect(page.locator("#q")).toHaveValue("half a question about the login flow");
  await expect(page.locator("#log .msg")).toHaveCount(60);

  // New conversation can be taken back, and saving afterwards keeps all 60
  await page.locator("#clear").click();
  await expect(page.locator("#log .msg")).toHaveCount(0);
  await page.locator("#undoClear").click();
  await expect(page.locator("#log .msg")).toHaveCount(60);
  await page.reload();
  await expect(page.locator("#log .msg")).toHaveCount(60);
  await expect(page.locator("#saveWarn")).toBeHidden();

  // a device whose storage is nearly full: the newest messages are kept and the page says how many, never silently
  await page.evaluate(() => { const real = Storage.prototype.setItem; Storage.prototype.setItem = function (k: string, v: string) { if (k === "of.turns" && v.length > 50_000) throw new DOMException("full", "QuotaExceededError"); return real.call(this, k, v); }; });
  await page.locator("#clear").click(); await page.locator("#undoClear").click();
  await expect(page.locator("#saveWarn")).toBeVisible();
  await expect(page.locator("#saveWarn")).toContainText("only the last 40 of 60 messages");
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("of.turns")!).at(-1).content.startsWith("message 60 "))).toBe(true);

  // Save chat downloads every message, not just the ones the device could hold
  const dl = page.waitForEvent("download");
  await page.locator("#saveChat").click();
  const file = await (await dl).path();
  const md = fs.readFileSync(file!, "utf8");
  expect(md).toContain("message 1 "); expect(md).toContain("message 60 ");
  expect(errors).toEqual([]);
});

const WEB_GAME = zipSync({ "g/index.html": strToU8(`<h1 id=t>loading</h1><script type=module src="m.js"></script>`), "g/m.js": strToU8(`localStorage.n=Number(localStorage.n||0)+1; const out=await new Promise(r=>{addEventListener("securitypolicyviolation",e=>r(e.blockedURI.includes("example.com")?"blocked":"?"));const i=new Image();i.onload=i.onerror=()=>setTimeout(()=>r("open"),500);i.src="https://example.com/x.png";}); let page="hidden"; try{ parent.document.title; page="visible"; }catch{} t.textContent=["plays "+localStorage.n,out,page].join(" | ");`) });
/** The PC's text is drawn, not written, so it is read from the machine inside the player's frame. */
const saysPc = (page: Page, t: string) => expect.poll(async () => { for (const f of page.frames().slice(1)) { const x = await f.evaluate(() => (window as any).vm?.screen_adapter?.get_text_screen?.().join("\n") ?? "").catch(() => ""); if (x) return x; } return ""; }, { timeout: 30_000 }).toContain(t);
/** Measured against the stage inside the frame. */
const inFrame = async (page: Page, where: string) => expect(async () => { const b = (await page.locator("#laFrame").boundingBox())!; const c = await page.frameLocator("#laFrame").locator("canvas").first().evaluate((e) => { const r = e.getBoundingClientRect(); const st = document.getElementById("stage")!; return { W: st.clientWidth, H: st.clientHeight, x: r.x, y: r.y, w: r.width, h: r.height }; }); const say = `${where} ${JSON.stringify({ b, c })}`; expect(Math.abs(b.width - c.W) + Math.abs(b.height - c.H), say).toBeLessThan(2.1); expect(Math.abs(c.x + c.w / 2 - c.W / 2), say).toBeLessThan(2); expect(Math.abs(c.y + c.h / 2 - c.H / 2), say).toBeLessThan(2); expect(Math.min(c.W - c.w, c.H - c.h), say).toBeGreaterThan(-1); expect(Math.min(c.W - c.w, c.H - c.h), say).toBeLessThan(3); }).toPass({ timeout: 8_000 });

for (const wide of ["", ".05em", ".12em"]) test(`layout: every tab of the portable file fits every window size${wide && `, with letters ${wide} wider`}`, async ({ page }) => {
  await hermetic(page); await page.goto(url()); const bad: string[] = [];
  if (wide || process.env.WIDE_FONT) await page.addStyleTag({ content: `body *{${wide && `letter-spacing:${wide}!important;`}${process.env.WIDE_FONT ? `font-family:${process.env.WIDE_FONT}!important` : ""}}` }); // the file uses the device's own font, and some are much wider than others
  for (const t of await page.getByRole("tab").all()) { if (!(await t.isVisible())) continue; const name = await t.innerText(); await t.click(); for (const [size, v] of Object.entries(SIZES)) { await page.setViewportSize(v); await page.waitForTimeout(80); for (const x of await layoutProblems(page)) bad.push(`${x} [${name}, ${size}]`); } await page.setViewportSize(SIZES.phone); }
  expect(bad).toEqual([]);
});
test.describe(() => {
// scale 1: Chromium lays out a frame that has a process of its own at half size when a scale of 2 is only emulated (a bare page shows it too; a real scale does not)
test.use({ deviceScaleFactor: 1 });
test("launch: in the portable file the screen is centred, fills the window on request, and moves to a new tab", async ({ page, context }) => {
  await hermetic(page); await engines(page); await page.goto(url()); await page.getByRole("tab", { name: "Launch" }).click(); await page.locator("#laPresets").getByRole("button", { name: "MikeOS" }).click(); await saysPc(page, "Welcome to MikeOS");
  for (const [n, v] of Object.entries(SIZES)) { await page.setViewportSize(v); await inFrame(page, n); expect(await layoutProblems(page), n).toEqual([]); if (process.env.SHOTS) { await page.locator("#laPlayer").scrollIntoViewIfNeeded(); await page.screenshot({ path: `${process.env.SHOTS}/portable-page-${n.replaceAll(" ", "-")}.png` }); } }
  await page.locator("#laFull").click(); await expect.poll(() => page.evaluate(() => document.fullscreenElement?.id)).toBe("laPlayer"); await inFrame(page, "full screen"); await expect(page.locator("#laFull")).toHaveText("Leave full screen"); await page.locator("#laFull").click(); await expect(page.locator("#laFull")).toHaveText("Full screen");
  await page.evaluate(() => Object.defineProperty(document, "fullscreenEnabled", { value: false })); await page.locator("#laFull").click(); // as on an iPhone
  for (const [n, v] of Object.entries(SIZES)) { await page.setViewportSize(v); await inFrame(page, `${n}, filling`); const b = (await page.locator("#laPlayer").boundingBox())!; expect([b.x, b.y, b.width, b.height], n).toEqual([0, 0, v.width, v.height]); expect(await page.evaluate(() => [[3, 3], [innerWidth - 3, 3], [3, innerHeight - 3], [innerWidth - 3, innerHeight - 3]].every(([x, y]) => document.getElementById("laPlayer")!.contains(document.elementFromPoint(x!, y!)))), `${n}: nothing over it`).toBe(true); if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/portable-${n.replaceAll(" ", "-")}.png` }); expect(await layoutProblems(page, "#laPlayer"), n).toEqual([]); }
  await page.locator("#laFull").click(); await page.setViewportSize(SIZES.laptop); context.on("page", (p) => void hermetic(p).then(() => engines(p)));
  const [tab] = await Promise.all([context.waitForEvent("page"), page.locator("#laBar").getByRole("button", { name: "Open in a new tab" }).click()]);
  await saysPc(tab, "MikeOS"); await inFrame(tab, "new tab"); await expect(page.locator("#laPlayer")).toBeHidden(); const v = tab.viewportSize()!, b = (await tab.locator("#laPlayer").boundingBox())!; expect([b.width, b.height]).toEqual([v.width, v.height]);
  await Promise.all([tab.waitForEvent("close"), tab.locator("#laBar").getByRole("button", { name: "Close" }).click()]);
});
});

test("launch: the portable file runs a console game, an operating system and a web game on a phone, and keeps their saves", async ({ page }) => {
  const errors = await hermetic(page); await engines(page); await page.goto(url()); await page.getByRole("tab", { name: "Launch" }).click();
  expect((await page.locator("#laDrop").boundingBox())!.y, "on a phone the tool comes before the chat settings").toBeLessThan(500);
  const frame = page.frameLocator("#laFrame"); const open = async (name: string, b: Uint8Array | Buffer) => { await page.locator("#laFile").setInputFiles({ name, mimeType: "application/octet-stream", buffer: Buffer.from(b) }); await page.locator("#laPicked").getByRole("button", { name: "Launch" }).click(); };
  const started = async () => { await expect(page.locator("#laFrame")).toHaveCount(1, { timeout: 60_000 }); await expect(page.locator("#laState")).toBeHidden({ timeout: 60_000 }); }; const close = async () => { await page.locator("#laBar").getByRole("button", { name: "Close" }).click(); await expect(page.locator("#laPlayer")).toBeHidden({ timeout: 30_000 }); };
  await open("game.zip", WEB_GAME); await started(); await expect(frame.locator("#t")).toHaveText("plays 1 | blocked | hidden"); await page.waitForTimeout(1000); await close();
  await page.locator("#laList").getByRole("button", { name: "Play" }).click(); await started(); await expect(frame.locator("#t")).toHaveText("plays 2 | blocked | hidden"); await close();
  await open("red.nes", nesRom()); await started(); await page.locator("#laBar").getByRole("button", { name: "Save" }).click(); await expect(page.locator("#laNote")).toHaveText("Saved"); await close();
  await page.locator("#laPresets").getByRole("button", { name: "MikeOS" }).click(); await started(); await saysPc(page, "Welcome to MikeOS");
  await page.locator("#laKeys").getByRole("button", { name: "Enter" }).tap(); await saysPc(page, "KERNEL.BIN"); await close();
  await expect(page.locator("#laList li")).toHaveCount(3); noErrors(errors);
});
test("launch in the Claude artifact: with other hosts refused, web games run and the engines say why they cannot", async ({ page }) => {
  const errors = await hermetic(page); await page.route("https://cdn.jsdelivr.net/npm/v86*/**", (r) => r.abort());
  await page.route("http://artifact.test/**", (r) => r.fulfill(new URL(r.request().url()).pathname === "/index.html" ? { status: 200, headers: { "content-type": "text/html" }, body: fs.readFileSync(path.join(ROOT, "apps/claude-artifact/index.html")) } : { status: 404 }));
  await page.goto("http://artifact.test/index.html"); await page.getByRole("tab", { name: "Launch" }).click(); await expect(page.locator("#laNote")).toContainText("claude.ai allows no other hosts");
  await page.locator("#laFile").setInputFiles({ name: "g.zip", mimeType: "application/zip", buffer: Buffer.from(WEB_GAME) }); await page.locator("#laPicked").getByRole("button", { name: "Launch" }).click(); await expect(page.frameLocator("#laFrame").locator("#t")).toHaveText("plays 1 | blocked | hidden");
  await page.locator("#laPresets").getByRole("button", { name: "2048" }).click(); await expect(page.locator("#laState")).toContainText("open the portable file or the web app"); await expect(page.locator("#laFrame")).toHaveCount(0); noErrors(errors);
});
