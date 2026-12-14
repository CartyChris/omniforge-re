/**
 * The capability vocabulary of the Frankenstein builder: what a part of an app needs from the platform it runs on, and where each
 * capability is available. Support levels are deliberately conservative ("partial" whenever availability depends on version, OS or
 * a flag) and every entry carries a note saying why. They describe the web platform as of late 2026 and are data, not claims about
 * any one device: the builder shows the note next to every verdict.
 */

export type TargetId = "chromium" | "safari" | "firefox" | "android-chrome" | "ios-safari" | "single-file" | "desktop-native" | "node-server";
export const TARGETS: { id: TargetId; label: string; hint: string }[] = [
  { id: "chromium", label: "Chrome / Edge (desktop)", hint: "Chromium browsers on Windows, macOS, Linux" },
  { id: "safari", label: "Safari (macOS)", hint: "WebKit on the Mac" },
  { id: "firefox", label: "Firefox (desktop)", hint: "Gecko on Windows, macOS, Linux" },
  { id: "android-chrome", label: "Android (Chrome)", hint: "Chromium on Android phones and tablets" },
  { id: "ios-safari", label: "iPhone / iPad", hint: "every iOS browser uses WebKit" },
  { id: "single-file", label: "Single HTML file", hint: "one self-contained page, opened from disk or any host; no server of its own" },
  { id: "desktop-native", label: "Desktop app + native helper", hint: "a desktop shell (e.g. Tauri/Electron) with a native process for hardware, files and the LAN" },
  { id: "node-server", label: "Server (Node/Bun)", hint: "backend code: no screen, full network, files and databases" },
];
export const TARGET_IDS = TARGETS.map((t) => t.id);

export type Support = "yes" | "partial" | "no";
export type CapabilityId =
  | "dom-ui" | "webgl" | "webgpu" | "wasm" | "service-worker" | "indexeddb" | "notifications" | "camera" | "microphone" | "geolocation"
  | "webusb" | "webserial" | "webhid" | "webbluetooth" | "webnfc" | "midi" | "gamepad" | "file-system-access" | "payments" | "screen-capture"
  | "websocket" | "http-api" | "server-runtime" | "database" | "auth" | "background-jobs" | "lan-discovery" | "raw-sockets"
  | "native-usb" | "native-serial" | "display-output" | "local-files" | "on-device-ai";

type Row = Record<TargetId, Support>;
const r = (chromium: Support, safari: Support, firefox: Support, androidChrome: Support, iosSafari: Support, singleFile: Support, desktop: Support, node: Support): Row =>
  ({ chromium, safari, firefox, "android-chrome": androidChrome, "ios-safari": iosSafari, "single-file": singleFile, "desktop-native": desktop, "node-server": node });

export interface CapabilityDef { id: CapabilityId; label: string; group: "ui" | "browser API" | "hardware" | "network" | "backend" | "ai"; support: Row; note: string; /** a way to get it where it is missing */ adapter?: string }

