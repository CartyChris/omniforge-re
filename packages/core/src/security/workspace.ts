/**
 * DevSecOps scans of a project workspace (a map of path → text), built on the scanners OmniForge already ships:
 *  - secrets: gitleaks' rules (util/gitleaks.ts, the WASM engine when installed) — values are never echoed, only redacted;
 *  - dependencies: the manifest/lockfile parsers (analyze/deps.ts) and OSV.dev (integrations/osv.ts, network, opt-in);
 *  - SBOM: CycloneDX 1.5 and SARIF 2.1.0 from report/standards.ts, with file:line regions.
 * Every finding carries file/line evidence.
 */
import type { Dependency, Evidence, Finding, Investigation, Vulnerability } from "../schema.js";
import { findLeaks } from "../util/gitleaks.js";
import { parseLockfile, parseManifest } from "../analyze/deps.js";
import { checkable, checkVulnerabilities, type OsvOptions } from "../integrations/osv.js";
import { toCycloneDX, toSarif } from "../report/standards.js";

export interface SecFinding {
  kind: "secret" | "vulnerability";
  severity: "high" | "medium" | "low" | "info";
  title: string;
  path: string;
  line: number;
  column?: number;
  /** Redacted excerpt of the line (a secret value is never included). */
  excerpt: string;
  detail: string;
  rule?: string;
  ids?: string[];
}

const SKIP = /(?:^|\/)(?:node_modules|\.git|dist|build|vendor)\/|\.(?:png|jpe?g|gif|webp|ico|woff2?|ttf|zip|gz|wasm|pdf|mp[34])$/i;
const lineCol = (text: string, at: number) => { const before = text.slice(0, at); const line = before.split("\n").length; return { line, column: at - before.lastIndexOf("\n") }; };

/** Secrets in the workspace (gitleaks rules). The excerpt shows the line with the secret replaced. */
export function scanSecrets(files: Record<string, string>): SecFinding[] {
  const out: SecFinding[] = [];
  for (const [path, text] of Object.entries(files)) {
    if (SKIP.test(path) || text.length > 2_000_000) continue;
    // One finding per secret: when rules overlap (generic-api-key and a provider rule on the same value), keep the specific one.
    const leaks = findLeaks(text, { path }).sort((a, b) => Number(a.rule === "generic-api-key") - Number(b.rule === "generic-api-key"));
    const taken: [number, number][] = [];
    for (const l of leaks) {
      if (taken.some(([s, e]) => l.start < e && s < l.end)) continue;
      taken.push([l.start, l.end]);
      const { line, column } = lineCol(text, l.start);
      const ls = text.lastIndexOf("\n", l.start) + 1; const le = text.indexOf("\n", l.end);
      const raw = text.slice(ls, le < 0 ? undefined : le);
      const secret = text.slice(l.start, l.end);
      const excerpt = raw.replace(secret, `${secret.slice(0, 4)}…[REDACTED ${secret.length} chars]`).trim().slice(0, 200);
      out.push({ kind: "secret", severity: "high", title: `Secret (${l.rule}) committed in ${path}`, path, line, column, excerpt, rule: l.rule, detail: "Move it to an environment variable or a secret manager, rotate it (it must be treated as leaked), and add the file pattern to .gitignore." });
    }
  }
  return out;
}

/** Dependencies declared in manifests and lockfiles (lockfile versions are exact; manifest ranges are not). */
export function workspaceDependencies(files: Record<string, string>): Dependency[] {
  const out: Dependency[] = [];
  for (const [path, text] of Object.entries(files)) {
    if (SKIP.test(path)) continue;
    const locked = parseLockfile(path, text);
    if (locked.length) { out.push(...locked.map((d) => ({ ...d, source: path }))); continue; }
    const m = parseManifest(path, text);
    if (m) out.push(...m.dependencies.map((d) => ({ ...d, source: path })));
  }
  return out;
}

