import fs from "node:fs";
import { expect, test } from "@playwright/test";
import { BACKGROUNDS } from "../src/lib/backgrounds";
import { bgFrames, bgRendererOf, bgStrayPixels, chooseBackground, noErrors, prepare, watchCsp } from "./helpers";

/**
 * The WebGPU path of the 3D backgrounds. Headless Chromium has no WebGPU adapter by default (backgrounds.spec.ts then sees WebGL);
 * these flags give it SwiftShader's software adapter. Any renderer is accepted (a machine without Vulkan falls back), but every
 * background must start, animate, draw only mixtures of bg and its palette, report what it runs on, and log no error or CSP violation.
 */
const executablePath = process.env.CHROME_PATH ?? (fs.existsSync("/opt/pw-browsers/chromium") ? "/opt/pw-browsers/chromium" : undefined);
test.use({ launchOptions: { executablePath, args: ["--no-sandbox", "--enable-unsafe-webgpu", "--enable-features=Vulkan", "--use-vulkan=swiftshader", "--use-webgpu-adapter=swiftshader", "--use-angle=swiftshader"] } });

test("with a WebGPU adapter every 3D background starts, animates, stays in its palette and reports its renderer without errors", async ({ page }) => {
  test.setTimeout(480_000);
  const errors = await prepare(page, { bgIntensity: 100 }); const csp = await watchCsp(page);
  const seen: string[] = []; const stray: string[] = []; const blank: string[] = [];
  const labels = BACKGROUNDS.filter((b) => b.three).map((b) => b.label);
  expect(labels.length).toBeGreaterThanOrEqual(15);
  for (const label of labels) {
    await chooseBackground(page, label);
    const r = await bgRendererOf(page); seen.push(`${label}:${r}`);
    if (r !== "css") {
      const f = await bgFrames(page); expect(f).toBeGreaterThan(0); await expect.poll(() => bgFrames(page)).toBeGreaterThan(f);
      const px = await bgStrayPixels(page); expect(px.n).toBeGreaterThan(1000); if (px.bad) stray.push(`${label} (${r}): ${px.bad}/${px.n}, e.g. ${px.worst}`);
      // headless Chromium with SwiftShader presents a WebGPU canvas to the page but not to screenshots, so there the capture can be
      // plain bg: say so instead of counting it as a pixel check (backgrounds.spec.ts checks every scene's pixels on WebGL)
      if (px.drawn === 0) { expect(r, `${label} on WebGL must show in the sampled strip`).toBe("webgpu"); blank.push(label); }
    }
  }
  test.info().annotations.push({ type: "renderers", description: seen.join(" ") });
  if (blank.length) test.info().annotations.push({ type: "webgpu-capture", description: `not visible to screenshots (pixel check not applicable): ${blank.join(", ")}` });
  console.log(`renderers: ${seen.join(" ")}${blank.length ? `; WebGPU canvas not captured for: ${blank.join(", ")}` : ""}`);
  expect(stray, "every background draws only mixtures of bg and its palette").toEqual([]);
  expect(await csp()).toEqual([]);
  noErrors(errors);
});
