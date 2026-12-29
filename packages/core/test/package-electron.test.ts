import { describe, expect, it } from "vitest";
import { strToU8 } from "fflate";
import { analyzeElectron, electronVersionIn, holdsElectron, readMainProcess } from "../src/analyze/package/electron";
import { asar, concat, fuzz } from "./package-helpers";

const e = (path: string, data: string | Uint8Array) => { const d = typeof data === "string" ? strToU8(data) : data; return { path, data: d, bytes: d.length }; };
const MAIN = `const { app, BrowserWindow, ipcMain, shell } = require("electron");
const path = require("path");
app.setAsDefaultProtocolClient("acme");
const win = new BrowserWindow({ webPreferences: {
  preload: path.join(__dirname, "preload.js"),
  nodeIntegration: true,
  contextIsolation: false,
} });
ipcMain.handle("file:open", () => 1);
ipcMain.on("quit", () => app.quit());
ipcMain.handle(channelName, () => 2);
win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: "deny" }; });
shell.openExternal("https://acme.example.org/help");
require("electron").autoUpdater.setFeedURL({ url: "http://updates.acme.io/win" });
`;
const APP = { "package.json": JSON.stringify({ name: "acme-desktop", productName: "Acme", version: "2.1.0", main: "main.js" }), "main.js": MAIN, "preload.js": "1", "index.html": "<p>hi</p>", "icon.png": "png",
  "node_modules/ms/package.json": JSON.stringify({ name: "ms", version: "2.1.3" }), "node_modules/ms/index.js": "module.exports=1", "node_modules/@a/b/package.json": JSON.stringify({ name: "@a/b", version: "1.0.0" }), "node_modules/bad/package.json": "{" };

describe("main-process code", () => {
  it("reads window settings, IPC, protocol and update feed with their lines", () => {
    expect(readMainProcess(MAIN)).toEqual({ preload: ["preload.js"], ipc: ["file:open", "quit"], schemes: ["acme"], feeds: ["http://updates.acme.io/win"], unsafe: [{ setting: "nodeIntegration: true", line: 6 }, { setting: "contextIsolation: false", line: 7 }], openExternal: [12] });
  });
  it("reads minified code: !0 / !1, renamed imports and electron.x members", () => {
    const m = readMainProcess(`import{ipcMain as a}from"electron";const{ipcMain:b}=r(1);a.handle("one",f);b.on(\`two\`,f);const t=r(2);t.ipcMain.once("three",f);new t.BrowserWindow({webPreferences:{webSecurity:!1,nodeIntegration:!1,contextIsolation:!0}})`);
    expect(m.ipc).toEqual(["one", "two", "three"]);
    expect(m.unsafe).toEqual([{ setting: "webSecurity: false", line: 1 }]);
  });
  it("does not report the safe settings or other objects' settings", () => {
    const m = readMainProcess(`const x={nodeIntegration:true};emitter.on("data",f);new W({webPreferences:{nodeIntegration:false,webSecurity:true,contextIsolation:isolate}})`);
    expect(m).toMatchObject({ ipc: [], unsafe: [] });
  });
});

