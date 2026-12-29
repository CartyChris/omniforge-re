import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";
import path from "node:path";
import fs from "node:fs";
import { ASSET_FILES, assembleAssets } from "../../packages/structure/assets.mjs";
import { runtimeAssets } from "./scripts/runtime-assets.mjs";
import { CSP, LAUNCH_CSP, LAUNCH_PATH, PREVIEW_CSP, PREVIEW_PATH } from "./scripts/csp.mjs";
import { packDist } from "./scripts/one-file.mjs";
import { buildPortable } from "../../scripts/build-artifact.mjs";

/**
 * `OMNIFORGE_PREVIEW_CSP=1 vite preview` sends the production Content-Security-Policy as a real response header (the policy
 * vercel.json applies). Used by e2e checks that cannot inject the policy through request interception — e.g. a WebSocket to the
 * desktop engine on loopback, which Chromium only allows from a document actually served from a loopback address.
 */
function productionCspPreview(): Plugin {
  return {
    name: "omniforge-production-csp-preview",
    configurePreviewServer(server) {
      if (process.env.OMNIFORGE_PREVIEW_CSP !== "1") return;
      server.middlewares.use((req, res, next) => { res.setHeader("content-security-policy", (req.url ?? "").split("?")[0] === PREVIEW_PATH ? PREVIEW_CSP : CSP); next(); });
    },
  };
}
/** The page launched programs run in always gets its own policy, in development too: that is what keeps a program off the network. */
function launchFramePolicy(): Plugin {
  const use = (server: { middlewares: { use(fn: (req: { url?: string }, res: { setHeader(k: string, v: string): void }, next: () => void) => void): unknown } }) => { server.middlewares.use((req, res, next) => { if ((req.url ?? "").split("?")[0] === LAUNCH_PATH) res.setHeader("content-security-policy", LAUNCH_CSP); next(); }); };
  return { name: "omniforge-launch-frame-policy", configureServer: use, configurePreviewServer: use };
}

/** Serves (dev) and emits (build) the tree-sitter runtime + grammars under /tree-sitter/, fetched by the analysis worker only when a repo has Python/Go/Java/Rust/C# source. */
function treeSitterAssets(): Plugin {
  return {
    name: "omniforge-tree-sitter-assets",
    configureServer(server) {
      server.middlewares.use("/tree-sitter", (req, res, next) => {
        const name = decodeURIComponent((req.url ?? "").split("?")[0]!.replace(/^\//, ""));
        if (!ASSET_FILES.includes(name)) return next();
        res.setHeader("content-type", "application/wasm"); res.setHeader("cache-control", "no-cache");
        fs.createReadStream(path.join(assembleAssets(path.resolve(__dirname, "../../packages/structure")), name)).pipe(res);
      });
    },
    generateBundle() {
      const dir = assembleAssets(path.resolve(__dirname, "../../packages/structure"));
      for (const name of ASSET_FILES) this.emitFile({ type: "asset", fileName: `tree-sitter/${name}`, source: fs.readFileSync(path.join(dir, name)) });
    },
  };
}

/** Serves (dev) and emits (build) the Code Runners' engines (Pyodide, esbuild-wasm, sql.js, wasmoon) under /runtimes/<engine>/<version>/ — see scripts/runtime-assets.mjs. */
const RUNTIMES = runtimeAssets();
/** The release version, from the desktop app's config (the one the release workflow publishes); shown in Settings and compared with GitHub's latest release. */
const APP_VERSION = (JSON.parse(fs.readFileSync(path.resolve(__dirname, "../desktop/src-tauri/tauri.conf.json"), "utf8")) as { version: string }).version;
function codeRunnerAssets(): Plugin {
  return {
    name: "omniforge-runtime-assets",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = decodeURIComponent((req.url ?? "").split("?")[0]!).replace(/^\//, "");
        const f = RUNTIMES.files.find((x) => x.url === url); if (!f) return next();
        res.setHeader("content-type", f.type); res.setHeader("cache-control", "no-cache");
        fs.createReadStream(f.from).pipe(res);
      });
    },
    generateBundle() { for (const f of RUNTIMES.files) this.emitFile({ type: "asset", fileName: f.url, source: fs.readFileSync(f.from) }); },
  };
}

