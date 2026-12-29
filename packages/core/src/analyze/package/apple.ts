/**
 * STUB, to be replaced by the real apple.ts of the "mobile" worker when the branches are merged. It only names the package type and
 * says that nothing was read, so detection and wiring can be built and tested without claiming any result.
 */
import type { ArchiveEntry } from "../archive.js";
import { emptyPackage, type PackageAnalysis, type PackageOptions } from "./types.js";

export function analyzeApple(_name: string, _bytes: Uint8Array, entries: ArchiveEntry[], _opts: PackageOptions = {}): PackageAnalysis {
  const p = entries.some((e) => e.path.startsWith("Payload/")) ? emptyPackage("ios", "iPhone or iPad app (IPA)") : emptyPackage("macos", "Mac app");
  p.limitations.push("The Apple app reader is not part of this build, so only the type of the package is known.");
  return p;
}