export const CAPABILITIES: CapabilityDef[] = [
  { id: "dom-ui", label: "Screen UI (HTML/CSS)", group: "ui", support: r("yes", "yes", "yes", "yes", "yes", "yes", "yes", "no"), note: "Any browser or webview; a server has no screen.", adapter: "Serve the UI from the server to a browser." },
  { id: "webgl", label: "WebGL", group: "ui", support: r("yes", "yes", "yes", "yes", "yes", "yes", "yes", "no"), note: "WebGL 2 is in every current browser engine." },
  { id: "webgpu", label: "WebGPU", group: "ui", support: r("yes", "partial", "partial", "partial", "partial", "yes", "partial", "partial"), note: "Shipped in Chromium; Safari from version 26; Firefox on Windows first, other platforms later; Android needs a recent GPU and Chrome. Desktop webviews follow their engine; servers need a native binding (e.g. Dawn).", adapter: "Fall back to WebGL 2 (or CPU/WASM for compute)." },
  { id: "wasm", label: "WebAssembly", group: "browser API", support: r("yes", "yes", "yes", "yes", "yes", "yes", "yes", "yes"), note: "Everywhere; a single file must inline the module (base64)." },
  { id: "service-worker", label: "Offline (service worker)", group: "browser API", support: r("yes", "yes", "yes", "yes", "yes", "no", "partial", "no"), note: "Needs a secure origin served over HTTP(S): a file opened from disk cannot register one; desktop webviews vary.", adapter: "Ship the app as a desktop or installed web app, or cache in IndexedDB." },
  { id: "indexeddb", label: "Local database (IndexedDB)", group: "browser API", support: r("yes", "yes", "yes", "yes", "partial", "partial", "yes", "no"), note: "iOS may evict storage of sites not added to the Home Screen; a page from file:// gets an origin some browsers isolate or clear.", adapter: "Offer export/import, or sync to a server." },
  { id: "notifications", label: "Notifications", group: "browser API", support: r("yes", "yes", "yes", "yes", "partial", "no", "yes", "no"), note: "iOS only for web apps added to the Home Screen; a file:// page cannot ask.", adapter: "Use the desktop shell's native notifications." },
  { id: "camera", label: "Camera", group: "hardware", support: r("yes", "yes", "yes", "yes", "yes", "partial", "yes", "no"), note: "getUserMedia needs a secure context and a permission prompt; file:// pages are not secure contexts in every browser." },
  { id: "microphone", label: "Microphone", group: "hardware", support: r("yes", "yes", "yes", "yes", "yes", "partial", "yes", "no"), note: "Same rules as the camera." },
  { id: "geolocation", label: "Location", group: "browser API", support: r("yes", "yes", "yes", "yes", "yes", "partial", "yes", "no"), note: "Needs a secure context and permission." },
  { id: "webusb", label: "USB devices (WebUSB)", group: "hardware", support: r("yes", "no", "no", "yes", "no", "partial", "no", "no"), note: "Chromium only (desktop and Android); WebKit and Gecko decline to ship it. A single file works only when opened in Chromium over HTTPS or localhost. Desktop webviews on macOS (WebKit) lack it.", adapter: "Talk USB from a native helper (libusb / OS APIs) in a desktop app or a local server." },
  { id: "webserial", label: "Serial ports (Web Serial)", group: "hardware", support: r("yes", "no", "no", "partial", "no", "partial", "no", "no"), note: "Chromium on desktop; Android only in recent Chrome versions and for some adapters. Not in WebKit or Gecko.", adapter: "Use a native serial library in a desktop helper or local server." },
  { id: "webhid", label: "HID devices (WebHID)", group: "hardware", support: r("yes", "no", "no", "no", "no", "partial", "no", "no"), note: "Chromium on desktop only.", adapter: "Use a native HID library (hidapi) in a desktop helper." },
  { id: "webbluetooth", label: "Bluetooth LE (Web Bluetooth)", group: "hardware", support: r("yes", "no", "no", "yes", "no", "partial", "no", "no"), note: "Chromium on desktop and Android; not in WebKit or Gecko.", adapter: "Use the OS Bluetooth stack from a native helper." },
  { id: "webnfc", label: "NFC (Web NFC)", group: "hardware", support: r("no", "no", "no", "yes", "no", "partial", "no", "no"), note: "Chrome on Android only.", adapter: "A native mobile app." },
  { id: "midi", label: "MIDI (Web MIDI)", group: "hardware", support: r("yes", "no", "yes", "yes", "no", "partial", "partial", "no"), note: "Chromium and Firefox; not in WebKit.", adapter: "A native MIDI library in the helper." },
  { id: "gamepad", label: "Game controllers", group: "hardware", support: r("yes", "yes", "yes", "yes", "yes", "yes", "yes", "no"), note: "Gamepad API is widely available." },
  { id: "file-system-access", label: "Open/save real files and folders", group: "browser API", support: r("yes", "no", "no", "no", "no", "partial", "yes", "yes"), note: "showOpenFilePicker/showDirectoryPicker are Chromium desktop only; others can only upload/download (and use the private OPFS).", adapter: "Fall back to <input type=file> and downloads, or use the native helper." },
  { id: "payments", label: "Payment Request", group: "browser API", support: r("yes", "yes", "no", "yes", "yes", "partial", "partial", "no"), note: "Chromium and WebKit; not Firefox. Real payments also need a server and a provider account.", adapter: "Redirect to the payment provider's hosted checkout." },
  { id: "screen-capture", label: "Screen capture", group: "browser API", support: r("yes", "yes", "yes", "no", "no", "partial", "yes", "no"), note: "getDisplayMedia on desktop browsers only." },
  { id: "websocket", label: "Live connection (WebSocket)", group: "network", support: r("yes", "yes", "yes", "yes", "yes", "partial", "yes", "yes"), note: "Everywhere as a client; the other end still needs a server, and a file:// page meets CORS and mixed-content rules." },
  { id: "http-api", label: "Calls an HTTP API", group: "network", support: r("yes", "yes", "yes", "yes", "yes", "partial", "yes", "yes"), note: "Browsers only reach APIs that allow their origin (CORS); a single file has no backend to proxy through.", adapter: "Proxy through a small server or the desktop helper." },
  { id: "server-runtime", label: "Runs server code", group: "backend", support: r("no", "no", "no", "no", "no", "no", "yes", "yes"), note: "Pages cannot run a server; a desktop helper or a real server can.", adapter: "Move this part to a server (or serverless function) and call it over HTTP." },
  { id: "database", label: "Shared database", group: "backend", support: r("no", "no", "no", "no", "no", "no", "yes", "yes"), note: "Data shared between users needs a server-side store; browsers only have per-device storage.", adapter: "Use a hosted database behind an API, or keep data per device." },
  { id: "auth", label: "User accounts / sign-in", group: "backend", support: r("partial", "partial", "partial", "partial", "partial", "no", "partial", "yes"), note: "Browsers can run the sign-in UI (and passkeys), but accounts and sessions need a server or an identity provider.", adapter: "Use a hosted identity provider (OIDC) with a small backend." },
  { id: "background-jobs", label: "Background / scheduled work", group: "backend", support: r("partial", "partial", "partial", "partial", "no", "no", "yes", "yes"), note: "Pages only run while open (service workers get short wake-ups); iOS suspends them.", adapter: "Run the job on a server or in the desktop helper." },
  { id: "lan-discovery", label: "Find devices on the local network", group: "network", support: r("no", "no", "no", "no", "no", "no", "yes", "yes"), note: "Browsers cannot send SSDP/mDNS or scan the LAN.", adapter: "Discover from the desktop helper or a local server and expose the results over HTTP." },
  { id: "raw-sockets", label: "Raw TCP/UDP sockets", group: "network", support: r("no", "no", "no", "no", "no", "no", "yes", "yes"), note: "Not available to web pages (Direct Sockets is limited to isolated web apps).", adapter: "Bridge through a WebSocket to a helper that opens the socket." },
  { id: "native-usb", label: "Native USB access", group: "hardware", support: r("no", "no", "no", "no", "no", "no", "yes", "yes"), note: "OS-level USB (libusb, IOKit, sysfs): only native code.", adapter: "WebUSB covers many devices in Chromium; otherwise a native helper." },
  { id: "native-serial", label: "Native serial access", group: "hardware", support: r("no", "no", "no", "no", "no", "no", "yes", "yes"), note: "OS serial ports from native code.", adapter: "Web Serial in Chromium desktop." },
  { id: "display-output", label: "Drives an external display / TV", group: "hardware", support: r("partial", "partial", "partial", "partial", "partial", "partial", "yes", "no"), note: "Pages can go fullscreen and use the Presentation/Window Management APIs in Chromium; casting and multi-screen placement need native code.", adapter: "Use the desktop shell's window placement or a cast receiver app." },
  { id: "local-files", label: "Reads the user's disk freely", group: "backend", support: r("no", "no", "no", "no", "no", "no", "yes", "yes"), note: "Pages only see files the user picks.", adapter: "Ask the user to pick files or folders." },
  { id: "on-device-ai", label: "On-device AI model", group: "ai", support: r("yes", "partial", "partial", "partial", "partial", "partial", "yes", "yes"), note: "Fast in-browser models need WebGPU (see WebGPU) and several GB of memory; WASM/CPU works everywhere but slowly. Desktop and servers can run native runtimes (llama.cpp, Ollama).", adapter: "Use a smaller quantised model, WASM, or a remote model API." },
];
export const capability = (id: CapabilityId) => CAPABILITIES.find((c) => c.id === id)!;