/**
 * Serves (dev) and emits (build) /portable.html: the Claude artifact as one standalone file that runs from disk or any web server with
 * the user's own model keys (scripts/build-artifact.mjs). Settings links to it as a download; Vercel sends it as an attachment.
 */
function portableSingleFile(): Plugin {
  return {
    name: "omniforge-portable-single-file",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if ((req.url ?? "").split("?")[0] !== "/portable.html") return next();
        buildPortable().then((html) => { res.setHeader("content-type", "text/html; charset=utf-8"); res.setHeader("cache-control", "no-cache"); res.end(html); }, next);
      });
    },
    async generateBundle() { this.emitFile({ type: "asset", fileName: "portable.html", source: await buildPortable() }); },
  };
}

/**
 * Writes /omniforge-full.html: this whole build as one file (scripts/one-file.mjs). It reads the finished folder, so it runs after
 * everything is written, public files included. The Mac app is the web app already and does not carry a second copy.
 */
function oneFileEdition(): Plugin {
  let dir = "";
  return {
    name: "omniforge-one-file",
    apply: "build",
    enforce: "post",
    writeBundle: { order: "post", handler(o) { dir = o.dir ?? ""; } }, // not reached when the build failed
    closeBundle: {
      order: "post", sequential: true,
      handler() {
        if (!dir || process.env.TAURI_ENV_PLATFORM) return;
        packDist(dir, { version: APP_VERSION, frames: { "preview-frame.html": PREVIEW_CSP, "launch-frame.html": LAUNCH_CSP }, log: (m) => console.log(`one-file: ${m}`) });
      },
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwind(), treeSitterAssets(), codeRunnerAssets(), productionCspPreview(), launchFramePolicy(), portableSingleFile(), oneFileEdition()],
  define: { __RUNTIME_VERSIONS__: JSON.stringify(RUNTIMES.versions), __APP_VERSION__: JSON.stringify(APP_VERSION) },
  resolve: { alias: { "@codesandbox/nodebox": path.resolve(__dirname, "src/lib/nodebox-stub.ts"), "@": path.resolve(__dirname, "src") } }, // Nodebox: licence forbids our use; see nodebox-stub.ts
  server: { host: "0.0.0.0", port: 5173, strictPort: true, allowedHosts: ["workspace-ijwhnkin.v0.build"], proxy: { "/api": { target: "http://127.0.0.1:8787", changeOrigin: false } } },
  preview: { port: 5173, strictPort: true, proxy: { "/api": { target: "http://127.0.0.1:8787", changeOrigin: false } } },
  build: {
    target: "es2022",
    sourcemap: false,
    chunkSizeWarningLimit: 1500,
    rollupOptions: {
      output: {
        // Function form on purpose: the object form also pulls each listed package's shared deps (react/jsx-runtime,
        // Vite's preload helper) into that chunk, so the entry statically imported monaco + flow and index.html
        // modulepreloaded ~3.9 MB of editor/graph code before the Dashboard could render.
        manualChunks(id) {
          if (id.includes("vite/preload-helper") || id.includes("commonjsHelpers")) return "react"; // tiny, needed at startup
          if (!id.includes("node_modules")) return;
          if (/node_modules\/(react|react-dom|react-router|scheduler)\//.test(id)) return "react";
          if (/node_modules\/(@xyflow|@dagrejs)\//.test(id)) return "flow";
          if (/node_modules\/(monaco-editor|@monaco-editor)\//.test(id)) return "monaco";
          if (/node_modules\/@codesandbox\/sandpack-react\//.test(id)) return "sandpack";
        },
      },
    },
  },
  // one file per worker: the one-file edition has no addresses a worker could import further chunks from
  worker: { format: "es", rollupOptions: { output: { inlineDynamicImports: true } } },
  // unkernel loads unkernel.wasm (and its GL/Vulkan renderers) from next to its entry; Vite before 8 would pre-bundle the entry away from them
  optimizeDeps: { exclude: ["unkernel"] },
});
