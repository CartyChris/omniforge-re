import { describe, expect, it } from "vitest";
import { changesMarkdown, earlierVersions, numberSpans, numberRuns, sameTarget, targetKey, together, versionsOf, whatChanged, type ChangeReport } from "../src/analyze/changes";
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

/* ------------------------------ what changed ------------------------------ */

const site = (o: Over = {}) => inv({ pages: [page("/")], ...o });
const later = (o: Over = {}) => site({ id: "b", startedAt: T1, ...o });
const ev = (id: string, source: string, method = "http-get", summary = "") => ({ id, kind: "observed" as const, method, source, timestamp: T0, confidence: 1, summary });
const asset = (path: string, o: Partial<Investigation["assets"][number]> = {}) => ({ id: path, url: path.startsWith("http") ? path : `https://shop.test${path}`, kind: "script" as const, fetched: true, bytes: 1000, hash: path, referencedBy: ["https://shop.test/"], ...o });
const finding = (title: string, o: Partial<Investigation["findings"][number]> = {}) => ({ id: title, area: "security" as const, severity: "medium" as const, title, detail: "", evidence: [], ...o });
const texts = (r: ChangeReport, area?: string) => r.items.filter((i) => !area || i.area === area).map((i) => i.text);
const all = (r: ChangeReport) => JSON.stringify(r);

describe("several runs in a list", () => {
  it("numbers the runs of each target and moves runs of one target next to each other, keeping the given order otherwise", () => {
    const p = [page("/")]; const l = [inv({ id: "s3", startedAt: "2026-12-05", pages: p }), inv({ id: "o1", target: "https://other.test", startedAt: "2026-12-04" }), inv({ id: "s1", startedAt: "2026-12-01", pages: p }), inv({ id: "n1", target: "3 files", kind: "folder", startedAt: "2026-12-02" }), inv({ id: "n2", target: "3 files", kind: "folder", startedAt: "2026-12-03" }), inv({ id: "s2", startedAt: "2026-12-02", status: "error" })];
    expect(together(l).map((i) => i.id)).toEqual(["s3", "s1", "s2", "o1", "n1", "n2"]);
    const n = numberRuns(l); expect(n.get("s3")).toEqual({ run: 3, of: 3, compare: true }); expect(n.get("s2")).toEqual({ run: 2, of: 3, compare: true }); expect(n.get("s1")).toEqual({ run: 1, of: 3, compare: false }); expect(n.has("o1")).toBe(false); expect(n.has("n1")).toBe(false);
  });
});

