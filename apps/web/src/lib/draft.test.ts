import { describe, expect, it } from "vitest";
import { MAX_DRAFT_CHARS, loadDraft, saveDraft } from "./draft";

const mem = () => { const m = new Map<string, string>(); return { m, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) }; };

describe("drafts", () => {
  it("keeps typed text until it is sent, then removes it", () => {
    const s = mem();
    expect(saveDraft("chat", "half a question", s)).toBe(true);
    expect(loadDraft("chat", s)).toBe("half a question");
    expect(loadDraft("teams", s)).toBe(""); // each box has its own draft
    expect(saveDraft("chat", "", s)).toBe(true);
    expect(loadDraft("chat", s)).toBe("");
    expect(s.m.size).toBe(0);
  });
  it("reports a draft it could not keep (storage full, blocked, or too large) instead of throwing", () => {
    const full = { ...mem(), setItem: () => { throw new DOMException("full", "QuotaExceededError"); } };
    expect(saveDraft("chat", "text", full)).toBe(false);
    expect(saveDraft("chat", "text", null)).toBe(false);
    const s = mem(); saveDraft("chat", "small", s);
    expect(saveDraft("chat", "x".repeat(MAX_DRAFT_CHARS + 1), s)).toBe(false);
    expect(loadDraft("chat", s)).toBe(""); // an outdated small draft is not left behind in its place
    const broken = { getItem: () => { throw new Error("blocked"); }, setItem: () => {}, removeItem: () => {} };
    expect(loadDraft("chat", broken)).toBe("");
  });
});
