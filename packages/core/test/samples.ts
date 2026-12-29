/**
 * Makes the files behind "Or try a sample" on the Analyze page (apps/web/public/samples). They are ours from the first byte: made-up apps
 * on .example addresses, with nothing copied from anywhere; library names appear only as empty class names, so that there is something
 * to recognise. samples.test.ts fails when a committed file is not what this makes; to write them again:
 *   UPDATE_SAMPLES=1 pnpm --filter @omniforge/core exec vitest run test/samples.test.ts
 */
import { strToU8, zipSync } from "fflate";
import { asar } from "./package-helpers";
import { arsc, axml, b64, dex, signApk, type El } from "./package-mobile-builders";

const MARK = "Sample made for OmniForge";
/** openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -days 9125 -subj "/O=OmniForge/CN=Sample made for OmniForge" (key thrown away) */
const CERT = b64("MIIByDCCAW2gAwIBAgIUHdo/sx1TTCgs4mVO5/qYGkxTAh0wCgYIKoZIzj0EAwIwODESMBAGA1UECgwJT21uaUZvcmdlMSIwIAYDVQQDDBlTYW1wbGUgbWFkZSBmb3IgT21uaUZvcmdlMCAXDTI2MTIyOTE1MjUxOFoYDzIwNTExMjIzMTUyNTE4WjA4MRIwEAYDVQQKDAlPbW5pRm9yZ2UxIjAgBgNVBAMMGVNhbXBsZSBtYWRlIGZvciBPbW5pRm9yZ2UwWTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAATitmKyyyii50RgxOUmLCkyXHchRZSusldPFrT1hGr+Qq131TQ+7DdG0esXceirxc5rTVkHJHmAaZ4LP2nIlRHso1MwUTAdBgNVHQ4EFgQUrc4zXOCYt5lK//SDOJgVBQrMmj0wHwYDVR0jBBgwFoAUrc4zXOCYt5lK//SDOJgVBQrMmj0wDwYDVR0TAQH/BAUwAwEB/zAKBggqhkjOPQQDAgNJADBGAiEAiWMipDr/GZskUzQW1kFMGivLF5PqpwoOsJ/cYzsPkk0CIQDd7gtG8M78ev9eFKvyODLPxOB++6aRx7NxewUqF9s3Dw==");
/** Stored, not compressed, and with a fixed date: the same bytes from every version of the ZIP writer, and readable in a review. */
const zip = (files: Record<string, Uint8Array | string>) => zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, typeof v === "string" ? strToU8(v) : v])), { level: 0, mtime: new Date(2026, 0, 1, 12) });

const APP = "example.pocketgarden";
export function gardenApk(o: { version?: string; code?: number; minSdk?: number; permissions?: string[]; libraries?: string[] } = {}): Uint8Array {
  const act = (name: string, attrs: Record<string, string | boolean> = {}, filters: El[] = []): El => ["activity", { "android:name": `${APP}.${name}`, ...attrs }, filters];
  const filter = (...parts: El[]): El => ["intent-filter", {}, parts], one = (tag: string, value: string): El => [tag, { "android:name": value }];
  const manifest: El = ["manifest", { package: APP, "android:versionCode": o.code ?? 12, "android:versionName": o.version ?? "1.2.0" }, [
    ["uses-sdk", { "android:minSdkVersion": o.minSdk ?? 26, "android:targetSdkVersion": 35 }],
    ...(o.permissions ?? ["INTERNET", "CAMERA", "ACCESS_COARSE_LOCATION", "POST_NOTIFICATIONS"]).map((p) => one("uses-permission", `android.permission.${p}`)),
    ["application", { "android:label": { ref: 0x7f010000 }, "android:name": `${APP}.GardenApp`, "android:allowBackup": false }, [
      act("MainActivity", { "android:exported": true }, [filter(one("action", "android.intent.action.MAIN"), one("category", "android.intent.category.LAUNCHER"))]),
      act("PlantActivity", { "android:exported": true }, [filter(one("action", "android.intent.action.VIEW"), one("category", "android.intent.category.BROWSABLE"), ["data", { "android:scheme": "pocketgarden", "android:host": "plant" }])]),
      act("SettingsActivity", { "android:exported": false }),
      ["receiver", { "android:name": `${APP}.WateringReminder`, "android:exported": false }],
    ]],
  ]];
  const strings = [["app_name", "Pocket Garden"], ["about", `${MARK}: a made-up app that reminds you to water your plants.`], ["api_base", "https://api.pocketgarden.example/v1/"], ["camera_reason", "Take a picture of a plant to find out what it is"]] as const;
  const own = ["GardenApp", "MainActivity", "PlantActivity", "SettingsActivity", "WateringReminder", "data.Plant", "data.PlantStore", "data.Schedule", "net.GardenApi", "ui.PlantCard"].map((n) => `${APP}.${n}`);
  const libraries = o.libraries ?? ["okhttp3.OkHttpClient", "okhttp3.Request", "androidx.room.RoomDatabase", "io.sentry.Sentry", "kotlin.jvm.internal.Intrinsics"];
  return signApk(zip({
    "AndroidManifest.xml": axml(manifest), "resources.arsc": arsc([{ name: "string", keys: strings.map((s) => s[0]), configs: { "": strings.map((s) => s[1]) } }], { name: APP }),
    "classes.dex": dex({ classes: [...own, ...libraries].map((name) => ({ name })), strings: ["https://api.pocketgarden.example/v1/plants", "https://api.pocketgarden.example/v1/schedule"] }),
    "assets/README.txt": `${MARK}. This app is made up and does nothing; its library classes are empty names.\n`,
  }), { 0x7109871a: CERT });
}