describe("whatChanged: page copy", () => {
  const copy = (before: string, after: string, o: Partial<Page> = {}) => whatChanged(site({ pages: [page("/pricing", { text: before, ...o })], evidence: [ev("e1", "https://shop.test/pricing")] }), later({ pages: [page("/pricing", { text: after, ...o })], evidence: [ev("e2", "https://shop.test/pricing")] }));
  it("a changed price comes first, with before, after and evidence from both runs", () => {
    const r = copy("# Plans\n\nPro costs $10 a month\n\nOld words", "# Plans\n\nPro costs $12 a month\n\nNew words");
    expect(r.items[0]).toMatchObject({ area: "price", action: "changed", level: "high", text: "Price text changed on /pricing: $10 → $12", before: "Pro costs $10 a month", after: "Pro costs $12 a month", pages: ["/pricing"], evidence: { before: ["e1"], after: ["e2"] } });
    expect(r.items[1]).toMatchObject({ area: "text", text: "Text changed on /pricing: 1 line added, 1 removed", lines: [{ kind: "-", text: "Old words" }, { kind: "+", text: "New words" }] });
    expect(r.summary).toBe("2 changes: 1 price, 1 text.");
  });
  it("names new and removed headings, and shows link text rather than Markdown", () => {
    const r = copy("## Terms\n\nRead \\[the\\] [guide](/guide?token=1)", "## Refunds\n\nRead \\[the\\] [guide](/guide?token=2)");
    expect(r.items).toHaveLength(1);
    expect(r.items[0]!.lines).toEqual([{ kind: "-", text: "Heading: Terms" }, { kind: "+", text: "Heading: Refunds" }]);
  });
  it("numbers alone (a counter, a date) rank low", () => {
    const r = copy("Joined by 1,204 people", "Joined by 1,391 people");
    expect(r.items).toHaveLength(1); expect(r.items[0]).toMatchObject({ area: "text", level: "info", text: "Only numbers changed in a line on /pricing: 1,204 → 1,391" });
  });
  it("the same change on several pages is one item", () => {
    const pages = (t: string) => ["/", "/a", "/b"].map((p) => page(p, { text: `About ${p}\n\n${t}` }));
    const r = whatChanged(site({ pages: pages("© Old Ltd") }), later({ pages: pages("© New Ltd") }));
    expect(r.items).toHaveLength(1); expect(r.items[0]).toMatchObject({ pages: ["/", "/a", "/b"], text: "Text changed on 3 pages: 1 line added, 1 removed" });
  });
  it("text cut off at the stored length does not read as added or removed at the end", () => {
    const o = { textTruncated: true }; const r = copy("One\n\nTwo\n\nThree", "Zero\n\nOne\n\nTwo", o);
    expect(r.items.map((i) => i.lines)).toEqual([[{ kind: "+", text: "Zero" }]]);
    expect(r.limits.join()).toMatch(/only the first part/i);
  });
  it("falls back to headings when an older analysis kept no text, and says nothing about text it does not have", () => {
    const h = (text: string) => [{ level: 1, text }];
    expect(texts(whatChanged(site({ pages: [page("/", { headings: h("Hi") })] }), later({ pages: [page("/", { headings: h("Hello") })] })), "text")).toEqual(["Text changed on /: 1 line added, 1 removed"]);
    expect(whatChanged(site({ pages: [page("/", { headings: h("Hi") })] }), later({ pages: [page("/", { headings: h("Hi"), text: "# Hi\n\nMore" })] })).items).toEqual([]);
  });
  it("marks prices and numbers inside a line", () => {
    expect(numberSpans("Pro: $1,200.50 for 3 seats, or 15 €.")).toEqual([{ text: "Pro: " }, { text: "$1,200.50", kind: "price" }, { text: " for " }, { text: "3", kind: "number" }, { text: " seats, or " }, { text: "15 €", kind: "price" }, { text: "." }]);
    expect(numberSpans("")).toEqual([]); expect(numberSpans("v2 of B2B").map((x) => x.text).join("")).toBe("v2 of B2B");
  });
});