describe("electron app", () => {
  it("bare .asar: identity, entry points, findings, exact bundled packages, own code handed on", () => {
    const p = analyzeElectron("app.asar", [e("", asar(APP))]);
    expect(p).toMatchObject({ kind: "electron", name: "Acme" });
    expect(Object.fromEntries(p.facts.map((f) => [f.key, f.value]))).toEqual({ id: "acme-desktop", name: "Acme", version: "2.1.0", preload: "preload.js", updateFeed: "http://updates.acme.io/win" });
    expect(p.entryPoints.map((x) => [x.kind, x.name, x.exposed])).toEqual([["main", "main.js", false], ["ipc", "file:open", false], ["ipc", "quit", false], ["url-scheme", "acme://", true]]);
    expect(p.endpoints.map((x) => [x.url, x.kind])).toEqual([["ipc://file:open", "unknown"], ["ipc://quit", "unknown"]]);
    expect(p.findings.map((f) => [f.severity, f.title])).toEqual([["high", "Updates are fetched without encryption"], ["high", "Web pages in this app can use Node.js"], ["high", "Page scripts share a world with the preload script"], ["medium", "Opens addresses that are worked out while it runs"]]);
    expect(p.findings[1]!.source).toBe("main.js:6");
    expect(p.dependencies).toEqual([{ name: "ms", version: "2.1.3", ecosystem: "npm", source: "node_modules/ms/package.json" }, { name: "@a/b", version: "1.0.0", ecosystem: "npm", source: "node_modules/@a/b/package.json" }]);
    expect(p.nestedFiles.map((f) => f.path)).toEqual(["package.json", "main.js", "preload.js", "index.html"]);
    expect(p.sdks[0]!.version).toBeUndefined();
    expect(p.limitations.join(" ")).toMatch(/Electron version is stored in the program/);
  });
  it("zipped app: version file, update file, paths that name the archive", () => {
    const entries = [e("Acme/version", "v30.0.6\n"), e("Acme/resources/app-update.yml", "owner: acme\nrepo: desktop\nprovider: github\n"), e("Acme/resources/app.asar", asar(APP))];
    expect(holdsElectron(entries)).toBe(true);
    const p = analyzeElectron("Acme.zip", entries);
    expect(p.sdks[0]).toMatchObject({ name: "Electron", version: "30.0.6", source: "Acme/version" });
    expect(p.facts.filter((f) => f.key === "updateFeed").map((f) => f.value)).toEqual(["http://updates.acme.io/win", "https://github.com/acme/desktop/releases"]);
    expect(p.nestedFiles.map((f) => f.path)).toContain("Acme/resources/app.asar/main.js");
  });
  it("Mac framework plist and the text inside a program also give the version", () => {
    const plist = `<plist version="1.0"><dict><key>CFBundleVersion</key><string>31.2.0</string></dict></plist>`;
    expect(analyzeElectron("a", [e("A.app/Contents/Frameworks/Electron Framework.framework/Versions/A/Resources/Info.plist", plist)]).sdks[0]!.version).toBe("31.2.0");
    expect(electronVersionIn(concat(new Uint8Array(500), strToU8("Electron/x Chrome/124.0.6367.243 Electron/30.0.6\0")))).toBe("30.0.6");
    expect(electronVersionIn(strToU8("Electron/"))).toBeUndefined();
  });
  it("an unpacked app folder is read in place, not handed on twice", () => {
    const entries = [e("resources/app/package.json", APP["package.json"]), e("resources/app/main.js", MAIN)];
    expect(holdsElectron(entries)).toBe(true);
    const p = analyzeElectron("x.zip", entries);
    expect(p.entryPoints.filter((x) => x.kind === "ipc").map((x) => x.source)).toEqual(["resources/app/main.js", "resources/app/main.js"]);
    expect(p.nestedFiles).toEqual([]);
  });
  it("keeps within the nested budget and says what was left out", () => {
    const p = analyzeElectron("app.asar", [e("", asar(APP))], { maxNestedBytes: 200 });
    expect(p.nestedFiles.reduce((n, f) => n + f.bytes, 0)).toBeLessThanOrEqual(200);
    expect(p.limitations.join(" ")).toMatch(/1 file did not fit the reading budget/);
  });
  it("code that does not parse is a stated limit, not a silent pass", () => {
    const p = analyzeElectron("app.asar", [e("", asar({ "package.json": "{}", "main.js": "ipcMain.handle('x' ((" }))]);
    expect(p.limitations.join(" ")).toMatch(/not read from 1 file .*main\.js/);
  });
  it("survives damaged archives", () => fuzz(asar(APP), (b) => analyzeElectron("app.asar", [{ path: "", data: b, bytes: b.length }])));
});
