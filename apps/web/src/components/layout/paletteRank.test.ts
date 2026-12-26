import { describe, expect, it } from "vitest";
import { NAV } from "@/nav";
import { rankPalette } from "./paletteRank";

/** The page Enter would open for `q`. */
const top = (q: string) => NAV.map((n) => ({ to: n.to, s: rankPalette(n.id, q, [n.label, n.short ?? "", n.desc]) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s)[0]?.to;

describe("rankPalette", () => {
  it.each([["code", "/workspace"], ["models", "/models"], ["run", "/runtimes"], ["feature", "/features"], ["agent", "/agents"], ["chat", "/chat"], ["apps", "/applications"], ["settings", "/settings"], ["setings", "/settings"], ["history", "/history"], ["linux", "/linux"]])("%s opens %s", (q, to) => expect(top(q)).toBe(to));
  it("a word in the name beats the same word opening a description", () => expect(rankPalette("a", "models", ["Local Models"])).toBeGreaterThan(rankPalette("b", "models", ["Remake", "", "models and more"])));
  it("still finds a page by its description", () => expect(top("jwt")).toBe("/tools"));
  it("finds nothing for nonsense", () => expect(top("zzqqxx")).toBeUndefined());
  it("matches words in any order", () => { const t = ["Switch to light theme", "", "toggle theme dark light"]; expect(rankPalette("theme", "theme light", t)).toBeGreaterThan(0); expect(rankPalette("theme", "theme zzqq", t)).toBe(0); });
  it("ignores the id, and keeps everything while nothing is typed", () => { expect(rankPalette("settings", "settings", ["Remake"])).toBe(0); expect(rankPalette("x", "  ", ["Remake"])).toBe(1); });
});
