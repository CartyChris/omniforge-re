import fs from "node:fs";
import { expect, test } from "@playwright/test";
import { bgFrames, bgRendererOf, chooseBackground, noErrors, prepare, watchCsp } from "./helpers";

/**
 * The WebGPU path of the 3D backgrounds. Headless Chromium has no WebGPU adapter by default (backgrounds.spec.ts then sees WebGL);
 * these flags give it SwiftShader's software adapter. Any renderer is accepted (a machine without Vulkan falls back), but every
 * background must start, animate, report what it runs on, and log no error or CSP violation.
 */
const executablePath = process.env.CHROME_PATH ?? (fs.existsSync("/opt/pw-browsers/chromium") ? "/opt/pw-browsers/chromium" : undefined);
test.use({ launchOptions: { executablePath, args: ["--no-sandbox", "--enable-unsafe-webgpu", "--enable-features=Vulkan", "--use-vulkan=swiftshader", "--use-webgpu-adapter=swiftshader", "--use-angle=swiftshader"] } });

test("with a WebGPU adapter every 3D background starts, animates and reports its renderer without errors", async ({ page }) => {
  test.setTimeout(300_000);
  const errors = await prepare(page, { bgIntensity: 100 }); const csp = await watchCsp(page);
  const seen: string[] = [];
  for (const label of ["Aurora", "Particles", "Starfield", "Waves", "Galaxy", "Clouds", "Beach", "Mountains", "Cyber"]) {
    await chooseBackground(page, label);
    const r = await bgRendererOf(page); seen.push(`${label}:${r}`);
    if (r !== "css") { const f = await bgFrames(page); await expect.poll(() => bgFrames(page)).toBeGreaterThan(f); }
  }
  test.info().annotations.push({ type: "renderers", description: seen.join(" ") });
  console.log(`renderers: ${seen.join(" ")}`);
  expect(await csp()).toEqual([]);
  noErrors(errors);
});
