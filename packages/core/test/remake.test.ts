import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import { createFixture } from "../../../fixtures/server.mjs";
import { investigate } from "../src/crawl/investigate";
import { STACKS, STACK_TAGS, buildRebuildPlan, stackById, stackGuide } from "../src/ai/plans";
import { validateGraph } from "../src/ai/agents";
import { extractApi, fetchFrameworkPack, packContext, reexportTargets, selectPackPaths, type FrameworkPack } from "../src/remake/packs";
import { FIDELITIES, buildRemakePlan, investigationFromScreenshot, parseScreenshotSpec } from "../src/remake/remake";
import { pushBranch } from "../src/integrations/github";
import { detectPreview } from "../src/preview/files";
import { planSandpack } from "../src/preview/sandpack";
import type { Investigation } from "../src/schema";

const FIX = JSON.parse(fs.readFileSync(new URL("./fixtures/github/zustand.json", import.meta.url), "utf8")) as { responses: Record<string, { status: number; body: unknown }> };
/** Serves exactly the recorded responses; anything else is a test failure (the builder asked for something unrecorded). */
function replay(log: string[] = []): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const key = `GET ${String(input)}`; log.push(key);
    const r = FIX.responses[key];
    if (!r) return new Response(JSON.stringify({ message: `unrecorded ${key}` }), { status: 599 });
    return new Response(typeof r.body === "string" ? r.body : JSON.stringify(r.body), { status: r.status });
  }) as typeof fetch;
}

