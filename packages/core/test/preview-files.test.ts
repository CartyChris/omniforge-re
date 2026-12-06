import { describe, expect, it } from "vitest";
import { buildHtmlDocument, detectPreview, extractFiles } from "../src/preview/files.js";

const game = [
  "Here's a tiny counter game.",
  "",
  "```html index.html",
  '<!doctype html><html><head><link rel="stylesheet" href="style.css"></head><body><button id="b">Click</button><span id="n">0</span><script src="script.js"></script></body></html>',
  "```",
  "",
  "**style.css**",
  "```css",
  "button { color: red }",
  "```",
  "",
  "### script.js",
  "```js",
  "let n = 0; document.getElementById('b').onclick = () => { n++; document.getElementById('n').textContent = n; console.log('score', n); };",
  "```",
  "",
  "Open index.html to play.",
].join("\n");

describe("extractFiles", () => {
  it("names files from fence info, a bold line and a heading", () => {
    const f = extractFiles(game);
    expect(f.map((x) => x.path)).toEqual(["index.html", "style.css", "script.js"]);
    expect(f[1]!.content).toBe("button { color: red }\n");
    expect(f.every((x) => !x.partial)).toBe(true);
  });
  it("reads title= / file= attributes, File: lines and first-line comments", () => {
    const md = '```tsx title="src/App.tsx"\nexport default () => <h1/>\n```\n\n```js file=game.js\nconsole.log(1)\n```\n\nFile: lib/util.py\n```python\nprint(1)\n```\n\n```js\n// file: src/helper.js\nexport const x = 1\n```\n\n```html\n<!-- about.html -->\n<p>hi</p>\n```';
    const f = extractFiles(md);
    expect(f.map((x) => x.path)).toEqual(["src/App.tsx", "game.js", "lib/util.py", "src/helper.js", "about.html"]);
    expect(f[3]!.content).toBe("export const x = 1\n"); // the naming comment is dropped
    expect(f[2]!.lang).toBe("py");
  });
  it("falls back to default names per language and de-duplicates unnamed blocks", () => {
    const md = "```html\n<p>a</p>\n```\n```css\na{}\n```\n```javascript\n1\n```\n```python\nprint()\n```\n```tsx\nexport default function App(){return null}\n```\n```js\n2\n```";
    expect(extractFiles(md).map((x) => x.path)).toEqual(["index.html", "style.css", "script.js", "main.py", "App.tsx", "script-2.js"]);
  });
  it("ignores shell snippets without a name, and the same named file repeated keeps the later version", () => {
    const md = "```bash\nnpm i\n```\n```js app.js\nv1\n```\nupdated:\n```js app.js\nv2\n```";
    const f = extractFiles(md); expect(f).toHaveLength(1); expect(f[0]!.content).toBe("v2\n");
  });
  it("returns the unclosed last block only with partial: true (live streaming)", () => {
    const md = "```html index.html\n<p>done</p>\n```\n```js script.js\nlet n = ";
    expect(extractFiles(md).map((x) => x.path)).toEqual(["index.html"]);
    const p = extractFiles(md, { partial: true });
    expect(p.map((x) => x.path)).toEqual(["index.html", "script.js"]); expect(p[1]!.partial).toBe(true); expect(p[1]!.content).toBe("let n = ");
  });
});

describe("detectPreview", () => {
  const f = (path: string, content = "") => ({ path, content, lang: "" });
  it("classifies common answer shapes", () => {
    expect(detectPreview(extractFiles(game))).toBe("html");
    expect(detectPreview([f("App.tsx", "export default () => null")])).toBe("react");
    expect(detectPreview([f("App.vue")])).toBe("vue");
    expect(detectPreview([f("App.svelte")])).toBe("svelte");
    expect(detectPreview([f("main.py", "print(1)")])).toBe("python");
    expect(detectPreview([f("server.js", "const http = require('http')")])).toBe("node");
    expect(detectPreview([f("main.go")])).toBe("other-runtime");
    expect(detectPreview([f("logo.svg", "<svg/>")])).toBe("svg");
    expect(detectPreview([f("README.md")])).toBe("markdown");
    expect(detectPreview([f("data.json", "{}")])).toBe("json");
    expect(detectPreview([f("data.csv", "a,b")])).toBe("csv");
    expect(detectPreview([f("diagram.mmd", "graph TD")])).toBe("mermaid");
    expect(detectPreview([f("schema.sql")])).toBe("code-only");
    expect(detectPreview([])).toBe("code-only");
  });
});

describe("buildHtmlDocument", () => {
  it("inlines local stylesheets and scripts and injects the console bridge first", () => {
    const doc = buildHtmlDocument(extractFiles(game));
    expect(doc).toContain("<style>button { color: red }");
    expect(doc).toContain("console.log('score', n)");
    expect(doc).not.toContain('src="script.js"');
    expect(doc.indexOf("omniforge-preview")).toBeLessThan(doc.indexOf("<style>"));
  });
  it("keeps remote assets and escapes closing tags inside inlined code", () => {
    const doc = buildHtmlDocument({ "index.html": '<html><head><script src="https://cdn.example/x.js"></script></head><body><script src="./a.js"></script></body></html>', "a.js": "document.body.innerHTML = '</script>'" });
    expect(doc).toContain('src="https://cdn.example/x.js"'); expect(doc).toContain("'<\\/script>'");
  });
  it("wires ES modules between generated files through an import map of data: URLs", () => {
    const doc = buildHtmlDocument({ "index.html": '<script type="module" src="main.js"></script>', "main.js": "import { add } from './lib/math.js';\nconsole.log(add(1, 2));", "lib/math.js": "import { one } from './one.js'; export const add = (a, b) => a + b + one - 1;", "lib/one.js": "export const one = 1;" });
    const map = JSON.parse(/<script type="importmap">(.*?)<\/script>/.exec(doc)![1]!) as { imports: Record<string, string> };
    expect(Object.keys(map.imports).sort()).toEqual(["@omniforge-preview/lib/math.js", "@omniforge-preview/lib/one.js"]);
    expect(doc).toContain("from '@omniforge-preview/lib/math.js'");
    const math = Buffer.from(map.imports["@omniforge-preview/lib/math.js"]!.split(",")[1]!, "base64").toString();
    expect(math).toContain("from '@omniforge-preview/lib/one.js'");
  });
  it("wraps bare CSS + JS (no page) into a document", () => {
    const doc = buildHtmlDocument({ "style.css": "body{margin:0}", "script.js": "console.log(1)" });
    expect(doc).toMatch(/^<!doctype html>/); expect(doc).toContain("<style>body{margin:0}</style>"); expect(doc).toContain("console.log(1)");
  });
});

describe("buildHtmlDocument while files are still streaming", () => {
  it("never leaves a relative reference to a file that isn't generated yet (it would hit the preview host's origin)", () => {
    const doc = buildHtmlDocument({ "index.html": '<html><head><link rel="stylesheet" href="style.css"></head><body><script src="script.js"></script><script src="https://cdn.example/x.js"></script></body></html>' });
    expect(doc).not.toMatch(/src="script\.js"|href="style\.css"/);
    expect(doc).toContain("script.js is not generated yet");
    expect(doc).toContain('src="https://cdn.example/x.js"'); // remote references are left alone
  });
});

