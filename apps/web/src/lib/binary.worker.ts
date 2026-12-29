/// <reference lib="webworker" />
import { createEngine } from "./binaryEngine";
import { serveEngine, type FromWorker, type ToWorker } from "./binaryRpc";

const post = (m: FromWorker) => (self as unknown as Worker).postMessage(m);
const handle = serveEngine(createEngine, post);
self.onmessage = (e: MessageEvent<ToWorker>) => void handle(e.data);
post({ type: "ready" });
