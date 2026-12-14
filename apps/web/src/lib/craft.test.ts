import { describe, expect, it } from "vitest";
import { filesForPrompt, linkedStylesheets, mergeReply, safePath } from "./craft";

describe("Craft loop helpers", () => {
  it("accepts only safe relative paths", () => {
    expect(safePath("index.html")).toBe("index.html");
    expect(safePath("./css/site.css")).toBe("css/site.css");
    for (const bad of ["/etc/passwd", "../x.html", "a/../../b", "C:/x", "a//b", ""]) expect(safePath(bad)).toBeNull();
  });

  it("finds linked stylesheets as absolute URLs, in order, without duplicates", () => {
    const html = `<link rel="stylesheet" href="/a.css"><link rel=icon href="/f.ico"><link href='b.css' rel='preload stylesheet'><link rel="stylesheet" href="/a.css"><link rel="stylesheet" href="javascript:alert(1)">`;
    expect(linkedStylesheets(html, "https://site.test/dir/page")).toEqual(["https://site.test/a.css", "https://site.test/dir/b.css"]);
    expect(linkedStylesheets(html, "https://site.test/", 1)).toHaveLength(1);
  });

  it("merges path-named fences into the files, keeping files the reply does not repeat", () => {
    const start = { "index.html": "<html>old</html>", "style.css": "body{}" };
    const r = mergeReply(start, "Here:\n```html index.html\n<html>new</html>\n```\n```js ../../evil.js\nx\n```");
    expect(r.files).toEqual({ "index.html": "<html>new</html>\n", "style.css": "body{}" });
    expect(r.changed).toEqual(["index.html"]);
    expect(start["index.html"]).toBe("<html>old</html>"); // not mutated
  });

  it("treats one unnamed HTML block as the page", () => {
    const r = mergeReply({}, "```html\n<!doctype html><html><body><h1>Hi</h1></body></html>\n```");
    expect(Object.keys(r.files)).toEqual(["index.html"]);
  });

  it("repeats the current files for a refine round, cutting what does not fit", () => {
    const small = filesForPrompt({ "a.css": "x{}", "index.html": "<h1>Hi</h1>" });
    expect(small).toContain("```css a.css");
    expect(small).toContain("```html index.html");
    const big = filesForPrompt({ "index.html": "<h1>Hi</h1>", "huge.js": "x".repeat(200_000) });
    expect(big).toContain("huge.js is too long to repeat here");
    expect(big).toContain("<h1>Hi</h1>");
  });
});
