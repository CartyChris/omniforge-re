/**
 * The unkernel release this app ships, and the distro images of that release (from its distros.json, checked by hand
 * against the release on 2026-12-15). One source for the build-time download (fetch-unkernel-distro.mjs), the Debian
 * range proxy (packages/server) and, through a unit test that compares them, the page (src/lib/computer/distros.ts).
 */
export const UNKERNEL_VERSION = "0.3.0-261211-8c60aa6";
export const UNKERNEL_TAG = `v${UNKERNEL_VERSION}`;
export const UNKERNEL_SOURCE = `https://github.com/pithings/unkernel/tree/${UNKERNEL_TAG}`;
export const RELEASE_BASE = `https://github.com/pithings/unkernel/releases/download/${UNKERNEL_TAG}`;

export const DISTROS = Object.freeze({
  alpine: Object.freeze({ file: "alpine.erofs", size: 4_046_848, sha256: "562fe5903b78ff621cb06ba89c16a07a62eb951fbbad3a2873975a09541c28bc", image: "alpine-3.24.4-7709c4a26075de90" }),
  debian: Object.freeze({ file: "debian.erofs", size: 77_791_232, sha256: "15c80aff5089bf6cbcd82964bcecafa1bea5086aa526170bcbd4974b947cdf78", image: "debian-13.7-f690ed220a14dcec" }),
});