describe("stack catalogue", () => {
  it("has unique ids, required fields, valid tags and honest preview flags", () => {
    const ids = STACKS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(STACKS.length).toBeGreaterThanOrEqual(60);
    expect(STACKS[0]!.id).toBe("nextjs"); // default fallback unchanged
    expect(STACKS.at(-1)!.id).toBe("any");
    for (const s of STACKS) {
      expect(s.label.length, s.id).toBeGreaterThan(3);
      expect(s.hint.length, s.id).toBeGreaterThan(10);
      expect(s.tags.length, s.id).toBeGreaterThan(0);
      for (const t of s.tags) expect(STACK_TAGS, s.id).toContain(t);
      expect(["live", "runner", "build", "none"], s.id).toContain(s.preview.mode);
      expect(s.preview.note.length, s.id).toBeGreaterThan(8);
      expect(s.previewable, s.id).toBe(s.preview.mode === "live");
      if (s.preview.mode === "live") expect(["html", "react"], s.id).toContain(s.preview.via);
      if (s.preview.via === "html") expect(s.files.some((f) => /\.html$/.test(f)), s.id).toBe(true);
      if (s.singleFile) { expect(s.files, s.id).toHaveLength(1); expect(s.tags, s.id).toContain("single-file"); }
      if (s.tags.includes("single-file")) expect(s.singleFile, s.id).toBe(true);
      if (s.test) expect(s.test, s.id).not.toMatch(/[;&|`$]/);
      for (const p of s.packs ?? []) expect(p, s.id).toMatch(/^[\w.-]+\/[\w.-]+$/);
    }
  });
  it("contains every requested target", () => {
    const want = ["single-html", "single-react", "single-vue", "single-svelte", "single-pygame", "single-tkinter", "single-streamlit", "single-love", "phaser", "threejs", "babylonjs", "pixijs", "kaplay", "excalibur", "godot", "pygame", "bevy", "love2d", "solid", "qwik", "preact", "lit", "htmx-go", "htmx-python", "hono-bun", "deno-fresh", "expo-router", "tauri-svelte"];
    expect(STACKS.map((s) => s.id)).toEqual(expect.arrayContaining(want));
    // the original presets are all still there
    expect(STACKS.map((s) => s.id)).toEqual(expect.arrayContaining(["nextjs", "react-vite", "vue-vite", "svelte", "static", "tauri", "swiftui-macos", "fastapi", "chrome-ext", "discord-bot", "any"]));
    // Python single-file targets point at Code Runners
    for (const id of ["single-pygame", "single-tkinter", "single-streamlit"]) expect(stackById(id).preview.mode).toBe("runner");
    // what the in-app preview can really render
    expect(stackById("single-html").preview.mode).toBe("live");
    expect(stackById("vue-vite").preview.mode).toBe("build"); // .vue files are not rendered by the Live Preview
    expect(stackById("phaser").preview.note).toMatch(/internet/);
  });
  it("the stack guide carries layout, versions, idioms and the single-file rule", () => {
    const g = stackGuide(stackById("phaser"));
    expect(g).toMatch(/phaser@3\.90\.0/); expect(g).toMatch(/Idioms:/); expect(g).toMatch(/Preview in OmniForge/);
    expect(stackGuide(stackById("single-html"))).toMatch(/SINGLE-FILE DELIVERABLE: the entire app lives in index\.html/);
    for (const s of STACKS) expect(stackGuide(s).length, s.id).toBeLessThan(2_200);
  });
});

describe("preview detection for catalogue outputs", () => {
  it("does not hand non-React JSX frameworks to the React previewer", () => {
    expect(detectPreview([{ path: "package.json", lang: "json", content: '{"dependencies":{"solid-js":"1.9.0"}}' }, { path: "src/App.tsx", lang: "tsx", content: "x" }])).toBe("code-only");
    expect(detectPreview([{ path: "package.json", lang: "json", content: '{"dependencies":{"react":"19.0.0"}}' }, { path: "src/App.tsx", lang: "tsx", content: "x" }])).toBe("react");
  });
  it("a lone App.jsx gets an entry so the single React component previews", () => {
    const p = planSandpack({ "App.jsx": "export default function App(){ return <h1>Hi</h1> }" });
    expect(p.files[p.entry]).toMatch(/createRoot/); expect(p.files[p.entry]).toMatch(/from "\.\/App\.jsx"/);
    expect(planSandpack({ "src/main.tsx": "x" }).entry).toBe("/src/main.tsx");
  });
});

describe("framework pack builder (recorded GitHub fixture: pmndrs/zustand)", () => {
  it("selects README, manifest, types, API entry + re-exports, docs and examples from the real tree", () => {
    const tree = (FIX.responses["GET https://api.github.com/repos/pmndrs/zustand/git/trees/e76346b36c1e29e4de747996748fda3b22cda6d9?recursive=1"]!.body as { tree: { path: string; type: string; size?: number }[] }).tree;
    const sel = selectPackPaths(tree);
    expect(sel.find((s) => s.kind === "readme")?.path).toBe("README.md");
    expect(sel.find((s) => s.kind === "manifest")?.path).toBe("package.json");
    expect(sel.filter((s) => s.kind === "api").map((s) => s.path)).toContain("src/index.ts");
    expect(sel.filter((s) => s.kind === "example").every((s) => /^examples\//.test(s.path))).toBe(true);
    expect(sel.some((s) => /\.png|\.jpg|pnpm-lock|\.github\//.test(s.path))).toBe(false);
    expect(reexportTargets("src/index.ts", "export * from './vanilla.ts'\nexport * from './react.ts'\n", (p) => tree.some((t) => t.path === p))).toEqual(["src/vanilla.ts", "src/react.ts"]);
  });
  it("builds a capped pack with version, licence and API surface, using only recorded requests", async () => {
    const log: string[] = [];
    const p = await fetchFrameworkPack("https://github.com/pmndrs/zustand", { fetch: replay(log), now: () => "2026-12-07T00:00:00.000Z" });
    expect(log.every((k) => FIX.responses[k])).toBe(true);
    expect(p.repo).toBe("pmndrs/zustand"); expect(p.version).toBe("5.1.0"); expect(p.license).toBe("MIT");
    expect(p.sha).toBe("e76346b36c1e29e4de747996748fda3b22cda6d9");
    expect(p.files.map((f) => f.path)).toEqual(expect.arrayContaining(["README.md", "package.json", "src/index.ts", "src/vanilla.ts", "src/react.ts"]));
    expect(p.api.some((a) => /createStore/.test(a))).toBe(true);
    expect(p.api.some((a) => /export function useStore|export const create/.test(a))).toBe(true);
    expect(p.bytes).toBeLessThanOrEqual(120_000);
    for (const f of p.files) expect(f.text.length).toBeLessThanOrEqual(16_000);
    // a tighter cap is respected too
    const small = await fetchFrameworkPack("pmndrs/zustand", { fetch: replay(), limits: { maxBytes: 8_000, maxFileChars: 3_000 } });
    expect(small.bytes).toBeLessThanOrEqual(8_000); expect(small.skipped.some((s) => /cap/.test(s.reason)) || small.files.some((f) => f.truncated)).toBe(true);
  });
  it("reports errors honestly (not found, rate limit, non-GitHub)", async () => {
    const f404 = (async () => new Response("{}", { status: 404 })) as typeof fetch;
    await expect(fetchFrameworkPack("nobody/nothing", { fetch: f404 })).rejects.toThrow(/not found/);
    const f403 = (async () => new Response('{"message":"API rate limit exceeded"}', { status: 403 })) as typeof fetch;
    await expect(fetchFrameworkPack("a/b", { fetch: f403 })).rejects.toThrow(/rate limit/);
    await expect(fetchFrameworkPack("https://gitlab.com/a/b", { fetch: f404 })).rejects.toThrow(/GitHub/);
  });
  it("extracts API lines from TS, Rust and Python", () => {
    expect(extractApi("a.d.ts", "export declare function create<T>(x: T): T;\nconst hidden = 1;\nexport interface Foo {\n")).toEqual(["export declare function create<T>(x: T): T;", "export interface Foo"]);
    expect(extractApi("lib.rs", "pub fn run() {}\nfn private() {}\npub struct App;")).toEqual(["pub fn run() {}", "pub struct App;"]);
    expect(extractApi("x.py", "def go():\n  pass\ndef _p():\nclass Game:")).toEqual(["def go():", "class Game:"]);
  });
});

describe("remake prompt assembly", () => {
  let fx: ReturnType<typeof createFixture>; let inv: Investigation; let pack: FrameworkPack;
  beforeAll(async () => { fx = createFixture(); const base = await fx.listen(); inv = await investigate({ targets: [base + "/"], allowPrivate: true, config: { delayMs: 0 } }); pack = await fetchFrameworkPack("pmndrs/zustand", { fetch: replay() }); }, 60_000);
  afterAll(() => fx.close());

  it("maps fidelity onto the existing rebuild modes", () => {
    expect(FIDELITIES.map((f) => [f.id, f.mode])).toEqual([["pixel", "visual"], ["functional", "functional"], ["modernised", "modernized"], ["enhanced", "enhanced"]]);
  });
  it("single-file target: one-file scaffold, stack hints and pack passages in the prompts, cites, size caps", () => {
    const r = buildRemakePlan({ inv, stackId: "single-html", fidelity: "pixel", packs: [pack], packBudget: 6_000 });
    expect(validateGraph(r.tasks)).toEqual([]);
    expect(r.mode).toBe("visual");
    expect(r.tasks[1]!.acceptance).toEqual(["file_exists:index.html"]); // no README / package.json for single-file outputs
    const scaffoldPrompt = r.tasks[1]!.inputs.join("\n");
    expect(scaffoldPrompt).toMatch(/SINGLE-FILE DELIVERABLE/);
    expect(scaffoldPrompt).toMatch(/Target stack: Single HTML file/);
    expect(scaffoldPrompt).toMatch(/FRAMEWORK REFERENCE PACKS/); expect(scaffoldPrompt).toMatch(/\[pack:pmndrs\/zustand\//);
    expect(r.tasks[0]!.inputs.join("\n")).toMatch(/\[pack:pmndrs\/zustand\//); // the spec writer sees them too
    expect(r.cites.length).toBeGreaterThan(0);
    for (const c of r.cites) expect(pack.files.map((f) => f.path)).toContain(c.path);
    expect(r.references.length).toBeLessThanOrEqual(6_000 + 600);
    for (const t of r.tasks) expect(t.inputs.join("\n").length, t.objective.slice(0, 40)).toBeLessThan(70_000);
    // the test task does not add files to a single-file deliverable
    expect(r.tasks.find((t) => t.role === "testing")!.objective).toMatch(/do not add test files/);
  });
  it("features to keep narrow the plan; enhanced carries improvements; no packs means no pack block", () => {
    const keep = [inv.features[0]!.id];
    const r = buildRemakePlan({ inv, stackId: "phaser", fidelity: "enhanced", featureIds: keep, improvements: "add a high-score table" });
    expect(r.tasks.filter((t) => /Implement the “/.test(t.objective))).toHaveLength(1);
    expect(r.tasks[0]!.objective).toMatch(/high-score table/);
    expect(r.tasks[1]!.inputs.join("\n")).toMatch(/phaser@3\.90\.0/);
    expect(r.tasks.some((t) => t.inputs.join("").includes("FRAMEWORK REFERENCE PACKS"))).toBe(false);
    expect(() => buildRemakePlan({ inv, stackId: "phaser", fidelity: "functional", featureIds: [] })).toThrow(/at least one feature/);
  });
  it("the shared rebuild planner still produces README-checked scaffolds for multi-file stacks", () => {
    for (const s of STACKS.filter((x) => !x.singleFile)) {
      const plan = buildRebuildPlan({ inv, mode: "functional", stackId: s.id });
      for (const f of s.files) expect(plan[1]!.acceptance, s.id).toContain(`file_exists:${f}`);
      expect(plan[1]!.acceptance, s.id).toContain("file_exists:README.md");
    }
  });
});

describe("screenshot → investigation", () => {
  it("parses a fenced JSON description and builds an inferred, plannable investigation", () => {
    const spec = parseScreenshotSpec('Sure!\n```json\n{"title":"Todo","summary":"A todo list","layout":"header, list, input","colors":["#ff0000","blue"],"fonts":["Inter"],"texts":["Add task"],"features":[{"name":"Add task","description":"type and press enter"}]}\n```');
    expect(spec.title).toBe("Todo"); expect(spec.colors).toEqual(["#ff0000"]); expect(spec.features).toHaveLength(1);
    const inv = investigationFromScreenshot({ name: "Todo", imageName: "todo.png", spec, model: "vision-x" });
    expect(inv.features[0]!.provenance).toBe("inferred");
    expect(inv.limitations[0]).toMatch(/vision-x/);
    const r = buildRemakePlan({ inv, stackId: "single-react", fidelity: "functional" });
    expect(validateGraph(r.tasks)).toEqual([]);
    expect(r.tasks[0]!.inputs.join("\n")).toMatch(/Add task/);
    expect(parseScreenshotSpec("not json at all").summary).toBe("not json at all");
  });
});

describe("GitHub: push to a new branch without a pull request", () => {
  function fakeGh(existing: Record<string, string> = { main: "basesha" }) {
    const calls: { method: string; path: string; body?: any }[] = [];
    const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const u = new URL(String(input)); const method = init?.method ?? "GET"; const body = init?.body ? JSON.parse(String(init.body)) : undefined; calls.push({ method, path: u.pathname, body });
      const j = (s: number, o: unknown) => new Response(JSON.stringify(o), { status: s });
      const ref = /\/git\/ref\/heads\/(.+)$/.exec(u.pathname);
      if (method === "GET" && ref) { const n = decodeURIComponent(ref[1]!); return existing[n] ? j(200, { object: { sha: existing[n] } }) : j(404, { message: "Not Found" }); }
      if (method === "GET" && /\/git\/commits\//.test(u.pathname)) return j(200, { tree: { sha: "basetree" } });
      if (method === "POST" && u.pathname.endsWith("/git/blobs")) return j(201, { sha: `blob${calls.length}` });
      if (method === "POST" && u.pathname.endsWith("/git/trees")) return j(201, { sha: "tree1" });
      if (method === "POST" && u.pathname.endsWith("/git/commits")) return j(201, { sha: "commit1" });
      if (method === "POST" && u.pathname.endsWith("/git/refs")) return j(201, {});
      return j(500, { message: "unexpected" });
    }) as typeof fetch;
    return { calls, o: { token: "t", fetch: f } };
  }
  it("creates only the new branch ref, parented on base, never PATCHing anything", async () => {
    const g = fakeGh();
    const r = await pushBranch(g.o, "octo/demo", { files: [{ path: "index.html", data: "<h1>x</h1>" }], branch: "remake/x", base: "main", message: "Remake" });
    expect(r.sha).toBe("commit1"); expect(r.url).toBe("https://github.com/octo/demo/tree/remake/x");
    expect(g.calls.some((c) => c.method === "PATCH" || c.method === "PUT")).toBe(false);
    expect(g.calls.filter((c) => c.path.endsWith("/git/refs")).map((c) => c.body.ref)).toEqual(["refs/heads/remake/x"]);
    expect(g.calls.find((c) => c.path.endsWith("/git/commits") && c.method === "POST")!.body.parents).toEqual(["basesha"]);
    expect(g.calls.some((c) => /pulls/.test(c.path))).toBe(false);
  });
  it("refuses the base branch, an existing branch, a missing base and bad names — before any write", async () => {
    for (const [p, re] of [[{ branch: "main", base: "main" }, /differ/], [{ branch: "bad name", base: "main" }, /spaces/], [{ branch: "exists", base: "main" }, /already exists/], [{ branch: "new", base: "nope" }, /does not exist/]] as const) {
      const g = fakeGh({ main: "basesha", exists: "x" });
      await expect(pushBranch(g.o, "octo/demo", { files: [{ path: "a", data: "b" }], message: "m", ...p })).rejects.toThrow(re);
      expect(g.calls.filter((c) => c.method !== "GET")).toEqual([]);
    }
  });
});
