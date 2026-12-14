import { describe, expect, it } from "vitest";
import {
  CAPABILITIES, TARGETS, blueprint, compatibility, conflicts, needsFromText, partsFromDevices, partsFromFiles, partsFromInvestigation, partsFromSpec,
  schematic, supportFor, transplantPlan, viableTargets, type Feature, type Investigation, type SensedDevice, type Spec,
} from "../src/index";

const feature = (id: string, name: string, description: string, extra: Partial<Feature> = {}): Feature => ({
  id, name, category: "commerce", description, pages: ["https://shop.test/"], files: [], evidence: [`seen on https://shop.test/ (${id})`], confidence: 0.8, provenance: "observed" as Feature["provenance"],
  spec: { purpose: description, inputs: [], outputs: ["an updated cart"], states: [], transitions: [], dependencies: [], errorStates: ["out of stock"], accessibility: ["keyboard reachable"], hypotheses: [] }, ...extra,
});
const inv = (id: string, name: string, features: Feature[], tech: string[] = [], endpoints: Investigation["endpoints"] = []) =>
  ({ id, name, features, technologies: tech.map((t) => ({ name: t, category: "framework", confidence: 0.9, evidence: [] })), endpoints } as unknown as Investigation);

const shop = inv("inv1", "shop.test", [
  feature("f1", "Add to cart", "Adds a product to the cart"),
  feature("f2", "Live stock counter", "Real-time stock updates over a websocket"),
  feature("f3", "Checkout", "Pay with Stripe"),
], ["React"], [{ url: "wss://shop.test/live", kind: "websocket", foundIn: "https://shop.test/", evidence: "" }, { url: "https://api.shop.test/cart", kind: "rest", foundIn: "https://shop.test/", evidence: "" }]);
const blog = inv("inv2", "blog.test", [feature("g1", "Add to cart", "A tiny add-to-cart button"), feature("g2", "Comments", "Readers post comments, sign in with a passkey")], ["Vue"]);
const board: SensedDevice = { id: "usb:2e8a:0005", name: "Raspberry Pi Pico", kind: "dev-board", transport: "usb", via: ["webusb"], vendor: "Raspberry Pi", modes: [], reasons: ["CDC interface"] };
const tv: SensedDevice = { id: "net:uuid:tv", name: "Living room TV", kind: "tv", transport: "network", via: ["ssdp"] };
const pad: SensedDevice = { id: "usb:045e:028e", name: "Xbox controller", kind: "gamepad", transport: "usb", via: ["webusb"] };

describe("capability table", () => {
  it("covers every capability for every target, with a note, and ids are unique", () => {
    expect(new Set(CAPABILITIES.map((c) => c.id)).size).toBe(CAPABILITIES.length);
    for (const c of CAPABILITIES) { expect(c.note.length, c.id).toBeGreaterThan(10); for (const t of TARGETS) expect(["yes", "partial", "no"], `${c.id}/${t.id}`).toContain(c.support[t.id]); }
  });
  it("encodes the well-known platform gaps (WebUSB is Chromium-only; servers have no screen; pages cannot discover the LAN)", () => {
    const usb = { anyOf: ["webusb"] as const, why: "" };
    expect(supportFor({ ...usb, anyOf: ["webusb"] }, "chromium").level).toBe("yes");
    expect(supportFor({ ...usb, anyOf: ["webusb"] }, "safari").level).toBe("no");
    expect(supportFor({ ...usb, anyOf: ["webusb"] }, "ios-safari").level).toBe("no");
    expect(supportFor({ anyOf: ["dom-ui"], why: "" }, "node-server").level).toBe("no");
    expect(supportFor({ anyOf: ["lan-discovery"], why: "" }, "chromium").level).toBe("no");
    // an any-of need takes the best alternative: USB via a native helper on the desktop
    expect(supportFor({ anyOf: ["webusb", "native-usb"], why: "" }, "desktop-native")).toEqual({ level: "yes", via: "native-usb" });
  });
  it("reads needs from text, with reasons, and nothing from text that implies nothing", () => {
    const n = needsFromText("A real-time multiplayer 3D game with sign in and a leaderboard");
    expect(n.map((x) => x.anyOf.join("|")).sort()).toEqual(["auth", "database", "webgl", "websocket"]);
    expect(n.every((x) => x.why.length > 0)).toBe(true);
    expect(needsFromText("A calm reading view with large type")).toEqual([]);
  });
});

