import { expect, test as base } from "@playwright/test";
import { layoutProblems, SIZES } from "./layout";
export * from "@playwright/test";

/**
 * Every test that passes ends with one more question: does the page, in the state the test left it (results, chats, open dialogs,
 * errors), still fit a phone, a phone held sideways and a laptop? layout.spec.ts checks the pages while they are empty.
 */
export const test = base.extend<{ fits: void }>({
  fits: [async ({ page }, use, info) => {
    await use(); if (info.status !== info.expectedStatus || info.annotations.some((a) => a.type === "layout-elsewhere") || page.isClosed() || !/^(http:\/\/127\.0\.0\.1:517[34]|file:|http:\/\/artifact\.test)/.test(page.url())) return;
    const bad = new Map<string, string[]>();
    for (const s of ["phone", "phone sideways", "laptop"] as const) { await page.setViewportSize(SIZES[s]); await page.waitForTimeout(120); for (const x of await layoutProblems(page)) bad.set(x, [...(bad.get(x) ?? []), s]); }
    expect([...bad].map(([k, v]) => `${k}  [${v.join(", ")}]`), "the page as this test left it").toEqual([]);
  }, { auto: true }],
});