describe("whatChanged: pages, titles, navigation and forms", () => {
  it("reports title, description, social and noindex changes", () => {
    const r = whatChanged(site({ pages: [page("/", { title: "Old", meta: { description: "d1", "og:title": "o1", "csrf-token": "x" } })] }), later({ pages: [page("/", { title: "New", meta: { description: "d2", "og:title": "o2", robots: "noindex", "csrf-token": "y", "content-security-policy": "default-src *" } })] }));
    expect(r.items[0]).toMatchObject({ level: "high", text: "/ now asks search engines not to list it (noindex)" });
    expect(texts(r)).toEqual(expect.arrayContaining(["Page title changed on /", "Page description changed on /", "Social preview changed on /: og:title", "Content security policy (in the page) added on /"]));
    expect(all(r)).not.toMatch(/csrf/);
  });
  it("reads navigation from the stored copy: added, removed and re-pointed items, once for the whole site", () => {
    const nav = (x: string) => `[header]\n\n[nav]\n${x}\n\n[main]\n\n# Hi`; const pages = (x: string) => [page("/", { text: nav(x) }), page("/a", { text: nav(x) })];
    const r = whatChanged(site({ pages: pages("[Home](/) [Blog](/blog) [Help](/help)") }), later({ pages: pages("[Home](/) [Pricing](/pricing) [Help](/support)") }));
    expect(r.items).toHaveLength(1);
    expect(r.items[0]).toMatchObject({ area: "navigation", text: "Navigation changed on 2 pages: added Pricing; removed Blog; Help now goes to /support" });
  });
  it("copy after a nav without a landmark still counts as copy", () => {
    const r = whatChanged(site({ pages: [page("/", { text: "[nav]\n- [Home](/)\n\nFirst words" })] }), later({ pages: [page("/", { text: "[nav]\n- [Home](/)\n\nOther words" })] }));
    expect(texts(r)).toEqual(["Text changed on /: 1 line added, 1 removed"]);
  });
  it("compares forms field by field; a new password field matters more", () => {
    const form = (...fields: [string, string, boolean][]) => [{ action: "https://shop.test/api/join?x=1", method: "post", fields: fields.map(([name, type, required]) => ({ name, type, required })) }];
    const r = whatChanged(site({ pages: [page("/join", { forms: form(["email", "email", false], ["fax", "text", false]) })] }), later({ pages: [page("/join", { forms: [...form(["email", "email", true], ["pw", "password", true]), { action: "https://shop.test/search", method: "get", fields: [] }] })] }));
    expect(texts(r, "form")).toEqual(["Form changed on /join (POST /api/join): added pw (password, required); removed fax; email is now required", "New form on /join: GET /search"]);
    expect(r.items[0]!.level).toBe("medium");
  });
});

describe("whatChanged: never more than both runs saw", () => {
  const pages = (...p: string[]) => p.map((x) => page(x));
  it("a page that now answers 404 is gone; one that was simply not reached may still exist", () => {
    const r = whatChanged(site({ pages: pages("/", "/old", "/quiet") }), later({ pages: [page("/"), page("/old", { status: 404 })] }));
    const behind = whatChanged(site({ pages: [page("/"), page("/old", { links: ["https://shop.test/quiet"] }), page("/quiet", { links: ["https://shop.test/far"] }), page("/far")] }), later({ pages: [page("/"), page("/old", { status: 404 })] }));
    expect(texts(behind)).toEqual(["Page gone: /old now answers 404"]); expect(behind.notCompared.earlierOnly).toEqual(["/quiet", "/far"]);
    expect(texts(r, "page")).toEqual(["Page gone: /old now answers 404", "Nothing links to /quiet any more, so the later run did not reach it. It may still exist"]);
    expect(texts(whatChanged(site(), later({ pages: pages("/", "/new") })), "page")).toEqual(["New page: /new"]);
  });
  it("different depth, page limit or a run cut short: said first, and unread pages and what was found on them are not called removed", () => {
    const big = { pages: pages("/", "/deep"), endpoints: [{ url: "/api/x", kind: "rest" as const, foundIn: "https://shop.test/deep", evidence: "e" }], thirdParties: [{ host: "t.test", kinds: ["script"], count: 1 }], assets: [asset("https://t.test/x.js", { referencedBy: ["https://shop.test/deep"] })], features: [{ id: "f", name: "Chat", category: "ui", description: "", pages: [], files: [], evidence: ["e9"], confidence: 1, provenance: "inferred" as const, spec: {} as never }], evidence: [ev("e9", "https://shop.test/deep")] };
    for (const [o, re] of [
      [{ config: { maxDepth: 0 } }, /different settings: link depth 3 then, 0 now/],
      [{ findings: [finding("Crawl stopped at the page limit", { area: "architecture", severity: "info" })] }, /page limit/],
      [{ status: "cancelled" as const }, /did not finish/],
      [{ pages: [page("/", { links: ["https://shop.test/deep"] })] }, /1 page of the earlier run was not read by the later run/],
      [{ findings: [finding("1 request(s) failed", { area: "quality", detail: "https://shop.test/deep — timeout" })] }, /not read by the later run/],
    ] as const) {
      const r = whatChanged(site(big), later(o as Over));
      expect(r.items, JSON.stringify(o)).toEqual([]); expect(r.notCompared.earlierOnly).toEqual(["/deep"]); expect(r.limits.join("\n"), JSON.stringify(o)).toMatch(re);
      expect(r.limits.join("\n")).toMatch(/4 other things/);
      // the other way round nothing is called new either
      const back = whatChanged(site(o as Over), later(big)); expect(back.items, JSON.stringify(o)).toEqual([]); expect(back.notCompared.laterOnly).toEqual(["/deep"]);
    }
    // with the same reach they are differences
    expect(texts(whatChanged(site(big), later({ pages: pages("/", "/deep") }))).join("\n")).toMatch(/Endpoint gone: \/api\/x/);
  });
  it("a browser-rendered page is not compared word by word with its plain HTML", () => {
    const r = whatChanged(site({ pages: [page("/", { text: "Loading" })] }), later({ pages: [page("/", { text: "All the content" })], evidence: [ev("e", "https://shop.test/", "headless-render")] }));
    expect(texts(r, "text")).toEqual([]); expect(r.limits[0]).toMatch(/opened in a browser/);
  });
  it("what only a switched-off step could find is not called gone", () => {
    const a = site({ assets: [asset("/app.js")], endpoints: [{ url: "https://shop.test/api/x", kind: "rest", foundIn: "https://shop.test/app.js", evidence: "e" }], designTokens: { variables: { "--a": "1px" }, colors: [], fonts: [] }, technologies: [{ name: "jquery", version: "1.0.0", category: "x", confidence: 1, evidence: ["j"] }], evidence: [ev("j", "https://shop.test/app.js", "retire.js")], libraries: [] });
    expect(whatChanged(a, later({ config: { fetchAssets: false }, assets: [asset("/app.js", { fetched: false })] })).items).toEqual([]);
    expect(texts(whatChanged(a, later({ config: { identifyLibraries: false }, assets: [asset("/app.js")], designTokens: a.designTokens, endpoints: a.endpoints })))).toEqual([]);
  });
  it("a page kept without its content is not compared", () => {
    expect(whatChanged(site({ pages: [page("/", { text: "x", title: "T" })] }), later({ status: "error", pages: [page("/", { hash: "", title: "T" })] })).items).toEqual([]);
  });
});

