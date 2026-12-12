import crypto from "node:crypto";
import fs from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { noErrors, prepare, underProductionCsp } from "./helpers";

/** A real llama-architecture GGUF (random weights) written by llama.cpp's gguf-py — see fixtures/make-tiny-gguf.py. */
const TINY = new URL("./fixtures/tiny-llama.gguf", import.meta.url).pathname;
const TINY_BYTES = fs.readFileSync(TINY);
const TINY_SHA256 = crypto.createHash("sha256").update(TINY_BYTES).digest("hex");

/** iPhone Air in Safari, as far as Chromium can play it: Safari's user agent, screen, touch, and no JSPI (so wllama takes its Safari "compat" build). */
const IPHONE_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1";
async function likeIphoneSafari(page: Page) { await page.addInitScript(() => { delete (WebAssembly as { Suspending?: unknown }).Suspending; }); }

async function openModels(page: Page) {
  await page.goto("/#/models");
  await expect(page.getByTestId("gguf-card")).toBeVisible();
}

async function uploadAndRun(page: Page) {
  await page.getByTestId("gguf-file-input").setInputFiles(TINY);
  const row = page.getByTestId("gguf-installed").locator("li", { hasText: "tiny-llama.gguf" });
  await expect(row).toBeVisible({ timeout: 30_000 });
  await expect(row).toContainText("235.9 KB");
  await row.getByRole("button", { name: "Try" }).click();
  await page.getByTestId("gguf-try").getByRole("button", { name: "Run" }).click();
  await expect(page.getByTestId("gguf-stat")).toContainText(/^Done · \d+ tokens/, { timeout: 90_000 });
  await expect(page.getByTestId("gguf-output")).not.toBeEmpty();
  await expect(row).toContainText("ran here");
  return row;
}

test.describe("in-browser GGUF models", () => {
  test("upload a real .gguf, generate with llama.cpp under the production CSP, keep it across reloads, delete it", async ({ page }) => {
    const errors = await prepare(page);
    await underProductionCsp(page);
    const wasm: string[] = []; page.on("request", (r) => { if (r.url().endsWith(".wasm") && r.url().includes("wllama")) wasm.push(r.url()); });
    await openModels(page);
    await uploadAndRun(page);
    expect(wasm.length).toBeGreaterThan(0);
    // the upload added the provider, so the model is routable like any other
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem("omniforge.providers") ?? "[]").some((p: { kind: string }) => p.kind === "gguf"))).toBe(true);

    await page.reload();
    const row = page.getByTestId("gguf-installed").locator("li", { hasText: "tiny-llama.gguf" });
    await expect(row).toBeVisible();
    await expect(row).toContainText("ran here"); // the per-device result is remembered
    await row.getByRole("button", { name: "Delete tiny-llama.gguf" }).click();
    await expect(page.getByTestId("gguf-installed")).toHaveCount(0);
    noErrors(errors);
  });

  test("refuses a file that is not GGUF and stores nothing", async ({ page }) => {
    const errors = await prepare(page);
    await openModels(page);
    await page.getByTestId("gguf-file-input").setInputFiles({ name: "config.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify({ architectures: ["LlamaForCausalLM"], hidden_size: 64 })) });
    await expect(page.getByTestId("gguf-error")).toContainText(/Not a GGUF file.*JSON/);
    await expect(page.getByTestId("gguf-installed")).toHaveCount(0);
    noErrors(errors);
  });

  test("search Hugging Face, see where each file can run, download one and run it", async ({ page }) => {
    const errors = await prepare(page);
    await underProductionCsp(page);
    // Hugging Face is mocked with the API's real response shapes (later routes win over the CSP route above).
    await page.route("https://huggingface.co/api/models?search=*", (r) => r.fulfill({ json: [{ id: "tester/tiny-GGUF", downloads: 1234, likes: 5, createdAt: "2026-12-01T00:00:00Z" }, { id: "../bad" }] }));
    await page.route("https://huggingface.co/api/models/tester/tiny-GGUF?blobs=true", (r) => r.fulfill({ json: { id: "tester/tiny-GGUF", cardData: { license: "mit" }, siblings: [
      { rfilename: "tiny-llama.gguf", size: TINY_BYTES.length }, { rfilename: "Ornith-1.5-9B-Q4_K_M.gguf", size: 5.78e9 }, { rfilename: "mmproj-F16.gguf", size: 9e8 }, { rfilename: "README.md", size: 100 },
    ] } }));
    await page.route("https://huggingface.co/tester/tiny-GGUF/resolve/main/tiny-llama.gguf", (r) => r.fulfill({ body: TINY_BYTES, headers: { "content-type": "application/octet-stream", "content-length": String(TINY_BYTES.length), etag: '"tiny"', "access-control-allow-origin": "*" } }));
    // wllama reads the Git LFS pointer at /raw/ for the file's sha256, as Hugging Face serves it
    await page.route("https://huggingface.co/tester/tiny-GGUF/raw/main/tiny-llama.gguf", (r) => r.fulfill({ contentType: "text/plain", body: `version https://git-lfs.github.com/spec/v1\noid sha256:${TINY_SHA256}\nsize ${TINY_BYTES.length}\n` }));
    await openModels(page);
    const hf = page.getByTestId("gguf-hf");
    await hf.getByLabel("Search Hugging Face GGUF models").fill("tiny");
    await hf.getByRole("button", { name: "Search" }).click();
    await expect(hf.getByTestId("gguf-hf-hits").locator("li")).toHaveCount(1); // the malformed id is dropped
    await hf.getByRole("button", { name: /tester\/tiny-GGUF/ }).click();
    const files = hf.getByTestId("gguf-hf-files");
    await expect(files.locator("li")).toHaveCount(2); // mmproj and README are not models
    await expect(files.locator("li", { hasText: "Ornith-1.5-9B" })).toContainText(/needs WebGPU|run natively/);
    await files.getByRole("button", { name: "Download tiny-llama.gguf" }).click();
    await page.getByTestId("gguf-confirm").getByRole("button", { name: "Download" }).click();
    const row = page.getByTestId("gguf-installed").locator("li", { hasText: "tiny-llama.gguf" });
    await expect(row).toContainText("tester/tiny-GGUF", { timeout: 30_000 });
    await expect(files.locator("li", { hasText: "tiny-llama.gguf" })).toContainText("on this device");
    noErrors(errors);
  });

  test("the curated list includes every requested family, with copyable native commands for the big ones", async ({ page }) => {
    await prepare(page);
    await openModels(page);
    const card = page.getByTestId("gguf-card");
    await card.getByRole("tab", { name: "All" }).click();
    const cat = page.getByTestId("gguf-catalogue");
    for (const n of ["LFM3 1.7B Uncensored", "Nanbeige4.3 3B Uncensored", "MiniCPM5 2B", "Ornith 1.5 9B Uncensored", "Qwen3.5 9B Uncensored", "Inkling 2 Mini 3D Coder", "Qwen4 35B-A3B Uncensored", "MiniCPM5 15B-A2.5B"]) await expect(cat.locator("li", { hasText: n }).first()).toBeVisible();
    await expect(cat.locator("li", { hasText: "Inkling 2 Mini 3D Coder" })).toContainText("ollama run hf.co/ccore/Inkling-2-Mini-3D-Coder:Q4_K_M");
  });
});

