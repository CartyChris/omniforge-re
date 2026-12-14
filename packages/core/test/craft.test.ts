import { describe, expect, it } from "vitest";
import { buildPage, craftLoop, firstBuildPrompt, likeness, normColour, pageFingerprint, refineInstructions, type CraftEvent } from "../src/index.js";

const ORIGINAL = `<!doctype html><html><head><title>Acme Bakery</title>
<style>body{font-family:"Playfair Display", Georgia, serif;color:#2b2118;background:#fff8ef} .cta{background:rgb(214, 90, 49);color:#fff} h2{font:600 22px/1.3 Inter, sans-serif}</style></head>
<body><header><nav><a href="/">Home</a><a href="/menu">Menu</a><a href="/order">Order online</a><a href="/contact">Contact</a></nav></header>
<main><h1>Fresh sourdough every morning</h1><section><h2>Our breads</h2><p>Country loaf, rye and seeded sourdough baked daily with organic flour.</p><img src="a.jpg" alt="Loaf"><img src="b.jpg" alt="Rye"></section>
<section><h2>Visit the bakery</h2><p>Open Tuesday to Sunday from seven until two.</p></section>
<form><h2>Order for pickup</h2><input name="name"><input name="phone"><button class="cta">Place order</button></form></main>
<footer><p>Acme Bakery, 12 Mill Street</p></footer></body></html>`;

const GOOD = ORIGINAL.replace("Open Tuesday", "Open Tuesday"); // identical
const POOR = `<html><body><div><h1>Bakery</h1><p>Welcome to our site.</p></div></body></html>`;

describe("page fingerprint", () => {
  it("reads words, headings, section order, navigation, colours, fonts, controls and media", () => {
    const f = pageFingerprint(ORIGINAL);
    expect(f.title).toBe("Acme Bakery");
    expect(f.headings).toEqual(["Fresh sourdough every morning", "Our breads", "Visit the bakery", "Order for pickup"]); // the original wording, for "keep this wording"
    expect(f.skeleton).toEqual(["header", "nav", "main", "h1", "section", "h2", "section", "h2", "form", "h2", "footer"]);
    expect(f.nav).toEqual(["Home", "Menu", "Order online", "Contact"]);
    // text from neighbouring elements stays separate words ("Home"+"Menu", not "homemenu"); alt text counts
    expect(f.words.homemenu).toBeUndefined();
    expect(f.words.home).toBe(1); expect(f.words.menu).toBe(1); expect(f.words.loaf).toBe(2);
    expect(f.colours).toEqual(expect.arrayContaining(["#2b2118", "#fff8ef", "#d65a31", "#ffffff"]));
    expect(f.fonts).toEqual(expect.arrayContaining(["playfair display", "georgia", "inter"]));
    expect(f.fonts).not.toContain("serif");
    expect(f.controls).toEqual({ buttons: 1, inputs: 2, forms: 1, links: 4 });
    expect(f.media.images).toBe(2);
    expect(f.words.sourdough).toBe(2);
    expect(f.words.the).toBeUndefined(); // stop words are left out
  });

  it("normalises colours and ignores transparent ones", () => {
    expect(normColour("#ABC")).toBe("#aabbcc");
    expect(normColour("rgba(10, 20, 30, 0.5)")).toBe("#0a141e");
    expect(normColour("rgb(10 20 30 / 0)")).toBeNull();
    expect(normColour("#00000000")).toBeNull();
    expect(normColour("blue")).toBeNull();
  });
});