describe("whatChanged: endpoints, stack, findings and design", () => {
  it("new endpoints and third parties, version changes", () => {
    const e = (url: string, method?: string) => ({ url, method, kind: "rest" as const, foundIn: "https://shop.test/", evidence: `ev-${url}` });
    const t = (name: string, version?: string) => ({ name, version, category: "x", confidence: 1, evidence: [] });
    const r = whatChanged(site({ endpoints: [e("https://shop.test/api/a", "GET")], technologies: [t("React", "18.2.0"), t("Vue", "3.1.0")], dependencies: [{ name: "react", version: "18.2.0", ecosystem: "npm", source: "s" }, { name: "zod", version: "3.1.0", ecosystem: "npm", source: "s" }] }),
      later({ endpoints: [e("https://shop.test/api/a", "get"), e("https://shop.test/api/b", "POST")], thirdParties: [{ host: "pay.test", kinds: ["script"], count: 1 }], technologies: [t("React", "19.0.0"), t("Vue", "3.1.4")], dependencies: [{ name: "react", version: "19.0.0", ecosystem: "npm", source: "s" }, { name: "zod", version: "3.2.0", ecosystem: "npm", source: "s" }] }));
    expect(texts(r)).toEqual(["New third-party service: pay.test", "New endpoint: POST /api/b", "React changed version: 18.2.0 → 19.0.0", "Vue changed version: 3.1.0 → 3.1.4", "zod (npm) changed version: 3.1.0 → 3.2.0"]);
    expect(r.items[1]!.evidence).toEqual({ before: [], after: ["ev-https://shop.test/api/b"] });
  });
  it("matches findings by what they say, not by their count: gone, new, changed and still there", () => {
    const r = whatChanged(site({ findings: [finding("Missing Content-Security-Policy"), finding("3 image(s) without alt attribute", { area: "accessibility" }), finding("Cookie “sid”: no Secure flag; no SameSite attribute", { severity: "low" }), finding("Missing Referrer-Policy", { severity: "info" })] }),
      later({ findings: [finding("Secret-shaped value in a public asset", { severity: "high" }), finding("5 image(s) without alt attribute", { area: "accessibility" }), finding("Cookie “sid”: no SameSite attribute", { severity: "low" }), finding("Missing Referrer-Policy", { severity: "info" })] }));
    expect(r.items[0]).toMatchObject({ level: "high", action: "added", text: "New security finding: Secret-shaped value in a public asset" });
    expect(texts(r, "finding")).toEqual(expect.arrayContaining(["Security finding no longer reported: Missing Content-Security-Policy", "Accessibility finding changed: 3 image(s) without alt attribute → 5 image(s) without alt attribute"]));
    expect(r.items.filter((i) => i.text.includes("Cookie"))).toMatchObject([{ action: "changed" }]);
    expect(r.findings).toMatchObject({ gone: 1, added: 1, changed: 2 }); expect(r.findings.still.map((f) => f.title)).toEqual(["Missing Referrer-Policy"]);
  });
  it("a count that moved because fewer pages were read is not a change", () => {
    const f = (n: number) => [finding(`${n} image(s) without alt attribute`)];
    const r = whatChanged(site({ findings: f(9) }), later({ status: "cancelled", findings: f(2) }));
    expect(r.items).toEqual([]); expect(r.findings).toMatchObject({ changed: 0, still: [{ title: "2 image(s) without alt attribute" }] });
  });
  it("a finding on an unread page is not reported as fixed", () => {
    const r = whatChanged(site({ pages: [page("/"), page("/deep")], findings: [finding("Insecure form", { evidence: ["f1"] })], evidence: [ev("f1", "https://shop.test/deep")] }), later({ config: { maxDepth: 0 } }));
    expect(r.items).toEqual([]); expect(r.findings.gone).toBe(0);
  });
  it("compares design tokens and says nothing about colours past the stored top list", () => {
    const d = (variables: Record<string, string>, colors: string[], fonts: string[]) => ({ variables, colors: colors.map((value) => ({ value, count: 1 })), fonts: fonts.map((value) => ({ value, count: 1 })) });
    const r = whatChanged(site({ designTokens: d({ "--brand": "#111", "--space-2": "8px" }, ["#111"], ["Inter"]) }), later({ designTokens: d({ "--brand": "#222", "--space-2": "12px" }, ["#222"], ["Geist"]) }));
    expect(texts(r, "design")).toEqual(["Fonts changed: added Geist; removed Inter", "Colours changed: added #222; removed #111", "Design variables changed: --brand, --space-2"]);
    expect(r.items.at(-1)!.lines).toEqual([{ kind: "-", text: "--brand: #111" }, { kind: "+", text: "--brand: #222" }, { kind: "-", text: "--space-2: 8px" }, { kind: "+", text: "--space-2: 12px" }]);
    const full = Array.from({ length: 24 }, (_, i) => `#0000${String(i).padStart(2, "0")}`);
    expect(whatChanged(site({ designTokens: d({}, ["#abc", ...full.slice(1)], []) }), later({ designTokens: d({}, full, []) })).items).toEqual([]);
  });
  it("matches bundles by name without their hash and reports real size changes only", () => {
    const r = whatChanged(site({ assets: [asset("/_next/static/chunks/main-0a1b2c3d4e.js", { bytes: 100_000 }), asset("/a/index-BxR2k9aP.js", { bytes: 50_000 }), asset("/homepage.js", { bytes: 9 })] }), later({ assets: [asset("/_next/static/chunks/main-ffb2c3d4e5.js", { bytes: 180_000 }), asset("/a/index-Cq81ZZ_a.js", { bytes: 50_100 }), asset("/homepage.js", { bytes: 9 }), asset("/extra.js")] }));
    expect(texts(r, "asset")).toEqual(["Script size changed: /_next/static/chunks/main-*.js, 97.7 KB → 175.8 KB", "New scripts: 1", "Same name, new content: 1 file"]);
  });
  it("new advisories: tells a changed version from newly published data", () => {
    const lib = (version: string, ids: string[]) => ({ component: "jquery", version, detection: "uri" as const, source: "https://shop.test/", vulnerabilities: ids.map((id) => ({ severity: "high" as const, summary: `about ${id}`, ids: [id], info: [] })) });
    expect(texts(whatChanged(site({ libraries: [lib("1.0.0", ["CVE-1"])] }), later({ libraries: [lib("1.0.0", ["CVE-1", "CVE-2"])] })), "advisory")).toEqual(["An advisory now covers jquery 1.0.0 (CVE-2). The version did not change; the advisory data did"]);
    expect(texts(whatChanged(site({ libraries: [lib("1.0.0", ["CVE-1"])] }), later({ libraries: [lib("2.0.0", ["CVE-3"])] })), "advisory")).toEqual(["Known advisory for jquery 2.0.0: CVE-3", "Advisory no longer applies to jquery: CVE-1"]);
    expect(texts(whatChanged(site(), later({ libraries: [lib("1.0.0", ["CVE-1"])] })), "advisory")).toEqual([]);
  });
});

