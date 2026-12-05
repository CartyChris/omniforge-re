import { describe, expect, it } from "vitest";
import { investigationInsights, rebuildReadiness, type Investigation } from "../src/index";

const spec = (purpose: string, inputs: string[] = []) => ({ purpose, inputs, outputs: [], states: [], transitions: [], dependencies: [], errorStates: [], accessibility: [], hypotheses: [] });
const page = (id: string, depth: number) => ({ id, url: `https://x.test/${id}`, depth, status: 200, title: id, contentType: "text/html", bytes: 1, hash: "h", ms: 1, discoveredVia: "link", links: [], scripts: [], styles: [], images: [], forms: [], headings: [], landmarks: [], meta: {}, interactive: { buttons: 0, inputs: 0, dialogs: 0, links: 0 } });
const ev = (id: string, kind: string) => ({ id, kind, method: "m", source: "s", timestamp: "t", confidence: 1, summary: "s" });

function make(): Investigation {
  return {
    id: "i1", name: "Synthetic", targets: [], config: {} as Investigation["config"], status: "done", startedAt: "2026-01-01T00:00:00Z", progress: 1,
    pages: [page("a", 0), page("b", 1), page("c", 1), page("d", 3)],
    assets: Array.from({ length: 12 }, (_, i) => ({ id: `as${i}`, url: `https://x.test/a${i}.js`, kind: i % 2 ? "script" : "image", bytes: (i + 1) * 1000, fetched: true, referencedBy: [] }))
      .concat([{ id: "nob", url: "https://x.test/nobytes.css", kind: "style", fetched: false, referencedBy: [] } as never]),
    technologies: [
      { name: "React", category: "JavaScript frameworks", confidence: 0.9, evidence: [] },
      { name: "Vue", category: "JavaScript frameworks", confidence: 0.5, evidence: [] },
      { name: "Nginx", category: "Web servers", confidence: 1, evidence: [], version: "1.25" },
    ],
    files: [
      { path: "a.ts", language: "ts", bytes: 1, lines: 1, hash: "h", provenance: "recovered", origin: "map" },
      { path: "b.ts", language: "ts", bytes: 1, lines: 1, hash: "h", provenance: "reconstructed", origin: "bundle" },
    ],
    dependencies: [],
    endpoints: [
      { url: "/api/a", method: "get", kind: "rest", foundIn: "x", evidence: "e" },
      { url: "/api/b", method: "POST", kind: "rest", foundIn: "x", evidence: "e" },
      { url: "/graphql", kind: "graphql", foundIn: "x", evidence: "e" },
    ],
    features: [
      { id: "f1", name: "Nav", category: "nav", description: "", pages: [], files: [], evidence: [], confidence: 1, provenance: "inferred", spec: spec("Navigate", ["click"]) },
      { id: "f2", name: "Search", category: "search", description: "", pages: [], files: [], evidence: [], confidence: 1, provenance: "inferred", spec: spec("") },
    ],
    findings: [
      { id: "x1", area: "security", severity: "high", title: "", detail: "", evidence: [] },
      { id: "x2", area: "security", severity: "low", title: "", detail: "", evidence: [] },
      { id: "x3", area: "performance", severity: "medium", title: "", detail: "", evidence: [] },
      { id: "x4", area: "seo", severity: "info", title: "", detail: "", evidence: [] },
      { id: "x5", area: "seo", severity: "info", title: "", detail: "", evidence: [] },
    ],
    evidence: [ev("e1", "observed"), ev("e2", "observed"), ev("e3", "recovered"), ev("e4", "inferred")] as Investigation["evidence"],
    graph: { nodes: [], edges: [] },
    coverage: { score: 0.5, checks: [
      { id: "c1", label: "", status: "done", detail: "" }, { id: "c2", label: "", status: "done", detail: "" },
      { id: "c3", label: "", status: "partial", detail: "" }, { id: "c4", label: "", status: "skipped", detail: "" }, { id: "c5", label: "", status: "unavailable", detail: "" },
    ] },
    limitations: [], questions: [], log: [],
  } as unknown as Investigation;
}

