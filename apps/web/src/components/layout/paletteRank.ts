import { defaultFilter } from "cmdk";

/** How much a match counts by where it is: the visible name, its short name, then descriptions and synonyms. */
const WEIGHT = [1, 0.95, 0.3];
/** Letters scattered across a long description are not a match; without a floor "No matches" would never show. */
const FLOOR = 0.02;

const score = (texts: string[], q: string) => Math.max(0, ...texts.map((t, i) => (t ? defaultFilter(t, q) * WEIGHT[Math.min(i, 2)]! : 0)));

/**
 * Ranks a command palette item. `texts` is [visible name, short name, ...anything else worth matching]; the item's `value` is only an
 * id. Names outrank descriptions, so "code" + Enter opens Code Workspace and not a page that merely mentions code. When the words
 * are not found in the order typed, each one may match on its own ("theme light").
 */
export function rankPalette(_id: string, search: string, texts: string[] = []): number {
  const q = search.trim(); if (!q) return 1;
  const words = q.split(/\s+/);
  const s = Math.max(score(texts, q), words.length > 1 ? 0.8 * Math.min(...words.map((w) => score(texts, w))) : 0);
  return s < FLOOR ? 0 : s;
}
