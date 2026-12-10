import path from "node:path";
import { defineConfig } from "vitest/config";

/** Unit tests for the web app's pure logic (themes, contrast, backgrounds). Browser behaviour is covered by Playwright in e2e/. */
export default defineConfig({
  resolve: { alias: { "@": path.resolve(__dirname, "src") } },
  test: { include: ["src/**/*.test.ts"], environment: "node" },
});
