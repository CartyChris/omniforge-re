/**
 * What the Computer use machine can boot. Pure data (a unit test checks it against scripts/unkernel-distros.mjs, which
 * the build-time download and the Debian proxy use).
 */
export const UNKERNEL_VERSION = "0.3.0-261211-8c60aa6";
export const UNKERNEL_SOURCE = `https://github.com/pithings/unkernel/tree/v${UNKERNEL_VERSION}`;

export type DistroId = "base" | "alpine" | "debian";
export interface DistroChoice {
  id: DistroId;
  label: string;
  detail: string;
  /** bytes the image has (none for the base shell, which is inside the kernel bundle) */
  size?: number;
  sha256?: string;
  /** where the page reads it, relative to the app (same origin) */
  path?: string;
  /** read whole and checked against sha256 in the page (small), or lazily with HTTP range requests (large) */
  load?: "whole" | "ranges";
}

export const DISTROS: Record<DistroId, DistroChoice> = {
  base: { id: "base", label: "Base shell", detail: "BusyBox and unkernel's tools as root, inside the kernel bundle: no download." },
  alpine: { id: "alpine", label: "Alpine Linux 3.24", detail: "Shipped with the app (4 MB, checked against its SHA-256 before boot); apk needs a network.", size: 4_046_848, sha256: "562fe5903b78ff621cb06ba89c16a07a62eb951fbbad3a2873975a09541c28bc", path: "unkernel/alpine.erofs", load: "whole" },
  debian: { id: "debian", label: "Debian 13", detail: "Optional, 78 MB read lazily with range requests through this app's own proxy for the release file (GitHub sends no CORS headers).", size: 77_791_232, sha256: "15c80aff5089bf6cbcd82964bcecafa1bea5086aa526170bcbd4974b947cdf78", path: "api/unkernel/debian", load: "ranges" },
};

export const MEMORY_OPTIONS = [256, 512, 1024, 2048] as const;