describe("likeness", () => {
  it("scores an identical page 100% and a poor one low, saying what is missing", () => {
    const o = pageFingerprint(ORIGINAL);
    expect(likeness(o, pageFingerprint(GOOD)).score).toBe(100);
    const poor = likeness(o, pageFingerprint(POOR));
    expect(poor.score).toBeLessThan(30);
    expect(poor.missing.headings).toEqual(expect.arrayContaining(["Our breads", "Visit the bakery", "Order for pickup"]));
    expect(poor.missing.nav).toEqual(["Home", "Menu", "Order online", "Contact"]);
    expect(poor.missing.sections).toEqual(expect.arrayContaining(["header", "nav", "form", "footer"]));
    expect(poor.missing.words).toContain("sourdough");
    const text = refineInstructions(1, poor);
    expect(text).toMatch(/Check 1: .* \d+% alike/);
    expect(text).toContain('"Order for pickup"');
    expect(text).toContain("Order online");
  });

  it("counts near colours as the same, and leaves out parts the original does not have", () => {
    const o = pageFingerprint(`<body><h1>Hi there</h1><p style="color:#336699">Text here</p></body>`);
    const b = pageFingerprint(`<body><h1>Hi there</h1><p style="color:#3a6a9a">Text here</p></body>`);
    const l = likeness(o, b);
    expect(l.parts.find((p) => p.id === "colours")?.score).toBe(100);
    expect(l.parts.map((p) => p.id)).not.toContain("nav");
    expect(l.parts.map((p) => p.id)).not.toContain("fonts");
  });

  it("warns when the build's HTML is empty (a page drawn by JavaScript)", () => {
    const l = likeness(pageFingerprint(ORIGINAL), pageFingerprint(`<div id="root"></div><script src="main.js"></script>`));
    expect(l.limits.join(" ")).toMatch(/rendered HTML/);
  });
});

describe("craft loop", () => {
  const o = pageFingerprint(ORIGINAL);
  const read = (f: Record<string, string>) => { const p = buildPage(f); return pageFingerprint(p.html, p.css); };

  it("builds, checks, and refines with the differences until it is alike enough", async () => {
    const prompts: string[] = []; const events: CraftEvent["type"][] = [];
    const versions = [POOR, ORIGINAL.replace(/<footer>.*<\/footer>/s, ""), ORIGINAL];
    const r = await craftLoop({ url: "https://bakery.example/", request: "Recreate this site", original: o, rounds: 4, target: 99, read,
      build: async (prompt, round) => { prompts.push(prompt); return { "index.html": versions[round - 1]! }; }, onEvent: (e) => events.push(e.type) });
    expect(r.stoppedBecause).toBe("target");
    expect(r.rounds.map((x) => x.round)).toEqual([1, 2, 3]);
    expect(r.rounds[0]!.score).toBeLessThan(r.rounds[1]!.score);
    expect(r.best?.round).toBe(3);
    expect(prompts[0]).toContain("Section order: header → nav → main");
    expect(prompts[1]).toMatch(/^Check 1:/); // round 2 is told what round 1 missed
    expect(events).toEqual(["study", "build", "built", "check", "build", "built", "check", "build", "built", "check", "done"]);
  });

  it("stops after two rounds without progress and keeps the best round", async () => {
    const versions = [ORIGINAL.replace(/<form>.*<\/form>/s, ""), POOR, POOR, POOR, POOR];
    const r = await craftLoop({ url: "u", request: "", original: o, rounds: 6, read, build: async (_p, round) => ({ "index.html": versions[round - 1]! }) });
    expect(r.stoppedBecause).toBe("no-progress");
    expect(r.rounds).toHaveLength(3);
    expect(r.best?.round).toBe(1);
  });

  it("caps the rounds at six refinements, and reports a failed build", async () => {
    let n = 0;
    const r = await craftLoop({ url: "u", request: "", original: o, rounds: 50, target: 101, read, build: async () => { n++; return { "index.html": n % 2 ? POOR : ORIGINAL.replace("<footer>", "<p>x</p><footer>").replace(/Visit the bakery/, `Visit ${n}`) }; } });
    expect(r.rounds.length).toBeLessThanOrEqual(7);
    const f = await craftLoop({ url: "u", request: "", original: o, read, build: async () => { throw new Error("model refused"); } });
    expect(f).toMatchObject({ stoppedBecause: "failed", error: "model refused", best: null });
  });

  it("stops when aborted", async () => {
    const c = new AbortController();
    const r = await craftLoop({ url: "u", request: "", original: o, rounds: 3, target: 101, read, signal: c.signal, build: async () => { c.abort(); return { "index.html": POOR }; } });
    expect(r.stoppedBecause).toBe("aborted");
    expect(r.rounds).toHaveLength(1);
  });

  it("asks for complete files in path-named fences and not to copy logos", () => {
    const p = firstBuildPrompt({ url: "https://x.example", request: "As a single HTML file", original: o });
    expect(p.startsWith("As a single HTML file")).toBe(true);
    expect(p).toContain("```html index.html");
    expect(p).toMatch(/do not copy logos/);
  });
});
