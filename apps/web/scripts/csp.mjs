/** The production Content-Security-Policy (Vercel config.json and the e2e tests that must run under it). */
export const CSP = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; worker-src 'self' blob:; frame-src 'self' blob: https://*.codesandbox.io; connect-src 'self' https: wss: http://127.0.0.1:* http://localhost:* ws://127.0.0.1:* ws://localhost:*; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";

/**
 * The policy for /preview-frame.html ONLY: the runner that shows AI-generated pages. Generated apps and games need inline
 * scripts, which the app's own CSP rightly forbids (and srcdoc / blob: frames inherit the app's CSP), so they run here:
 *   - `sandbox` without allow-same-origin gives the page an opaque origin even when opened in its own tab, so generated
 *     code can never read the app's storage, cookies or API keys; it can only postMessage;
 *   - it may load scripts/styles/images from https: CDNs and data:/blob:, cannot frame anything or submit forms;
 *   - only the app itself may frame it.
 */
export const PREVIEW_CSP = "sandbox allow-scripts allow-modals allow-pointer-lock allow-forms allow-popups; default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' data: blob: https:; style-src 'unsafe-inline' data: https:; img-src data: blob: https:; font-src data: https:; media-src data: blob: https:; connect-src https:; worker-src blob: data:; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";
export const PREVIEW_PATH = "/preview-frame.html";

/**
 * launch-frame.html, where launched programs and games run. Opaque origin like the preview, and stricter: no network at all. The app downloads
 * and checks the engines, then posts the bytes in; the engines compile WebAssembly and build their own scripts, so eval and blob: are needed.
 */
export const LAUNCH_POLICY = "sandbox allow-scripts allow-modals allow-pointer-lock; default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; worker-src blob: data:; connect-src blob: data:; style-src 'unsafe-inline' blob:; img-src blob: data:; media-src blob: data:; font-src blob: data:; frame-src 'none'; object-src 'none'; base-uri https://launch.invalid; form-action 'none'";
export const LAUNCH_CSP = `${LAUNCH_POLICY}; frame-ancestors 'self'`;
export const LAUNCH_PATH = "/launch-frame.html";
