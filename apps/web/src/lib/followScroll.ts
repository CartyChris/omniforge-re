/** Whether a log that is being written to should keep following its end, decided from each scroll event. */
export interface ScrollState { top: number; height: number; client: number }

/** The log's bottom padding and rounding: closer to the end than this counts as being at it. */
const AT_END = 24;
/** Scrolling down to within this distance picks the end up again. */
const NEAR_END = 80;

/**
 * Only the reader's own upward scroll stops following. New text makes the end move away without any scroll, so distance alone
 * says nothing; and even a small step up counts, or slow scrolling would be pulled back by every new word.
 */
export function followAfterScroll(following: boolean, lastTop: number, s: ScrollState): boolean {
  const left = s.height - s.top - s.client;
  if (left <= AT_END) return true;
  if (s.top < lastTop) return false;
  return following || (s.top > lastTop && left < NEAR_END);
}