describe("parts from sources", () => {
  it("an investigation's features need a UI, plus what their text and the site's endpoints imply; frameworks and checks carry over", () => {
    const ps = partsFromInvestigation(shop);
    expect(ps.map((p) => p.name)).toEqual(["Add to cart", "Live stock counter", "Checkout"]);
    const caps = (i: number) => ps[i]!.needs.map((n) => n.anyOf.join("|"));
    expect(caps(0)).toEqual(expect.arrayContaining(["dom-ui", "http-api", "websocket"]));
    expect(caps(2)).toEqual(expect.arrayContaining(["payments", "server-runtime"]));
    expect(ps[0]!.frameworks).toEqual(["React"]);
    expect(ps[0]!.checks).toEqual(expect.arrayContaining(["produces: an updated cart", "handles: out of stock"]));
    expect(ps[0]!.evidence[0]).toMatch(/shop\.test/);
  });
  it("a device needs whatever reaches it: a dev board → serial, a TV on the LAN → discovery + display, a gamepad → the Gamepad API", () => {
    const [b, t, g] = partsFromDevices([board, tv, pad]);
    expect(b!.needs.map((n) => n.anyOf.join("|"))).toEqual(["webserial|native-serial"]);
    expect(t!.needs.map((n) => n.anyOf.join("|"))).toEqual(expect.arrayContaining(["display-output", "lan-discovery", "lan-discovery|raw-sockets"]));
    expect(g!.needs.map((n) => n.anyOf.join("|"))).toEqual(["gamepad"]);
  });
  it("a folder of code is one module; its needs come from the code it contains", () => {
    const [m] = partsFromFiles("craft/acme", { "index.html": "<canvas></canvas><script type=module>import * as THREE from 'three'; navigator.usb.requestDevice({filters:[]}); new WebSocket('wss://x')</script>", "package.json": JSON.stringify({ dependencies: { three: "0.170.0", react: "19.0.0", express: "5.0.0" } }) });
    expect(m!.kind).toBe("module"); expect(m!.frameworks).toEqual(["React"]);
    expect(m!.needs.map((n) => n.anyOf.join("|"))).toEqual(expect.arrayContaining(["dom-ui", "webgl", "webusb|native-usb", "websocket", "server-runtime"]));
    expect(partsFromFiles("empty", {})).toEqual([]);
  });
});

describe("compatibility", () => {
  const spec: Spec = { name: "Pico Shop", goal: "Sell boards and flash them from the page", mustHave: ["Flash firmware to the board over USB", "Works offline"], avoid: ["jQuery"], targets: [], stack: "TypeScript + Svelte" };
  const parts = [...partsFromInvestigation(shop).slice(0, 1), ...partsFromDevices([board]), ...partsFromSpec(spec)];

  it("each cell is the worst of the part's needs and names the blockers; summaries count parts", () => {
    const m = compatibility(parts);
    const boardRow = m.rows.find((r) => r.part.kind === "device")!;
    expect(boardRow.cells.chromium.level).toBe("yes");
    expect(boardRow.cells.safari.level).toBe("no");
    expect(boardRow.cells.safari.blockers[0]!.via).toBe("webserial");
    expect(boardRow.cells["desktop-native"].level).toBe("yes"); // via native serial
    const offline = m.rows.find((r) => r.part.name === "Works offline")!;
    expect(offline.cells["single-file"].level).toBe("no"); // a file:// page cannot register a service worker
    for (const t of m.targets) expect(m.summary[t].yes + m.summary[t].partial + m.summary[t].no).toBe(parts.length);
  });

  it("finds where the whole combination can run, best first; a server never shows a UI", () => {
    const m = compatibility(parts);
    const v = viableTargets(m);
    expect(v).toContain("chromium"); expect(v).not.toContain("safari"); expect(v).not.toContain("node-server");
    expect(m.best).toEqual(expect.arrayContaining([v[0]]));
  });

  it("the check can fail: a part needing LAN discovery is 'no' in every browser target", () => {
    const m = compatibility(partsFromDevices([tv]));
    for (const t of ["chromium", "safari", "firefox", "android-chrome", "ios-safari", "single-file"] as const) expect(m.rows[0]!.cells[t].level, t).toBe("no");
    expect(viableTargets(m)).toEqual(["desktop-native"]);
  });
});