/** Keyword rules: text describing a part → the capabilities it implies. Ordered; each rule may add several. */
/** In `caps`, an inner array means any one of those will do (WebUSB in a browser or native USB in a helper). */
export const NEED_RULES: { re: RegExp; caps: (CapabilityId | CapabilityId[])[]; why: string }[] = [
  { re: /\bwebgpu\b|\bwgsl\b/i, caps: ["webgpu"], why: "mentions WebGPU" },
  { re: /\bwebgl\b|three\.?js|\b3d\b|babylon|shader/i, caps: ["webgl"], why: "3D graphics" },
  { re: /\bwasm\b|webassembly|emscripten|wasm-bindgen|\brust\b.*\bweb\b|\bzig\b/i, caps: ["wasm"], why: "WebAssembly" },
  { re: /offline|service ?worker|\bpwa\b|installable/i, caps: ["service-worker"], why: "works offline / installable" },
  { re: /\bnotif(y|ication)|push message/i, caps: ["notifications"], why: "notifications" },
  { re: /camera|webcam|photo capture|scan (a )?(qr|barcode)|qr ?code scan|video call/i, caps: ["camera"], why: "uses the camera" },
  { re: /microphone|\bmic\b|voice|speech|dictat|record audio|video call/i, caps: ["microphone"], why: "uses the microphone" },
  { re: /geoloc|\bgps\b|near me|location[- ]based|map of (your|my) location/i, caps: ["geolocation"], why: "uses location" },
  { re: /webusb|\busb\b/i, caps: [["webusb", "native-usb"]], why: "talks to USB devices" },
  { re: /serial port|web ?serial|\buart\b|arduino|esp32|microcontroller|firmware flash/i, caps: [["webserial", "native-serial"]], why: "talks over a serial port" },
  { re: /webhid|\bhid\b|stream deck|macro pad/i, caps: [["webhid", "native-usb"]], why: "talks to HID devices" },
  { re: /bluetooth|\bble\b|heart[- ]rate (strap|monitor)/i, caps: ["webbluetooth"], why: "Bluetooth" },
  { re: /\bnfc\b/i, caps: ["webnfc"], why: "NFC" },
  { re: /\bmidi\b|synth(esizer)? (keyboard|controller)/i, caps: ["midi"], why: "MIDI" },
  { re: /gamepad|game ?controller|joystick/i, caps: ["gamepad"], why: "game controllers" },
  { re: /open (a )?folder|save to disk|file system access|edit local files/i, caps: ["file-system-access"], why: "opens/saves real files" },
  { re: /checkout|payment|\bpay\b|stripe|subscription|billing/i, caps: ["payments", "server-runtime"], why: "takes payments" },
  { re: /screen ?(share|capture|record)/i, caps: ["screen-capture"], why: "screen capture" },
  { re: /websocket|real[- ]?time|live (chat|updates|feed|collaborat)|multiplayer|presence/i, caps: ["websocket"], why: "live updates" },
  { re: /\bapi\b|fetch(es)? data|graphql|\brest\b|endpoint/i, caps: ["http-api"], why: "calls an API" },
  { re: /log ?in|sign ?(in|up)|\baccounts?\b|\bauth|oauth|password|passkey/i, caps: ["auth"], why: "user accounts" },
  { re: /database|\bsql\b|postgres|mysql|mongo|supabase|firebase|shared (data|list)|leaderboard|comments/i, caps: ["database"], why: "shared data" },
  { re: /cron|schedul|background job|queue|send (an )?e-?mail|newsletter/i, caps: ["background-jobs"], why: "background work" },
  { re: /\bssdp\b|\bmdns\b|bonjour|upnp|dlna|chromecast|airplay|discover devices|local network|\blan\b/i, caps: ["lan-discovery"], why: "local network discovery" },
  { re: /\btcp\b|\budp\b|raw socket|\bmqtt\b|modbus/i, caps: ["raw-sockets"], why: "raw sockets" },
  { re: /\bhdmi\b|\btv\b|second screen|external display|projector|cast to/i, caps: ["display-output"], why: "drives a display" },
  { re: /on-?device (ai|model|llm)|webllm|local (llm|model)|run (a|the) model in the browser|gguf|ollama|llama\.cpp/i, caps: ["on-device-ai"], why: "on-device AI" },
  { re: /server[- ]side|backend|\bssr\b|serverless|api route/i, caps: ["server-runtime"], why: "server code" },
];

/** One requirement: any of these capabilities satisfies it. */
export interface Need { anyOf: CapabilityId[]; why: string }
export const needKey = (n: Need) => [...n.anyOf].sort().join("|");

/** Capabilities implied by a free-text description, each with the reason. */
export function needsFromText(text: string): Need[] {
  const out = new Map<string, Need>();
  for (const rule of NEED_RULES) if (rule.re.test(text)) for (const c of rule.caps) { const n = { anyOf: Array.isArray(c) ? c : [c], why: rule.why }; if (!out.has(needKey(n))) out.set(needKey(n), n); }
  return [...out.values()];
}

const RANK: Record<Support, number> = { no: 0, partial: 1, yes: 2 };
/** How well a target meets one need: the best of its alternatives. */
export function supportFor(n: Need, t: TargetId): { level: Support; via: CapabilityId } {
  let best = n.anyOf[0]!; for (const c of n.anyOf) if (RANK[capability(c).support[t]] > RANK[capability(best).support[t]]) best = c;
  return { level: capability(best).support[t], via: best };
}
export const worst = (a: Support, b: Support): Support => (RANK[a] <= RANK[b] ? a : b);
