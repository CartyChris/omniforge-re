import { describe, expect, it } from "vitest";
import { checkProject, issueLine } from "../src/verify/project";
import { executeGraph, memoryFS, task, type RunContext } from "../src/ai/agents";
import { buildRebuildPlan, pageGroups, pagesBrief } from "../src/ai/plans";
import { finalize } from "../src/ai/models";
import type { ChatRequest, Provider, ToolCall } from "../src/ai/types";
import type { Investigation } from "../src/schema";

const pkg = (deps: string[] = ["react", "react-dom"], x: object = {}) => JSON.stringify({ name: "app", dependencies: Object.fromEntries(deps.map((d) => [d, "1"])), ...x });
const lines = async (f: Record<string, string>) => (await checkProject(f)).issues.map((i) => `${i.severity[0]} ${issueLine(i)}`);

describe("checkProject", () => {
  it("accepts a project whose parts fit: aliases, index files, .js for .ts, re-exports, assets, node built-ins", async () => {
    expect(await lines({
      "package.json": pkg(["react", "react-dom", "vite"], { scripts: { dev: "vite", build: "tsc -b && vite build" }, devDependencies: { typescript: "1", "@types/geojson": "1" } }),
      "tsconfig.json": '{ "compilerOptions": { "paths": { "@/*": ["./src/*"], "~ui": ["./src/ui/index.ts"] } }, /* note */ }',
      "index.html": '<link rel="icon" href="/icon.svg"><div id="root"></div><script type="module" src="/src/main.tsx"></script>', "public/icon.svg": "<svg/>",
      "src/main.tsx": 'import { createRoot } from "react-dom/client";\nimport App from "@/App";\nimport "./style.css";\nimport { Button, type Props } from "~ui";\nimport type { Feature } from "geojson";\nimport fs from "node:fs"; import path from "path";\ncreateRoot(document.getElementById("root")!).render(<App/>);',
      "src/App.tsx": 'import { Button } from "./ui/index.js";\nexport default function App() { return <Button/>; }', "src/style.css": "a{}",
      "src/ui/index.ts": 'export * from "./Button"; export { x as Props } from "./x";', "src/ui/Button.tsx": "export const Button = () => null, Other = 1;", "src/ui/x.ts": "export type x = 1;",
      "src/gen.ts": 'export const code = `import x from "./nowhere"`; const s = "import y from \'./nope\' now";\n// import z from "./gone"',
    })).toEqual([]);
  });
  it("finds imports under a tsconfig baseUrl, and still names a package that is missing", async () => {
    const f = { "package.json": pkg(["react"]), "tsconfig.json": '{ "compilerOptions": { "baseUrl": "src" } }', "src/components/Button.ts": "export const Button = 1;", "src/a.ts": 'import { Button } from "components/Button";' };
    expect(await lines(f)).toEqual([]);
    expect(await lines({ ...f, "src/a.ts": 'import { Buton } from "components/Button";\nimport { z } from "zod";' })).toEqual(["e src/a.ts:1 imports “Buton” from src/components/Button.ts, which does not export it (it exports Button)", "e src/a.ts:2 uses the package “zod”, which package.json does not list"]);
  });
  it("finds missing files, names, packages and commands, with the line", async () => {
    const r = await lines({
      "package.json": pkg(["react"], { scripts: { dev: "vite" } }),
      "src/App.tsx": 'import React from "react";\nimport { Card } from "./Card";\nimport Nav from "./nav";\nimport { z } from "zod";\nimport Side from "./Side";\nimport { Crad } from "./Side";', "src/Nav.tsx": "export default 1;", "src/Side.tsx": "export function Side() {}\nexport function Card() {}",
    });
    expect(r).toEqual([
      "e package.json:1 the script “dev” runs vite, but the package “vite” is not listed",
      "e src/App.tsx:2 imports “./Card”, but there is no such file",
      "e src/App.tsx:3 imports “./nav”, but the file is called src/Nav.tsx (upper and lower case differ)",
      "e src/App.tsx:4 uses the package “zod”, which package.json does not list",
      "e src/App.tsx:5 imports a default from src/Side.tsx, which has no default export (it exports “Side” by name: use { Side })",
      "e src/App.tsx:6 imports “Crad” from src/Side.tsx, which does not export it (it exports Side, Card)",
    ]);
  });
  it("reads plain pages: scripts, styles, element ids, inline code and broken JSON", async () => {
    const r = await lines({
      "index.html": '<!doctype html><link rel="stylesheet" href="style.css"><script src="app.js"></script>\n<button id="go">Go</button><a href="about.html">About</a>\n<script>\nlet a = ;\n</script><script src="https://cdn.example.com/x.js"></script>',
      "app.js": 'document.getElementById("go").onclick = () => {};\ndocument.getElementById("score").textContent = 1;\ndocument.getElementById("maybe")?.remove();', "data.json": '{"a":1,}',
    });
    expect(r).toEqual(["e app.js:2 looks up the element “score”, which no page has", expect.stringMatching(/^e data\.json is not valid JSON/), "e index.html:1 loads “style.css”, but there is no such file", expect.stringMatching(/^e index\.html:4 cannot be read as JavaScript: Unexpected token/), "w index.html:2 links to about.html, which does not exist"]);
  });
  it("finds links to pages nobody made, in Next.js and React Router", async () => {
    expect(await lines({ "package.json": pkg(["next"]), "app/page.tsx": '<Link href="/shop/3">a</Link>;<Link href="/pricing">b</Link>;<Link href="/">c</Link>', "app/shop/[id]/page.tsx": "export default 1;" })).toEqual(["w app/page.tsx:1 links to /pricing, but there is no page for it"]);
    expect(await lines({ "src/App.tsx": '<Route path="/" element={<A/>}/>;<Route path="/u/:id" element={<A/>}/>;<Link to="/u/2"/>;<Link to="/help"/>' })).toEqual(["w src/App.tsx:1 links to /help, but there is no page for it"]);
  });
  it("uses the host's parser for TypeScript and can report on some files only", async () => {
    const c = await checkProject({ "a.ts": "let x: = 1", "b.ts": 'import "./gone"' }, { only: ["a.ts"], syntax: async (p) => (p === "a.ts" ? { message: "Unexpected =", line: 1 } : undefined) });
    expect(c.issues.map(issueLine)).toEqual(["a.ts:1 cannot be read: Unexpected ="]); expect(c.files).toBe(1);
  });
});

