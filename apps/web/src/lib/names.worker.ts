/// <reference lib="webworker" />
import { runNamesJob, type NamesJob } from "@omniforge/core";

self.onmessage = (e: MessageEvent<NamesJob>) => {
  const post = (m: unknown) => (self as unknown as Worker).postMessage(m);
  try { post({ type: "done", result: runNamesJob(e.data) }); } catch (err) { post({ type: "error", message: (err as Error).message }); }
};