/** Line of a package's declaration in its manifest (first line that mentions the name), 1 when not found. */
export function declarationLine(text: string, name: string): number {
  const lines = text.split("\n");
  const q = name.toLowerCase();
  const i = lines.findIndex((l) => { const t = l.toLowerCase(); return t.includes(`"${q}"`) || t.includes(`'${q}'`) || new RegExp(`(^|[\\s/:"'])${q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([\\s=<>~!@:"',]|$)`).test(t); });
  return i >= 0 ? i + 1 : 1;
}

const SEV: Record<Vulnerability["severity"], SecFinding["severity"]> = { critical: "high", high: "high", medium: "medium", low: "low", unknown: "info" };

/** Known vulnerabilities via OSV.dev for exact versions. Sends package names + versions to api.osv.dev. */
export async function scanDependencies(files: Record<string, string>, o: OsvOptions = {}): Promise<{ findings: SecFinding[]; checked: number; skipped: number; dependencies: number }> {
  const deps = workspaceDependencies(files);
  if (!checkable(deps).length) return { findings: [], checked: 0, skipped: new Set(deps.map((d) => `${d.ecosystem}:${d.name}`)).size, dependencies: deps.length };
  const r = await checkVulnerabilities(deps, o);
  const findings = r.items.map((v): SecFinding => {
    const text = files[v.source] ?? ""; const line = declarationLine(text, v.package);
    return { kind: "vulnerability", severity: SEV[v.severity], title: `Known vulnerability in ${v.package}@${v.version}`, path: v.source, line, excerpt: (text.split("\n")[line - 1] ?? "").trim().slice(0, 200), ids: v.ids, detail: `${v.summary}${v.fixed?.length ? ` Fixed in ${v.fixed.join(", ")}.` : " No fixed version reported."} ${v.ids.slice(0, 4).join(", ")} (${v.severity}).` };
  });
  return { findings, checked: r.checked, skipped: r.skipped, dependencies: deps.length };
}

/** The workspace scan as an investigation-shaped object, so the existing CycloneDX / SARIF exporters can be reused. */
function asInvestigation(name: string, deps: Dependency[], findings: SecFinding[]): Investigation {
  const evidence: Evidence[] = []; const fs: Finding[] = [];
  findings.forEach((f, i) => {
    const id = `ev_sec_${i}`;
    evidence.push({ id, kind: "observed", method: f.kind === "secret" ? "gitleaks" : "osv", source: `${f.path}#L${f.line}${f.column ? `C${f.column}` : ""}`, timestamp: new Date().toISOString(), confidence: 1, summary: f.title, snippet: f.excerpt });
    fs.push({ id: `fd_sec_${i}`, area: "security", severity: f.severity, title: f.title, detail: f.detail, evidence: [id] });
  });
  return { id: `workspace-${name}`, name, dependencies: deps, findings: fs, evidence, finishedAt: new Date().toISOString() } as unknown as Investigation;
}

export const workspaceSbom = (name: string, files: Record<string, string>) => toCycloneDX(asInvestigation(name, workspaceDependencies(files), []));
export const findingsSarif = (name: string, findings: SecFinding[]) => toSarif(asInvestigation(name, [], findings));

/** Markdown report with file:line evidence. */
export function securityReport(findings: SecFinding[], o: { scanned?: string[]; notes?: string[] } = {}): string {
  const order = ["high", "medium", "low", "info"];
  const sorted = [...findings].sort((a, b) => order.indexOf(a.severity) - order.indexOf(b.severity) || a.path.localeCompare(b.path) || a.line - b.line);
  const head = `# Security findings\n\n${o.scanned?.length ? `Scanners: ${o.scanned.join(", ")}.\n\n` : ""}${sorted.length ? `${sorted.length} finding(s).` : "No findings."}${o.notes?.length ? `\n\n${o.notes.map((n) => `> ${n}`).join("\n")}` : ""}`;
  return `${head}\n\n${sorted.map((f) => `## [${f.severity.toUpperCase()}] ${f.title}\n- Evidence: \`${f.path}:${f.line}\`${f.excerpt ? ` — \`${f.excerpt.replace(/`/g, "'")}\`` : ""}\n- ${f.detail}`).join("\n\n")}\n`;
}