/* ---- builds that repair themselves ---- */
const model = finalize({ id: "m", provider: "script", local: true, paramsB: 30, capabilities: ["chat", "tools", "code", "json", "reasoning"], capabilitySource: "reported" });
const call = (name: string, args: any): ToolCall => ({ id: Math.random().toString(36).slice(2), name, args });
const ctx = (turns: (req: ChatRequest) => ToolCall[], files: Record<string, string> = {}) => {
  const provider: Provider = { id: "script", kind: "openai-compat", label: "S", local: true, listModels: async () => [], health: async () => ({ ok: true, latencyMs: 0 }), async *chat(req) { for (const c of turns(req)) yield { type: "tool_call", call: c }; yield { type: "done", finish: "tool_calls" }; } };
  const fs = memoryFS(files); return { fs, c: { tools: { fs, writes: [], deletes: [] }, providerFor: () => provider, models: [model], prefs: { privacy: "any", optimise: "quality" } } as RunContext };
};
const first = (r: ChatRequest) => String(r.messages[0]!.content);

describe("a task whose checks fail", () => {
  it("gets its own work back with what failed, and is done once it is repaired", async () => {
    const { fs, c } = ctx((r) => (r.messages.length > 1 ? [call("finish", { summary: "done" })] : /EARLIER ATTEMPT/.test(first(r)) ? [call("write_file", { path: "b.js", content: "export const b = 1;" })] : [call("write_file", { path: "a.js", content: 'import { b } from "./b.js";' })]));
    const [t] = await executeGraph([task({ role: "development", objective: "x", acceptance: ["project_ok"] })], c);
    expect(t!.status).toBe("done"); expect(Object.keys(fs.files)).toEqual(["a.js", "b.js"]); expect(t!.files).toEqual(["a.js", "b.js"]);
    expect(t!.logs.join("\n")).toMatch(/checks failed: project_ok .*there is no such file[\s\S]*repairing \(1 of 2\)/);
  });
  it("fails honestly after two repairs, and a script that cannot be read counts without being asked for", async () => {
    let n = 0; const { c } = ctx((r) => (r.messages.length > 1 ? [call("finish", { summary: "done" })] : (n++, [call(n > 1 ? "edit_file" : "write_file", { path: "a.js", content: "let = ;", old_string: "let", new_string: "let" })])));
    const [t] = await executeGraph([task({ role: "development", objective: "x" })], c);
    expect(n).toBe(3); expect(t!.status).toBe("failed"); expect(t!.output).toMatch(/Acceptance checks failed: a\.js can be read/);
  });
  it("a check that cannot run here is shown as not run and does not stop the plan", async () => {
    const { c } = ctx(() => [call("finish", { summary: "ok" })]); const a = task({ role: "testing", objective: "t", acceptance: ["run:npm test"] });
    const r = await executeGraph([a, task({ role: "review", objective: "r", dependsOn: [a.id] })], c);
    expect(r.map((t) => t.status)).toEqual(["done", "done"]); expect(r[0]!.tests).toEqual([{ name: "run:npm test", pass: false, skipped: true, detail: "not run: commands need the Mac app" }]);
  });
  it("a build is not blamed for what was wrong in the project before it", async () => {
    const old = { "old/a.js": 'import "./gone.js";' }; const go = (acceptance: string) => { const { c } = ctx((r) => (r.messages.length > 1 ? [call("finish", { summary: "ok" })] : [call("write_file", { path: "new.js", content: "let a = 1;" })]), old); return executeGraph([task({ role: "development", objective: "x", acceptance: [acceptance] })], c, { repairs: 0 }); };
    expect((await go("build_ok"))[0]!.status).toBe("done"); expect((await go("project_ok"))[0]!.status).toBe("failed");
  });
  it("one failed part does not stop the rest of a rebuild, but a failed scaffold does", async () => {
    const { c } = ctx(() => [call("finish", { summary: "ok" })]); const mk = (soft: boolean) => { const a = task({ role: "development", objective: "a", acceptance: ["file_exists:x"], soft }); return [a, task({ role: "review", objective: "r", dependsOn: [a.id] })]; };
    expect((await executeGraph(mk(true), c, { repairs: 0 })).map((t) => t.status)).toEqual(["failed", "done"]);
    expect((await executeGraph(mk(false), c, { repairs: 0 })).map((t) => t.status)).toEqual(["failed", "blocked"]);
  });
});