describe("investigationInsights", () => {
  const ins = investigationInsights(make());

  it("counts coverage checks", () => {
    expect(ins.coverage).toEqual({ score: 0.5, done: 2, partial: 1, skipped: 1, unavailable: 1, total: 5 });
  });

  it("tabulates findings by severity × area", () => {
    expect(ins.findings.total).toBe(5);
    expect(ins.findings.bySeverity).toEqual({ high: 1, medium: 1, low: 1, info: 2 });
    const sec = ins.findings.matrix.find((m) => m.area === "security")!;
    expect(sec.counts).toEqual({ high: 1, medium: 0, low: 1, info: 0 });
    expect(sec.total).toBe(2);
    expect(ins.findings.matrix.find((m) => m.area === "seo")!.counts.info).toBe(2);
    expect(ins.findings.matrix.find((m) => m.area === "accessibility")!.total).toBe(0);
    expect(ins.findings.matrix).toHaveLength(6);
  });

  it("groups technologies by category with confidence", () => {
    expect(ins.technologies.map((t) => t.category)).toEqual(["JavaScript frameworks", "Web servers"]);
    expect(ins.technologies[0]!.items.map((i) => i.name)).toEqual(["React", "Vue"]);
    expect(ins.technologies[0]!.avgConfidence).toBeCloseTo(0.7);
    expect(ins.technologies[1]!.items[0]).toEqual({ name: "Nginx", confidence: 1, version: "1.25" });
  });

  it("builds a page depth histogram including empty depths", () => {
    expect(ins.depth).toEqual([{ depth: 0, count: 1 }, { depth: 1, count: 2 }, { depth: 2, count: 0 }, { depth: 3, count: 1 }]);
  });

  it("counts endpoint methods and kinds", () => {
    expect(ins.endpoints.total).toBe(3);
    expect(ins.endpoints.methods).toEqual([{ method: "ANY", count: 1 }, { method: "GET", count: 1 }, { method: "POST", count: 1 }]);
    expect(ins.endpoints.kinds).toEqual([{ kind: "rest", count: 2 }, { kind: "graphql", count: 1 }]);
  });

  it("counts evidence by every kind", () => {
    expect(ins.evidence.total).toBe(4);
    expect(Object.fromEntries(ins.evidence.byKind.map((k) => [k.kind, k.count]))).toEqual({ observed: 2, recovered: 1, dynamic: 0, reconstructed: 0, inferred: 1, unavailable: 0 });
  });

  it("lists the 10 heaviest assets, heaviest first, skipping unknown sizes", () => {
    expect(ins.heaviestAssets).toHaveLength(10);
    expect(ins.heaviestAssets[0]).toEqual({ url: "https://x.test/a11.js", kind: "script", bytes: 12000 });
    expect(ins.heaviestAssets[9]!.bytes).toBe(3000);
  });

  it("computes rebuild readiness from the documented formula", () => {
    // 30·0.5 + 25·(1/2) + 20·(1/2) + 15·(3/5) + 10·(6/10) = 15 + 12.5 + 10 + 9 + 6 = 52.5 → 53
    expect(ins.readiness.reasons.map((r) => [r.id, r.points, r.max])).toEqual([["coverage", 15, 30], ["specs", 12.5, 25], ["source", 10, 20], ["endpoints", 9, 15], ["content", 6, 10]]);
    expect(ins.readiness.score).toBe(53);
  });

  it("readiness moves in the expected direction", () => {
    const base = rebuildReadiness(make()).score;
    const moreCov = make(); moreCov.coverage.score = 0.9;
    expect(rebuildReadiness(moreCov).score).toBeGreaterThan(base);
    const lessCov = make(); lessCov.coverage.score = 0.1;
    expect(rebuildReadiness(lessCov).score).toBeLessThan(base);
    const allSpecced = make(); allSpecced.features[1]!.spec = spec("Find things", ["query"]);
    expect(rebuildReadiness(allSpecced).score).toBeGreaterThan(base);
    const noFeatures = make(); noFeatures.features = [];
    expect(rebuildReadiness(noFeatures).score).toBeLessThan(base);
  });

  it("handles an empty investigation", () => {
    const empty = { ...make(), pages: [], assets: [], technologies: [], files: [], endpoints: [], features: [], findings: [], evidence: [], coverage: { score: 0, checks: [] } } as Investigation;
    const e = investigationInsights(empty);
    expect(e.readiness.score).toBe(0);
    expect(e.depth).toEqual([]);
    expect(e.heaviestAssets).toEqual([]);
  });
});
