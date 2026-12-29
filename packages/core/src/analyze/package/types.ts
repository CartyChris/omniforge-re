import type { Dependency, Endpoint, Finding } from "../../schema.js";
import type { ArchiveEntry } from "../archive.js";

/**
 * What an app package (APK, IPA, Electron app, JAR, browser extension, …) turned out to hold. Every parser fills one of these and
 * `mergePackageAnalysis` turns it into evidence, findings and coverage checks. Nothing here is a guess: `source` always names the
 * file inside the package (and where useful the field) that a fact was read from.
 */
export type PackageKind =
  | "android" | "ios" | "macos" | "electron" | "chrome-extension" | "firefox-extension" | "vscode-extension"
  | "java" | "deb" | "rpm" | "appimage" | "dotnet" | "nuget" | "python";

export interface PackageFact {
  /** Stable key for tests and exports, e.g. "id", "version", "minSdk", "bundleId". */
  key: string;
  /** Plain-words label for people. */
  label: string;
  value: string;
  /** File inside the package (plus field) this was read from. */
  source: string;
}

export interface PackagePermission {
  /** The platform's own name, e.g. android.permission.CAMERA, NSCameraUsageDescription, "tabs". */
  name: string;
  /** What it lets the app do, in plain words. */
  meaning: string;
  /** "sensitive" ones are listed first and raise a finding. */
  risk: "normal" | "sensitive";
  /** The app's own stated reason (iOS usage strings), if it gives one. */
  reason?: string;
  source: string;
}

export interface PackageEntryPoint {
  kind: "activity" | "service" | "receiver" | "provider" | "deep-link" | "url-scheme" | "extension" | "command" | "ipc" | "main" | "content-script" | "background" | "script";
  name: string;
  /** Reachable by other apps or pages without the user starting it. */
  exposed: boolean;
  detail?: string;
  source: string;
}

export interface PackageSdk {
  name: string;
  category: "framework" | "language" | "analytics" | "ads" | "crash-reporting" | "payments" | "auth" | "networking" | "database" | "push" | "maps" | "media" | "ui" | "game-engine" | "ai" | "security" | "other";
  version?: string;
  confidence: "high" | "medium" | "low";
  /** What gave it away: a class package, a library file, a manifest key. */
  source: string;
}

export interface PackageSigning {
  scheme: string;
  subject?: string;
  issuer?: string;
  validFrom?: string;
  validTo?: string;
  teamId?: string;
  /** Always false here: certificates are read, never verified. */
  verified: false;
  source: string;
}

/** A finding without its evidence id; the merge step records the evidence from `source` and links it. */
export type PackageFinding = Pick<Finding, "area" | "severity" | "title" | "detail"> & { source: string };

export interface PackageAnalysis {
  kind: PackageKind;
  /** Set when the file is the source repository of the package, not the built one: what is said about a repository (licence, tests, documents) holds too. */
  repository?: boolean;
  /** e.g. "Android app (APK)". */
  label: string;
  /** Display name if the package states one. */
  name?: string;
  facts: PackageFact[];
  permissions: PackagePermission[];
  entryPoints: PackageEntryPoint[];
  sdks: PackageSdk[];
  signing: PackageSigning[];
  /** Full URLs and hosts found in the package's own data (string tables, manifests); the merge step dedupes and drops schema/licence URLs. */
  urls: { url: string; source: string }[];
  /** Endpoints with a known shape (IPC channels, deep-link hosts); `evidence` is filled in by the merge step. */
  endpoints: (Omit<Endpoint, "evidence"> & { source: string })[];
  dependencies: Dependency[];
  findings: PackageFinding[];
  /** Files from inside nested containers (asar, inner JAR, JS bundle) that the normal source analysis should read as well. */
  nestedFiles: ArchiveEntry[];
  /** Class/package tree summary: package or module name and how many classes it holds, largest first, capped. */
  codeTree: { name: string; classes: number }[];
  /** What could not be read and why, in plain words. Shown as limits of the analysis. */
  limitations: string[];
}

export interface PackageOptions {
  /** Cap for nested files kept in total (default 60 MB). */
  maxNestedBytes?: number;
  signal?: AbortSignal;
}

/** An empty analysis for a parser to fill. */
export const emptyPackage = (kind: PackageKind, label: string): PackageAnalysis => ({
  kind, label, facts: [], permissions: [], entryPoints: [], sdks: [], signing: [], urls: [], endpoints: [], dependencies: [], findings: [], nestedFiles: [], codeTree: [], limitations: [],
});
