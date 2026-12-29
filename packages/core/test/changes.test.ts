import { describe, expect, it } from "vitest";
import { earlierVersions, sameTarget, targetKey, versionsOf } from "../src/analyze/changes";
import type { Investigation, Page, TargetKind } from "../src/schema";

const T0 = "2026-12-01T10:00:00.000Z", T1 = "2026-12-20T10:00:00.000Z";
type Over = Partial<Omit<Investigation, "targets" | "config">> & { target?: string; kind?: TargetKind; targets?: Investigation["targets"]; config?: Partial<Investigation["config"]> };
const inv = (o: Over = {}): Investigation => {
  const { target = "https://shop.test/", kind = "url", config, ...rest } = o;
  return {
    id: "a", name: "Shop", targets: [{ id: "t", kind, value: target, addedAt: T0 }], status: "done", startedAt: T0, progress: 1,
    pages: [], assets: [], technologies: [], files: [], dependencies: [], endpoints: [], features: [], findings: [], evidence: [], graph: { nodes: [], edges: [] },
    coverage: { score: 1, checks: [] }, limitations: [], questions: [], log: [], ...rest,
    config: { mode: "domain", maxDepth: 3, maxPages: 50, render: false, deobfuscate: false, fetchAssets: true, inspectExternal: false, identifyLibraries: true, ...config } as Investigation["config"],
  };
};
const page = (path: string, o: Partial<Page> = {}): Page => ({
  id: `pg${path}`, url: `https://shop.test${path}`, status: 200, title: "Shop", depth: 0, contentType: "text/html", bytes: 10, hash: `h-${path}-${o.text ?? ""}-${o.title ?? ""}`, ms: 1, discoveredVia: "link",
  links: [], scripts: [], styles: [], images: [], forms: [], headings: [], landmarks: [], meta: {}, interactive: { buttons: 0, inputs: 0, dialogs: 0, links: 0 }, a11y: { imagesWithoutAlt: 0, inputsWithoutLabel: 0, hasLang: true, hasMain: true }, ...o,
});

describe("the same target", () => {
  const same = (a: string, b: string, kind: TargetKind = "url") => sameTarget(inv({ target: a, kind }), inv({ target: b, kind }));
  it("ignores scheme, www, default port, case of the host, trailing slash, fragment, tracking parameters and parameter order", () => {
    expect(same("https://Shop.test/", "http://www.shop.test:80")).toBe(true);
    expect(same("https://shop.test/a/?b=2&a=1#x", "https://shop.test/a?a=1&b=2&utm_source=mail")).toBe(true);
    expect(same("shop.test", "https://shop.test/")).toBe(true);
  });
  it("keeps different hosts, ports, paths and parameters apart", () => {
    for (const [a, b] of [["https://shop.test/", "https://blog.shop.test/"], ["https://shop.test/", "https://shop.test:8443/"], ["https://shop.test/a", "https://shop.test/A"], ["https://shop.test/?p=1", "https://shop.test/?p=2"], ["https://shop.test/", "https://shop.test/about"]] as const) expect(same(a, b), `${a} ${b}`).toBe(false);
  });
  it("a repository is the same whatever the form, branch or case; a subfolder is not", () => {
    expect(same("https://github.com/Own/Repo", "own/repo#dev", "repo")).toBe(true);
    expect(same("https://github.com/own/repo/tree/v1", "git@github.com:own/repo.git", "repo")).toBe(true);
    expect(same("https://github.com/own/repo/tree/main/packages/a", "own/repo", "repo")).toBe(false);
    expect(same("https://github.com/own/repo", "https://gitlab.com/own/repo", "repo")).toBe(false);
  });
  it("a file or package is the same by name without its version; a generic name must match exactly; a count is no identity", () => {
    expect(same("shopper-1.2.3.apk", "Shopper-v1.3.0-rc1 (2).apk", "archive")).toBe(true);
    expect(sameTarget(inv({ target: "shopper-1.2.3.apk", kind: "archive" }), inv({ target: "shopper-1.3.0.apk", kind: "package" }))).toBe(true);
    expect(same("app-1.0.apk", "app-2.0.apk", "archive")).toBe(false);
    expect(same("app.apk", "app.apk", "archive")).toBe(true);
    expect(same("3 files", "3 files", "folder")).toBe(false);
    expect(same("shopper.apk", "shopper.ipa", "archive")).toBe(false);
    expect(sameTarget(inv({ target: "shop.test", kind: "url" }), inv({ target: "shop.test", kind: "folder" }))).toBe(false);
  });
  it("several addresses match as a set, and nothing or rubbish never matches", () => {
    const many = (...v: string[]) => inv({ targets: v.map((value, i) => ({ id: String(i), kind: "urls" as const, value, addedAt: T0 })) });
    expect(sameTarget(many("https://a.test", "https://b.test"), many("https://b.test/", "https://a.test/"))).toBe(true);
    expect(sameTarget(many("https://a.test", "https://b.test"), many("https://a.test"))).toBe(false);
    for (const bad of [inv({ targets: [] }), { ...inv(), targets: undefined }, { ...inv(), targets: [null, { value: 7 }] }, inv({ target: "http://[" })] as never[]) { expect(targetKey(bad)).toBeUndefined(); expect(sameTarget(bad, bad)).toBe(false); }
  });
  it("lists the versions of one target oldest first, and the usable earlier ones newest first", () => {
    const p = [page("/")];
    const all = [inv({ id: "3", startedAt: "2026-12-03", pages: p }), inv({ id: "1", startedAt: "2026-12-01", pages: p }), inv({ id: "x", target: "https://other.test", startedAt: "2026-12-02" }), inv({ id: "2", startedAt: "2026-12-02", target: "http://www.shop.test", pages: p }), inv({ id: "r", startedAt: "2026-12-02T01", status: "running" }), inv({ id: "c", startedAt: "2026-12-02T02", status: "cancelled", pages: [page("/", { hash: "" })] })];
    expect(versionsOf(all[0]!, all).map((i) => i.id)).toEqual(["1", "2", "r", "c", "3"]);
    expect(versionsOf("https://shop.test", all).map((i) => i.id)).toEqual(["1", "2", "r", "c", "3"]);
    expect(earlierVersions(all[0]!, all).map((i) => i.id)).toEqual(["2", "1"]);
    expect(earlierVersions(all[1]!, all)).toEqual([]);
  });
});