describe("whatChanged: packages and source", () => {
  const pkg = (o: Over) => inv({ target: "shopper-1.0.0.apk", kind: "archive", ...o });
  it("finds added and removed permissions wherever the package step recorded them", () => {
    const r = whatChanged(pkg({ findings: [finding("Can read contacts", { detail: "android.permission.READ_CONTACTS" })], evidence: [ev("p0", "AndroidManifest.xml", "package-manifest", "android.permission.INTERNET")] }), pkg({ id: "b", startedAt: T1, findings: [finding("Can use the camera", { detail: "android.permission.CAMERA", severity: "high" })], evidence: [ev("p1", "AndroidManifest.xml", "package-manifest", "android.permission.INTERNET"), ev("p2", "Info.plist", "package-manifest", "NSCameraUsageDescription")] }));
    expect(texts(r)).toEqual(["New permission: android.permission.CAMERA", "New permission: NSCameraUsageDescription", "Permission gone: android.permission.READ_CONTACTS"]);
    expect(r.items[1]!.evidence.after).toEqual(["p2"]); expect(r.items[0]!.level).toBe("high");
  });
  it("lists added, removed and changed source files with a diff, and leaves reconstructed ones out", () => {
    const f = (path: string, content: string, provenance: "recovered" | "reconstructed" = "recovered") => ({ path, language: "TypeScript", bytes: content.length, lines: 1, hash: content, provenance, origin: "x", content });
    const r = whatChanged(pkg({ files: [f("a.ts", "one\ntwo"), f("old.ts", "x"), f("r.js", "1", "reconstructed")] }), pkg({ id: "b", startedAt: T1, files: [f("a.ts", "one\nthree"), f("new.ts", "y"), f("r.js", "2", "reconstructed")] }));
    expect(texts(r, "file")).toEqual(["a.ts changed: 1 line added, 1 removed", "New files: new.ts", "Files gone: old.ts"]);
    expect(r.items.find((i) => i.text.startsWith("a.ts"))!.lines).toEqual([{ kind: " ", text: "one" }, { kind: "-", text: "two" }, { kind: "+", text: "three" }]);
  });
});