export function gardenHar(): Uint8Array {
  const json = "application/json", head = (h: Record<string, string>) => Object.entries(h).map(([name, value]) => ({ name, value }));
  const call = (method: string, path: string, status: number, answer: unknown, body?: unknown, n = 0) => ({
    startedDateTime: `2026-01-05T09:00:0${n}.000Z`, time: 42,
    request: { method, url: `https://api.pocketgarden.example/v1${path}`, httpVersion: "HTTP/2", headers: head({ accept: json, authorization: "Bearer sample-not-a-real-token" }), queryString: [...new URL(`https://x.example${path}`).searchParams].map(([name, value]) => ({ name, value })), cookies: [], headersSize: -1, bodySize: -1, ...(body ? { postData: { mimeType: json, text: JSON.stringify(body) } } : {}) },
    response: { status, statusText: "", httpVersion: "HTTP/2", headers: head({ "content-type": json }), cookies: [], content: { size: 0, mimeType: json, text: JSON.stringify(answer) }, redirectURL: "", headersSize: -1, bodySize: -1 }, cache: {}, timings: { send: 1, wait: 40, receive: 1 },
  });
  const plant = (id: number, name: string, litres: number) => ({ id, name, room: "kitchen", litres, lastWatered: "2026-01-02T08:30:00Z", tags: ["indoor"] });
  return strToU8(JSON.stringify({ log: { version: "1.2", creator: { name: MARK, version: "1.0" }, comment: `${MARK}: traffic of a made-up plant service`, entries: [
    call("GET", "/plants?room=kitchen&page=1", 200, { page: 1, total: 2, plants: [plant(101, "Basil", 0.2), plant(102, "Mint", 0.3)] }, undefined, 1),
    call("GET", "/plants/101", 200, plant(101, "Basil", 0.2), undefined, 2), call("GET", "/plants/102", 200, plant(102, "Mint", 0.3), undefined, 3),
    call("POST", "/plants", 201, plant(103, "Fern", 0.5), { name: "Fern", room: "hall", litres: 0.5 }, 4),
    call("PATCH", "/plants/103", 200, plant(103, "Fern", 0.6), { litres: 0.6 }, 5), call("GET", "/schedule", 200, { days: [{ date: "2026-01-06", plantIds: [101, 103] }] }, undefined, 6),
    call("DELETE", "/plants/102", 404, { error: "not_found", message: "No such plant" }, undefined, 7),
  ] } }, null, 1));
}

