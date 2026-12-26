import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PageBoundary } from "@/components/layout/PageBoundary";
import { isChunkLoadError, specPath } from "./utils";

const STALE = [
  "Failed to fetch dynamically imported module: https://app.test/assets/Chat-abc.js", // Chromium
  "error loading dynamically imported module: https://app.test/assets/Chat-abc.js", // Firefox
  "Importing a module script failed.", // Safari
  "Unable to preload CSS for /assets/Chat-abc.css",
  "'text/html' is not a valid JavaScript MIME type.",
];
/** What the boundary shows once React has handed it `e`. */
const shown = (e: unknown) => { const b = new PageBoundary({ resetKey: "/chat", children: createElement("p", null, "page") }); b.state = PageBoundary.getDerivedStateFromError(e); return renderToStaticMarkup(createElement("div", null, b.render())); };

describe("isChunkLoadError", () => {
  it.each(STALE)("recognises %s", (m) => expect(isChunkLoadError(new TypeError(m))).toBe(true));
  it("leaves ordinary errors alone", () => { for (const m of ["Failed to fetch", "Cannot read properties of undefined (reading 'name')", ""]) expect(isChunkLoadError(new Error(m))).toBe(false); });
});

describe("PageBoundary", () => {
  it("offers a reload, not a useless retry, when the page's file is gone after a deploy", () => {
    const html = shown(new TypeError(STALE[0]));
    expect(html).toContain("This page could not be loaded"); expect(html).toContain("Reload"); expect(html).not.toContain("Try again");
  });
  it("shows a crash with its message and a retry", () => {
    const html = shown(new Error("boom")); expect(html).toContain("This page stopped working"); expect(html).toContain("boom"); expect(html).toContain("Try again");
  });
  it("copes with a thrown non-error", () => expect(shown("plain text")).toContain("plain text"));
  it("shows the page itself when nothing went wrong", () => { const b = new PageBoundary({ resetKey: "/", children: "page" }); expect(b.render()).toBe("page"); });
});

describe("specPath", () => {
  it("names the file after the feature", () => expect(specPath("Sign in / OAuth", "a", {})).toBe("features/sign-in-oauth.md"));
  it("never picks a file with other content, but reuses an identical one", () => {
    expect(specPath("Search", "new", { "features/search.md": "edited by hand" })).toBe("features/search-2.md");
    expect(specPath("Search", "new", { "features/search.md": "x", "features/search-2.md": "y" })).toBe("features/search-3.md");
    expect(specPath("Search", "same", { "features/search.md": "same" })).toBe("features/search.md");
  });
  it("keeps names that are not in Latin letters, and survives names with none", () => { expect(specPath("登录", "a", {})).toBe("features/登录.md"); expect(specPath("!!!", "a", {})).toBe("features/feature.md"); });
});