describe("whatChanged: honesty, order and hostile input", () => {
  it("puts the runs in time order for one target; two different targets are worded as differences", () => {
    const a = site({ pages: [page("/", { text: "$1" })] }), b = later({ pages: [page("/", { text: "$2" })] });
    expect(whatChanged(b, a)).toEqual(whatChanged(a, b));
    const r = whatChanged(b, site({ id: "c", target: "https://other.test/", thirdParties: [{ host: "x.test", kinds: [], count: 1 }] }));
    expect(r.sameTarget).toBe(false); expect(r.earlier.id).toBe("b"); expect(r.limits[0]).toMatch(/two different targets/); expect(texts(r, "third-party")).toEqual(["Third-party service only in the second: x.test"]);
  });
  it("two equal runs: no changes, said plainly", () => {
    const r = whatChanged(site({ pages: [page("/", { text: "Hi" })] }), later({ pages: [page("/", { text: "Hi" })] }));
    expect(r.items).toEqual([]); expect(r.summary).toBe("Nothing changed in what both runs read."); expect(r.limits).toEqual([]);
  });
  it("redacts secret-shaped values everywhere", () => {
    const key = ["ghp", "a1B2".repeat(9)].join("_");
    const r = whatChanged(site({ pages: [page("/", { text: "x", title: "T" })] }), later({ pages: [page("/", { text: `Token ${key}`, title: key, meta: { description: key } })], endpoints: [{ url: `https://u:${"p".repeat(12)}@shop.test/api/${key}`, kind: "rest", foundIn: "https://shop.test/", evidence: "" }], thirdParties: [{ host: key, kinds: [], count: 1 }] }));
    expect(r.items.length).toBeGreaterThan(3); expect(all(r)).not.toContain(key); expect(changesMarkdown(r)).not.toContain(key); expect(all(r)).toContain("[REDACTED");
  });
  it("caps the list, keeps the heaviest and says how many were left out", () => {
    const e = Array.from({ length: 900 }, (_, i) => ({ url: `https://shop.test/api/${i}`, kind: "rest" as const, foundIn: "https://shop.test/", evidence: "" }));
    const r = whatChanged(site(), later({ endpoints: e, thirdParties: [{ host: "top.test", kinds: [], count: 1 }] }));
    expect(r.items.length).toBeLessThanOrEqual(300); expect(r.items.length + r.dropped).toBe(901); expect(r.items[0]!.text).toContain("top.test"); expect(r.total).toBe(901);
  });
  it("ends quickly on very long texts and says what it skipped", () => {
    const long = (s: string) => Array.from({ length: 3000 }, (_, i) => `${s} ${i}`).join("\n"); const pages = (s: string) => Array.from({ length: 60 }, (_, i) => page(`/${i}`, { text: long(s + i) }));
    const t = Date.now(); const r = whatChanged(site({ pages: pages("a") }), later({ pages: pages("b") }));
    expect(Date.now() - t).toBeLessThan(8000); expect(r.limits.join()).toMatch(/too long/); expect(Math.max(...r.items.map((i) => i.lines?.length ?? 0))).toBeLessThanOrEqual(40);
  });
  it("ends quickly on huge lists of the same thing", () => {
    const many = (x: string) => ({
      pages: [page("/", { text: Array.from({ length: 1400 }, (_, i) => `row ${x}${i}`).join("\n") }), ...Array.from({ length: 400 }, (_, i) => page(`/${i}`, { links: Array.from({ length: 200 }, (_, j) => `https://shop.test/${j}`) }))],
      findings: Array.from({ length: 5000 }, (_, i) => finding("Same", { evidence: [`e${x}${i}`] })), evidence: Array.from({ length: 5000 }, (_, i) => ev(`e${x}${i}`, `https://shop.test/${x}/${i}.js`)),
      assets: Array.from({ length: 5000 }, (_, i) => asset(`https://h${x}${i}.test/x.js`, { referencedBy: Array.from({ length: 50 }, (_, j) => `https://shop.test/${j}`) })), thirdParties: Array.from({ length: 5000 }, (_, i) => ({ host: `h${x}${i}.test`, kinds: [], count: 1 })),
    });
    const t = Date.now(); const r = whatChanged(site(many("1")), later(many("2"))); expect(Date.now() - t).toBeLessThan(8000); expect(r.total).toBeGreaterThan(5000);
  });
  it("caps the lines of one change and counts the rest", () => {
    const r = whatChanged(site({ pages: [page("/", { text: "x" })] }), later({ pages: [page("/", { text: `x\n${Array.from({ length: 100 }, (_, i) => `word${"abcdefghij"[i % 10]}${"abcdefghij"[Math.floor(i / 10)]}`).join("\n")}` })] }));
    expect(r.items[0]!.lines).toHaveLength(40); expect(r.items[0]!.moreLines).toBe(60); expect(r.items[0]!.text).toContain("100 lines added");
  });
  it("survives an imported project with fields missing or of the wrong type", () => {
    let x = 7; const rnd = () => (x = (x * 48271) % 2147483647) / 2147483647;
    const junk = [null, undefined, 7, "x", [], {}, [null], [7], [{}], { url: 3 }, "x".repeat(5000), NaN]; const base = later({ pages: [page("/", { text: "a $1\n\nb" })], assets: [asset("/a.js")], endpoints: [{ url: "::", kind: "rest", foundIn: "http://[", evidence: "" }], technologies: [{ name: "A", version: "1", category: "", confidence: 1, evidence: [] }], findings: [finding("x")], evidence: [ev("e", "s")], libraries: [], designTokens: { variables: { a: "1" }, colors: [], fonts: [] } });
    for (let n = 0; n < 400; n++) {
      const m = structuredClone(base) as unknown as Record<string, unknown>; const keys = Object.keys(m);
      for (let i = 0; i < 2; i++) { const k = keys[Math.floor(rnd() * keys.length)]!; const v = m[k]; const j = junk[Math.floor(rnd() * junk.length)];
        if (Array.isArray(v) && v[0] && typeof v[0] === "object" && rnd() < 0.7) { const ks = Object.keys(v[0]); (v[0] as Record<string, unknown>)[ks[Math.floor(rnd() * ks.length)]!] = j; } else m[k] = j; }
      const r = whatChanged(site({ pages: [page("/", { text: "a $2" })] }), m as unknown as Investigation); expect(Array.isArray(r.items)).toBe(true); changesMarkdown(r);
      whatChanged(m as unknown as Investigation, base);
    }
  });
  it("removes control and direction-changing characters from what it shows", () => {
    expect(all(whatChanged(site(), later({ thirdParties: [{ host: "a\u202Eb\u0007.test", kinds: [], count: 1 }] })))).not.toMatch(/\\u202e|\u202e|\\u0007/i);
  });
});

describe("changesMarkdown", () => {
  it("writes limits first, then the ranked list with before, after and evidence, all escaped", () => {
    const r = whatChanged(site({ pages: [page("/", { text: "Was <b> $1" }), page("/deep")], evidence: [ev("e1", "https://shop.test/")] }), later({ config: { maxDepth: 0 }, pages: [page("/", { text: "Now | `x` $2\n\n[a](javascript:1)" })] }));
    const md = changesMarkdown(r);
    expect(md).toMatch(/^# What changed: Shop\n/); expect(md.indexOf("## Limits")).toBeLessThan(md.indexOf("## Changes")); expect(md).toContain("**High** Price text changed on /: $1 → $2"); expect(md).toContain("Was \\<b\\> $1"); expect(md).toContain("`e1`"); expect(md).not.toContain("<b>"); expect(md).toContain("2026-12-01");
  });
  it("escapes names from the target in the sentence too", () => {
    const md = changesMarkdown(whatChanged(site(), later({ thirdParties: [{ host: "[x](javascript:1)<img>", kinds: [], count: 1 }] })));
    expect(md).toContain("\\[x\\](javascript:1)\\<img\\>"); expect(md).not.toContain("<img>");
  });
});