describe("clashes", () => {
  it("flags different UI frameworks, the same feature from two sources, and things the spec says to avoid", () => {
    const parts = [...partsFromInvestigation(shop), ...partsFromInvestigation(blog)];
    const cs = conflicts(parts, { name: "", goal: "", mustHave: [], avoid: ["stripe"], targets: [] });
    expect(cs.find((c) => c.kind === "framework")!.message).toMatch(/React, Vue/);
    expect(cs.find((c) => c.kind === "duplicate")!.message).toMatch(/Add to cart.*2 sources.*shop\.test, blog\.test/);
    expect(cs.find((c) => c.kind === "spec")!.message).toMatch(/avoid “stripe”/);
    expect(conflicts(partsFromInvestigation(shop))).toEqual([]);
  });
});

describe("plan, schematic and blueprint", () => {
  const spec: Spec = { name: "Pico Shop", goal: "Sell boards and flash them from the page", mustHave: ["Flash firmware to the board over USB"], avoid: [], targets: [], stack: "TypeScript" };
  const parts = [...partsFromInvestigation(shop).slice(0, 2), ...partsFromDevices([board, tv]), ...partsFromSpec(spec)];

  it("the plan starts with the shell, adds an adapter for each missing capability, transplants every part, and ends with verification", () => {
    const plan = transplantPlan(parts, "chromium", spec);
    expect(plan[0]!.kind).toBe("foundation"); expect(plan.at(-1)!.kind).toBe("verify");
    expect(plan.map((s) => s.order)).toEqual(plan.map((_, i) => i + 1));
    const adapters = plan.filter((s) => s.kind === "adapter").map((s) => s.title);
    expect(adapters).toEqual(expect.arrayContaining(["Adapter: Find devices on the local network", "Adapter: Drives an external display / TV"]));
    expect(plan.filter((s) => s.kind === "transplant")).toHaveLength(parts.length);
    expect(plan.find((s) => s.part === parts[0]!.id)!.detail).toMatch(/original code/);
    expect(transplantPlan(partsFromDevices([board]), "chromium").some((s) => s.kind === "adapter")).toBe(false); // nothing missing, no adapter
  });

  it("the schematic links the app to parts, parts to capabilities (dashed where an adapter is needed) and to the services they call", () => {
    const s = schematic(parts, "chromium", spec, [shop]);
    expect(s.nodes[0]).toEqual({ id: "app", label: "Pico Shop", type: "app" });
    expect(s.nodes.filter((n) => n.type === "service").map((n) => n.label)).toEqual(expect.arrayContaining(["shop.test", "api.shop.test"]));
    expect(s.edges.some((e) => e.status === "no" && e.label === "needs adapter")).toBe(true);
    expect(s.mermaid.split("\n")[0]).toBe("flowchart LR");
    expect(s.mermaid).toMatch(/-\.->\|"needs adapter"\|/);
    expect(s.mermaid).not.toMatch(/[<>]{2}|\]\]\]/);
  });

  it("the blueprint has the goal, parts with sources, the matrix, the plan, the schematic and checks; the prompt carries it", () => {
    const b = blueprint(spec, parts, "chromium", [shop]);
    for (const h of ["# Pico Shop — blueprint", "## Parts", "## Compatibility", "## Transplant plan", "## Schematic", "## Acceptance checks", "```mermaid"]) expect(b.markdown).toContain(h);
    expect(b.markdown).toContain("| Add to cart | shop.test |");
    expect(b.markdown).toMatch(/\| \*\*Fully supported\*\* \|/);
    expect(b.markdown).toContain("- [ ] Flash firmware to the board over USB: Flash firmware to the board over USB");
    expect(b.prompt).toMatch(/^Build "Pico Shop" for Chrome \/ Edge \(desktop\)\./); expect(b.prompt).toContain("Use TypeScript."); expect(b.prompt).toContain(b.markdown);
    expect(blueprint({ ...spec, stack: undefined }, parts, "chromium").prompt).toMatch(/Choose the best language\/framework/);
  });
});
