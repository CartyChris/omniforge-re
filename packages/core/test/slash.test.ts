import { describe, expect, it } from "vitest";
import { applyTemplate, chatFileName, chatToMarkdown, expandSlash, matchSlash, orderChats, parseSlash, promptName } from "../src/util/slash";

describe("slash commands", () => {
  it("parses only single-line /commands", () => {
    expect(parseSlash("/an")).toEqual({ query: "an", arg: "" });
    expect(parseSlash("/")).toEqual({ query: "", arg: "" });
    expect(parseSlash("/analyze https://x.dev ")).toEqual({ query: "analyze", arg: "https://x.dev" });
    expect(parseSlash("hello /analyze")).toBeNull();
    expect(parseSlash("/analyze\nmore")).toBeNull();
  });
  it("matches by prefix, includes saved prompts, and exact name once an argument is typed", () => {
    expect(matchSlash("/").length).toBe(6);
    expect(matchSlash("/re").map((i) => i.name)).toEqual(["repo", "rebuild"]);
    expect(matchSlash("/rev", [{ name: "review-pr", text: "Review this PR" }])).toMatchObject([{ kind: "prompt", name: "review-pr", template: "Review this PR" }]);
    expect(matchSlash("/re x").map((i) => i.name)).toEqual([]);
    expect(matchSlash("/repo vercel/next.js").map((i) => i.name)).toEqual(["repo"]);
    expect(matchSlash("plain text")).toEqual([]);
  });
  it("fills templates with the argument or its hint", () => {
    const [analyze] = matchSlash("/analyze");
    expect(applyTemplate(analyze!)).toBe("Analyse <url> and list its features with evidence");
    expect(expandSlash("/analyze https://a.b", analyze!)).toBe("Analyse https://a.b and list its features with evidence");
    expect(expandSlash("/compare", matchSlash("/compare")[0]!)).toBe("Compare my two latest investigations using subagents");
  });
  it("names saved prompts uniquely and never shadows a command", () => {
    expect(promptName("Review this PR for bugs, please!")).toBe("review-this-pr-for");
    expect(promptName("Review this PR for x", ["review-this-pr-for"])).toBe("review-this-pr-for-2");
    expect(promptName("Analyze")).toBe("analyze-2");
    expect(promptName("!!!")).toBe("prompt");
  });
});

describe("chat helpers", () => {
  const chats = [{ title: "Alpha", messages: [{ content: "about oauth" }] }, { title: "Beta", pinned: true, messages: [] }, { title: "Gamma", messages: [] }];
  it("puts pinned chats first and filters by title or content", () => {
    expect(orderChats(chats).map((c) => c.title)).toEqual(["Beta", "Alpha", "Gamma"]);
    expect(orderChats(chats, "OAUTH").map((c) => c.title)).toEqual(["Alpha"]);
    expect(orderChats(chats, "gam").map((c) => c.title)).toEqual(["Gamma"]);
  });
  it("exports Markdown and a safe file name", () => {
    const md = chatToMarkdown({ title: "My chat", messages: [{ role: "user", content: "Hi" }, { role: "assistant", content: "Hello **there**", model: "mock/m" }, { role: "tool", content: "x" }] });
    expect(md).toBe("# My chat\n\n## You\n\nHi\n\n## Assistant (mock/m)\n\nHello **there**\n");
    expect(chatFileName("What does http://x/ sell?")).toBe("what-does-http-x-sell.md");
    expect(chatFileName("???")).toBe("chat.md");
  });
});