/** One page of Helvetica text; every line is [size, text]. */
export function requirementsPdf(): Uint8Array {
  const lines: [number, string][] = [
    [20, "Pocket Garden: requirements"], [10, `${MARK}. The product described here is made up.`],
    [15, "1. Plants"], [11, "REQ-1 The app must let people add a plant with a name, a room and a picture."], [11, "REQ-2 The app must show the plants that need water today first."], [11, "REQ-3 The app should suggest how much water a plant needs."],
    [15, "2. Reminders"], [11, "REQ-4 The app must send one reminder a day at a time the person chooses."], [11, "REQ-5 Reminders must stop when a plant is marked as watered."], [11, "As a frequent traveller, I want to share my plants with a neighbour so that they are watered while I am away."],
    [15, "3. Quality"], [11, "REQ-6 The plant list must open in under two seconds on a five-year-old phone."], [11, "REQ-7 Every control must have a label that a screen reader can say."],
  ];
  let y = 800, last = 0; let text = "BT\n"; for (const [size, s] of lines) { y -= size >= 15 ? 34 : last >= 15 ? 24 : 20; last = size; text += `/${size >= 15 ? "B" : "F"} ${size} Tf 1 0 0 1 56 ${y} Tm (${s.replace(/[\\()]/g, "\\$&")}) Tj\n`; } text += "ET\n";
  const font = (name: string) => `<</Type/Font/Subtype/Type1/BaseFont/${name}/Encoding/WinAnsiEncoding>>`;
  const objects = ["<</Type/Catalog/Pages 2 0 R>>", "<</Type/Pages/Kids[3 0 R]/Count 1>>", "<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Contents 4 0 R/Resources<</Font<</F 5 0 R/B 6 0 R>>>>>>", `<</Length ${text.length}>>\nstream\n${text}endstream`, font("Helvetica"), font("Helvetica-Bold"), `<</Title(Pocket Garden: requirements)/Author(${MARK})>>`];
  let out = "%PDF-1.4\n"; const at = objects.map((o, i) => { const here = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return here; }); const xref = out.length;
  return strToU8(`${out}xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map((a) => `${String(a).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<</Size ${objects.length + 1}/Root 1 0 R/Info 7 0 R>>\nstartxref\n${xref}\n%%EOF\n`);
}

export const wateringScript = (): Uint8Array => strToU8(`/*! ${MARK}: a made-up script, minified by hand */
!function(e,t){"use strict";var n="https://api.pocketgarden.example/v1",r={basil:.2,mint:.3,fern:.5},o=864e5;function a(e,t){return Math.max(0,Math.round((t-new Date(e.lastWatered))/o))}function i(e,t){var n=r[e.name.toLowerCase()]||.25;return Math.round(n*(t>24?1.5:1)*100)/100}function u(e,t){return e.filter(function(e){return a(e,t)>=(e.every||3)}).sort(function(e,n){return a(n,t)-a(e,t)})}function c(e){return fetch(n+"/plants?room="+encodeURIComponent(e)).then(function(e){if(!e.ok)throw new Error("HTTP "+e.status);return e.json()})}function l(e,t){return fetch(n+"/plants/"+e+"/water",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({litres:t})})}function s(e,t){var n=document.createElement("li");n.textContent=e.name+": "+i(e,t)+" l";var r=document.createElement("button");return r.textContent="Watered",r.addEventListener("click",function(){l(e.id,i(e,t)).then(function(){n.remove()})}),n.appendChild(r),n}e.PocketGarden={daysDry:a,litresFor:i,thirsty:u,render:function(e,t,n){return c(t).then(function(t){u(t.plants,new Date).forEach(function(t){e.appendChild(s(t,n))})})}}}(window);
`);

export function recipeBox(): Uint8Array {
  return zip({
    "recipe-box/README.txt": `${MARK}. A made-up desktop app; the program itself is not in here.\n`, "recipe-box/version": "33.2.0\n",
    "recipe-box/resources/app-update.yml": "provider: generic\nurl: https://updates.recipebox.example/stable\n",
    "recipe-box/resources/app.asar": asar({
      "package.json": JSON.stringify({ name: "recipe-box", productName: "Recipe Box", version: "2.4.1", description: `${MARK}: keeps recipes and scales them`, main: "main.js", dependencies: { "recipe-units": "^1.0.0" } }, null, 2),
      "main.js": `// ${MARK}\nconst { app, BrowserWindow, ipcMain, shell } = require("electron");\nconst path = require("node:path");\nfunction open() {\n  const win = new BrowserWindow({ width: 900, height: 700, webPreferences: { preload: path.join(__dirname, "preload.js"), nodeIntegration: true, contextIsolation: true } });\n  win.loadFile("index.html");\n}\nipcMain.handle("recipes:list", () => []);\nipcMain.handle("recipes:save", (_event, recipe) => recipe.id);\nipcMain.on("recipes:print", () => {});\nipcMain.handle("link:open", (_event, url) => shell.openExternal(url));\napp.setAsDefaultProtocolClient("recipebox");\napp.whenReady().then(open);\n`,
      "preload.js": `const { contextBridge, ipcRenderer } = require("electron");\ncontextBridge.exposeInMainWorld("recipes", { list: () => ipcRenderer.invoke("recipes:list"), save: (r) => ipcRenderer.invoke("recipes:save", r) });\n`,
      "index.html": `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Recipe Box</title></head><body><main><h1>Recipe Box</h1><p>${MARK}</p><ul id="list"></ul></main><script src="renderer.js"></script></body></html>\n`,
      "renderer.js": `fetch("https://api.recipebox.example/v2/featured").then((r) => r.json()).then((all) => { for (const r of all) { const li = document.createElement("li"); li.textContent = r.title; document.getElementById("list").append(li); } });\n`,
      "node_modules/recipe-units/package.json": JSON.stringify({ name: "recipe-units", version: "1.0.3", license: "MIT" }), "node_modules/recipe-units/index.js": "exports.grams = (cups) => cups * 120;\n",
    }),
  });
}

/** File name → bytes, as committed. */
export const SAMPLE_FILES: Record<string, () => Uint8Array> = { "pocket-garden.apk": () => gardenApk(), "pocket-garden.har": gardenHar, "pocket-garden-requirements.pdf": requirementsPdf, "watering.min.js": wateringScript, "recipe-box.zip": recipeBox };
