import { describe, expect, it } from "vitest";
import { commitReport } from "./gitReport";

describe("what the Git panel says after a commit", () => {
  it("lists every file that was left out with its own reason, and the hook note", () => {
    const refused = [{ path: "big.bin", reason: "it needs the \"git-lfs\" filter" }, { path: "x.dat", reason: "it needs the \"crypt\" filter" }];
    expect(commitReport({ ok: true, sha: "0123456789", excluded: [".env"], refused, note: "This repository has commit hooks (pre-commit); OmniForge did not run them." }))
      .toEqual({ title: "Committed 0123456", left: [{ path: ".env", reason: "it looks like it holds secrets" }, ...refused], note: "This repository has commit hooks (pre-commit); OmniForge did not run them." });
  });
  it("a plain commit has nothing to list, and a refused one keeps the engine's reason", () => {
    expect(commitReport({ ok: true, sha: "0123456789", excluded: [] })).toEqual({ title: "Committed 0123456", left: [], note: undefined });
    expect(commitReport({ ok: false, message: "Nothing to commit (.env left out because they look like secrets)" }).title).toMatch(/\.env left out/);
  });
});