describe("rebuild plans", () => {
  const page = (path: string, depth = 1, text = `Copy of ${path} that visitors read on this page.`) => ({ id: path, url: `https://x.test${path}`, status: 200, title: path, depth, headings: [{ level: 1, text: `Head ${path}` }], forms: [], links: [], text });
  const inv = { id: "i", name: "x", targets: [{ value: "https://x.test" }], pages: [page("/", 0), page("/about"), page("/docs/a"), page("/docs/b"), ...Array.from({ length: 9 }, (_, i) => page(`/products/${"abcdefghi"[i]}`, 2)), { ...page("/gone"), status: 404 }], assets: [], technologies: [], features: Array.from({ length: 19 }, (_, i) => ({ id: `f${i}`, name: `Feat ${i}`, category: "c", description: "", provenance: "observed", confidence: 1, evidence: [], files: [], spec: {} })), endpoints: [], evidence: [], files: [], dependencies: [], limitations: [], apis: [] } as unknown as Investigation;
  it("drops no page, however many there are", () => {
    for (const n of [7, 30, 75]) for (const tasks of [1, 4]) { const many = { ...inv, pages: Array.from({ length: n }, (_, i) => page(`/p${"abcdefghij"[i % 10]}${"abcdefghij"[Math.floor(i / 10)]}`)) } as unknown as Investigation; const g = pageGroups(many, tasks); expect(g.flat()).toHaveLength(n); expect(g.length).toBeLessThanOrEqual(tasks * 2); for (const x of g) for (const p of x) expect(pagesBrief(x)).toContain(p.path); }
    const seven = { ...inv, features: [], pages: "abcdefg".split("").map((c) => page(`/${c}`)) } as unknown as Investigation; const plan = buildRebuildPlan({ inv: seven, mode: "functional", stackId: "single-html" }); const own = plan.filter((t) => /^Put the real content/.test(t.objective));
    for (const c of "abcdefg") expect(own.map((t) => t.objective).join()).toContain(`/${c}`); expect(own[1]!.dependsOn).toContain(own[0]!.id);
  });
  it("keeps sibling pages apart unless they show one template", () => {
    const at = (names: string[], f: (n: string) => object = () => ({})) => pageGroups({ ...inv, pages: names.map((n) => ({ ...page(n), ...f(n) })) } as unknown as Investigation).flat();
    const settings = ["/settings/profile", "/settings/security", "/settings/billing", "/settings/notifications"];
    expect(at(settings)).toHaveLength(4); expect(at(settings, (n) => ({ headings: [{ level: 2, text: "Danger zone" }], forms: [{ fields: [{ name: n, type: "text" }] }] }))).toHaveLength(4);
    expect(at(settings, () => ({ headings: [{ level: 2, text: "Reviews" }] }))).toHaveLength(1); const ids = at(["/o/101", "/o/102", "/o/103", "/o/104"]); expect(ids).toHaveLength(1);
    expect(pagesBrief(ids)).toContain("- /o/103: /o/103 · Head /o/103");
  });
  it("gives every kind of page to a task with its real copy, and leaves no feature out", () => {
    const withParts = { ...inv, pages: inv.pages.map((p) => (/products/.test(p.url) ? { ...p, headings: [...p.headings, { level: 2, text: "Specifications" }] } : p)) } as Investigation;
    const g = pageGroups(withParts); expect(g.flat().map((p) => p.path)).toEqual(["/", "/about", "/docs/a", "/docs/b", "/products/a"]); expect(g.flat().at(-1)!.also).toHaveLength(8);
    expect(pagesBrief(g[0]!)).toContain("Copy of /about that visitors read");
    const plan = buildRebuildPlan({ inv, mode: "functional", stackId: "nextjs" }); const text = JSON.stringify(plan);
    for (let i = 0; i < 19; i++) expect(text, `Feat ${i}`).toContain(`“Feat ${i}”`);
    expect(plan.some((t) => /^Build these pages/.test(t.objective))).toBe(true); expect(plan.at(-1)!.acceptance).toContain("build_ok");
    expect(buildRebuildPlan({ inv, mode: "feature-only", stackId: "nextjs", featureIds: ["f1"] }).some((t) => /pages/.test(t.objective.slice(0, 20)))).toBe(false);
  });
});