test.describe("on an iPhone Air (Safari user agent, Safari's wasm build)", () => {
  test.use({ viewport: { width: 420, height: 912 }, userAgent: IPHONE_UA, isMobile: true, hasTouch: true, deviceScaleFactor: 3 });

  test("shows phone-sized models, uploads a .gguf from the phone and runs it on the compat build", async ({ page }) => {
    const errors = await prepare(page);
    await underProductionCsp(page);
    await likeIphoneSafari(page);
    const wasm: string[] = []; page.on("request", (r) => { if (r.url().endsWith(".wasm")) wasm.push(new URL(r.url()).pathname); });
    await openModels(page);
    const card = page.getByTestId("gguf-card");
    await expect(card).toContainText("phone / tablet");
    await expect(card).toContainText("compat");
    await expect(page.getByTestId("gguf-phone-tip")).toContainText("Add to Home Screen");

    // "Fits this device" (the default filter) shows the small models and hides the 8–9B ones
    const cat = page.getByTestId("gguf-catalogue");
    for (const n of ["LFM3 1.7B", "LFM3 1.7B Uncensored", "LFM3 1.7B Coder", "MiniCPM5 2B Heretic Abliterated"]) await expect(cat.locator("li", { hasText: n }).first()).toContainText("runs here");
    await expect(cat.locator("li", { hasText: "Nanbeige4.3 3B Uncensored" })).toContainText("may run");
    await expect(cat.locator("li", { hasText: "Ornith 1.5 9B" })).toHaveCount(0);
    await card.getByRole("tab", { name: "All" }).click();
    await expect(cat.locator("li", { hasText: "Ornith 1.5 9B Uncensored" })).toContainText("run natively");

    // the upload control has no `accept` filter (iOS would grey out .gguf files)
    expect(await page.getByTestId("gguf-file-input").getAttribute("accept")).toBeNull();
    await uploadAndRun(page);
    expect(wasm.some((p) => /wllama-.*\.wasm$/.test(p))).toBe(true);
    // the compat build (≈17.6 MB) — not the JSPI build — was the one used
    const sizes = await page.evaluate(async (urls) => Promise.all(urls.map(async (u) => (await fetch(u, { method: "HEAD" })).headers.get("content-length"))), wasm.filter((p) => p.includes("wllama")));
    expect(sizes.map(Number)).toContain(17641894);
    // nothing on the page is wider than the phone
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(420);
    noErrors(errors);
  });

  test("the home-screen app manifest and icon are served", async ({ page }) => {
    await page.goto("/");
    const href = await page.locator('link[rel="manifest"]').getAttribute("href");
    const m = await (await page.request.get(href!)).json();
    expect(m).toMatchObject({ display: "standalone", start_url: "/", name: "OmniForge RE" });
    for (const i of m.icons) expect((await page.request.get(i.src)).headers()["content-type"]).toContain("image/png");
    expect((await page.request.get((await page.locator('link[rel="apple-touch-icon"]').getAttribute("href"))!)).status()).toBe(200);
  });
});
