/// <reference lib="webworker" />
/** Runs the Dev Tools regex off the main thread, so a pattern that backtracks for ever can be stopped. */
import { regexMatches, regexReplace } from "@omniforge/core";
import type { RegexRequest } from "./regex";

const post = (m: unknown) => (self as unknown as Worker).postMessage(m);
self.onmessage = (e: MessageEvent<RegexRequest>) => {
  const { pattern, flags, text, replacement } = e.data;
  post({ started: true }); // the time limit counts from here, not from loading this script
  post({ matches: regexMatches(pattern, flags, text), replaced: regexReplace(pattern, flags, text, replacement) });
};
