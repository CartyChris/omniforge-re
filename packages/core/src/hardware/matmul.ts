/**
 * Reference maths for the Hardware Lab compute benchmark: deterministic inputs, a CPU matrix multiply, the comparison that decides
 * whether a GPU result is correct, and the FLOP arithmetic. The GPU side (WGSL) lives in the web app; this is what it is checked against.
 */

/** Deterministic n×n matrix (row-major) with values in [-1, 1) from a 32-bit LCG, so CPU and GPU see identical inputs. */
export function seededMatrix(n: number, seed: number): Float32Array {
  const m = new Float32Array(n * n);
  let s = seed >>> 0 || 1;
  for (let i = 0; i < m.length; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    m[i] = s / 2147483648 - 1;
  }
  return m;
}

/** C = A·B for row-major n×n Float32 matrices (i-k-j loop order, f32 storage, f64 accumulation per element pass). */
export function matmulCPU(a: Float32Array, b: Float32Array, n: number): Float32Array {
  if (a.length !== n * n || b.length !== n * n) throw new Error(`matmulCPU: expected ${n}×${n} inputs`);
  const c = new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    const ri = i * n;
    for (let k = 0; k < n; k++) {
      const aik = a[ri + k]!;
      if (aik === 0) continue;
      const rk = k * n;
      for (let j = 0; j < n; j++) c[ri + j]! += aik * b[rk + j]!;
    }
  }
  return Float32Array.from(c);
}

export interface MatrixComparison {
  ok: boolean;
  maxAbsErr: number;
  mismatches: number;
  /** First element outside tolerance, for the report. */
  first?: { index: number; expected: number; got: number };
  tolerance: { abs: number; rel: number };
}

/**
 * Elementwise check of a computed matrix against the reference. An element is wrong when |got − ref| > abs + rel·|ref|, or when it is not
 * finite. The default absolute tolerance grows with √n because f32 rounding error of an n-term dot product does.
 */
export function compareMatrices(ref: Float32Array, got: Float32Array, n: number, tol: { abs?: number; rel?: number } = {}): MatrixComparison {
  const abs = tol.abs ?? 1e-4 * Math.sqrt(n) + 1e-5;
  const rel = tol.rel ?? 1e-4;
  let maxAbsErr = 0, mismatches = 0;
  let first: MatrixComparison["first"];
  if (got.length !== ref.length) return { ok: false, maxAbsErr: Infinity, mismatches: ref.length, tolerance: { abs, rel } };
  for (let i = 0; i < ref.length; i++) {
    const r = ref[i]!, g = got[i]!;
    const d = Math.abs(g - r);
    if (!Number.isFinite(g) || d > abs + rel * Math.abs(r)) { mismatches++; first ??= { index: i, expected: r, got: g }; }
    if (Number.isFinite(d) && d > maxAbsErr) maxAbsErr = d;
    else if (!Number.isFinite(d)) maxAbsErr = Infinity;
  }
  return { ok: mismatches === 0, maxAbsErr, mismatches, first, tolerance: { abs, rel } };
}

/** Floating-point operations of `reps` n×n×n multiplies (one multiply + one add per inner step). */
export const matmulFlops = (n: number, reps = 1) => 2 * n * n * n * reps;
/** GFLOP/s from a FLOP count and elapsed milliseconds. */
export function gflops(flops: number, ms: number): number {
  if (!(ms > 0)) throw new Error("gflops: elapsed time must be positive");
  return flops / (ms * 1e6);
}
