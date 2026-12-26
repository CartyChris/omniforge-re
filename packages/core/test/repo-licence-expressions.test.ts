import { describe, expect, it } from "vitest";
import { assessRip, classifySpdx, detectLicense, effective, type LicenseInfo } from "../src/repo/license";
import { buildClonePackage, cloneFolders, fetchRepoSnapshot, snapshotFromFiles } from "../src/repo/rip";
import { parseRepoRef } from "../src/repo/ref";

const MIT = "MIT License\n\nPermission is hereby granted, free of charge, to any person obtaining a copy of this software";
const lic = (spdx: string): LicenseInfo[] => [{ spdx, class: classifySpdx(spdx), source: "package.json" }];

describe("dual and combined licences", () => {
  it("OR lets you choose, AND applies both, WITH keeps the base licence", () => {
    expect(classifySpdx("MIT OR Apache-2.0")).toBe("permissive");
    expect(classifySpdx("MIT/Apache-2.0")).toBe("permissive");
    expect(classifySpdx("(GPL-3.0-only OR MIT)")).toBe("permissive");
    expect(classifySpdx("MIT AND GPL-3.0-only")).toBe("strong-copyleft");
    expect(classifySpdx("MIT AND (AGPL-3.0-only OR GPL-3.0-only)")).toBe("strong-copyleft");
    expect(classifySpdx("GPL-2.0-only WITH Classpath-exception-2.0")).toBe("strong-copyleft");
    expect(classifySpdx("MIT AND Something-Else")).toBe("unknown");
    expect(classifySpdx("Apache 2.0")).toBe("unknown");
    expect(classifySpdx("(MIT OR")).toBe("unknown");
  });
  it("copyleft in the manifest is not hidden by an MIT licence file", () => {
    const l = effective(detectLicense([{ path: "LICENSE", content: MIT }, { path: "package.json", content: '{"license":"MIT AND GPL-3.0-only"}' }]));
    expect(l.class).toBe("strong-copyleft");
    expect(assessRip([{ repo: "a/b", licenses: [l] }], "port").level).toBe("copyleft");
  });
  it("a custom licence file is not overruled by the manifest, but a recognised one or the host's reading settles it", () => {
    const files = [{ path: "LICENSE", content: "Acme Commercial Terms. Ask before use." }, { path: "package.json", content: '{"license":"MIT"}' }];
    expect(effective(detectLicense(files)).class).toBe("unknown");
    expect(effective(detectLicense(files, { spdx: "MIT" })).class).toBe("permissive");
    expect(effective(detectLicense([...files, { path: "LICENSE-MIT", content: MIT }])).class).toBe("permissive");
  });
  it("a dual permissive licence needs no attestation", () => {
    expect(assessRip([{ repo: "a/b", licenses: lic("MIT OR Apache-2.0") }], "clone").requiresAttestation).toBe(false);
  });
  it("flags GPL-2.0-only with GPL-3.0, but not GPL-2.0-or-later", () => {
    const gpl3 = { repo: "x/three", licenses: lic("GPL-3.0-only") };
    expect(assessRip([{ repo: "x/two", licenses: lic("GPL-2.0-only") }, gpl3], "mesh").conflicts).toHaveLength(1);
    expect(assessRip([{ repo: "x/two", licenses: lic("GPL-2.0-or-later") }, gpl3], "mesh").conflicts).toEqual([]);
  });
  it("flags source-available code meshed with copyleft code", () => {
    expect(assessRip([{ repo: "x/a", licenses: lic("BUSL-1.1") }, { repo: "x/b", licenses: lic("GPL-3.0-only") }], "mesh").conflicts.join()).toMatch(/source-available/);
  });
});

describe("copying several repositories", () => {
  it("same-named repositories get separate folders and keep every file", async () => {
    const refs = [parseRepoRef("alice/app"), parseRepoRef("bob/App"), parseRepoRef("bob/tools")];
    const folders = cloneFolders(refs);
    expect(folders).toEqual(["alice-app", "bob-App", "tools"]);
    const files = new Map<string, Uint8Array>();
    for (const [i, ref] of refs.entries()) {
      const s = await snapshotFromFiles(ref, [{ path: "LICENSE", data: new TextEncoder().encode(MIT) }, { path: "index.js", data: new Uint8Array([i]) }], { method: "upload" });
      buildClonePackage(s, assessRip([{ repo: `${ref.owner}/${ref.repo}`, licenses: s.licenses }], "clone"), { prefix: folders[i] }).files.forEach((v, k) => files.set(k, v));
    }
    expect(files.size).toBe(9); // LICENSE, index.js and ATTRIBUTION.md for each of the three
  });
});

it("keeps the repository's own ATTRIBUTION.md", async () => {
  const ref = parseRepoRef("a/b"); const enc = new TextEncoder();
  const s = await snapshotFromFiles(ref, [{ path: "LICENSE", data: enc.encode(MIT) }, { path: "ATTRIBUTION.md", data: enc.encode("Photos by Ann") }], { method: "upload" });
  const p = buildClonePackage(s, assessRip([{ repo: "a/b", licenses: s.licenses }], "clone"));
  expect(p.textFiles["ATTRIBUTION.md"]).toBe("Photos by Ann");
  expect(p.textFiles["ATTRIBUTION.OMNIFORGE.md"]).toContain("a/b"); expect(p.notes.join()).toContain("ATTRIBUTION.OMNIFORGE.md");
});

describe("download failures say what to do", () => {
  const get = (repo: string, meta: Response, tar: Response) => fetchRepoSnapshot(parseRepoRef(repo), { fetch: (async (u: any) => (String(u).includes("api.github.com") ? meta : tar)) as never, resolver: async () => ["140.82.112.3"] });
  const ok = () => new Response(JSON.stringify({ default_branch: "main" }), { status: 200 });
  it("empty repository", async () => { await expect(get("a/b", ok(), new Response("", { status: 404 }))).rejects.toThrow(/not found: a\/b exists but is empty/); });
  it("missing branch", async () => { await expect(get("https://github.com/a/b/tree/nope", ok(), new Response("", { status: 404 }))).rejects.toThrow(/"nope" was not found in a\/b/); });
  it("rate limit", async () => { await expect(get("a/b", new Response("API rate limit exceeded", { status: 403 }), new Response("", { status: 429 }))).rejects.toThrow(/limiting how many requests/); });
});
