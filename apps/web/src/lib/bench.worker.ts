/// <reference lib="webworker" />
/** CPU (JavaScript, single thread) matrix-multiply baseline for the Hardware Lab. */
import { matmulCPU, seededMatrix } from "@omniforge/core";

self.onmessage = (e: MessageEvent<{ n: number }>) => {
  try {
    const n = e.data.n;
    const a = seededMatrix(n, 1), b = seededMatrix(n, 2);
    const t0 = performance.now(); const result = matmulCPU(a, b, n); const ms = performance.now() - t0;
    (self as unknown as Worker).postMessage({ ms, result }, [result.buffer]);
  } catch (err) { (self as unknown as Worker).postMessage({ error: (err as Error).message }); }
};
