/**
 * Host tools for Agent Teams: the QA tester's live-preview tools, the DevSecOps engineer's scanners, and the Designer's
 * Juice-1 tool. Pure wiring over core modules; the host supplies the preview frame, the network fetch and the Juice call.
 */
import { inScope, type HostTool } from "./team.js";
import type { WorkspaceFS } from "./agents.js";
import { buildHtmlDocument } from "../preview/files.js";
import { withTestDriver, type PreviewHost } from "../preview/driver.js";
import { findingsSarif, scanDependencies, scanSecrets, securityReport, workspaceSbom, type SecFinding } from "../security/workspace.js";
import type { DesignResult } from "../integrations/juice.js";

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, required, additionalProperties: false });
const files = (fs: WorkspaceFS) => Object.fromEntries(fs.list().map((p) => [p, fs.read(p) ?? ""]));
const fmt = (v: unknown) => JSON.stringify(v, null, 1).slice(0, 8_000);

/** Pick the page to open: the given path, else the first index.html (shortest path). */
export function pickPage(paths: string[], wanted?: string): string | undefined {
  if (wanted) return paths.includes(wanted) ? wanted : undefined;
  return paths.filter((p) => /(?:^|\/)index\.html?$/i.test(p)).sort((a, b) => a.split("/").length - b.split("/").length || a.length - b.length)[0] ?? paths.find((p) => /\.html?$/i.test(p));
}

export function previewTools(host: PreviewHost): Record<string, HostTool> {
  const res = (r: { ok: boolean; result?: unknown; error?: string }) => (r.ok ? fmt(r.result) : `Error: ${r.error}`);
  return {
    preview_open: {
      def: { name: "preview_open", description: "Load an HTML page from the workspace (with its local CSS/JS) in the sandboxed live preview. Call again after files change to reload. Returns the page title.", parameters: obj({ path: { type: "string", description: "e.g. web/index.html; default: the first index.html" } }) },
      async run(a, c) {
        const all = files(c.fs); const page = pickPage(Object.keys(all), a.path ? String(a.path) : undefined);
        if (!page) return a.path ? `Error: ${a.path} does not exist` : "Error: there is no HTML page in the workspace to open";
        const html = withTestDriver(buildHtmlDocument(all, page));
        try { const r = await host.load(html, { signal: c.signal }); c.log(`Opened ${page} in the live preview`); return `Opened ${page} — title: “${r.title}”`; }
        catch (e) { return `Error: ${(e as Error).message}`; }
      },
    },
    preview_query: { def: { name: "preview_query", description: "Read matching elements in the running app: tag, visible text, visibility and key attributes (or one attribute). Selector: CSS, or text=Label.", parameters: obj({ selector: { type: "string" }, attr: { type: "string" } }, ["selector"]) }, run: async (a) => res(await host.call("query", { selector: String(a.selector ?? ""), attr: a.attr ? String(a.attr) : undefined })) },
    preview_click: { def: { name: "preview_click", description: "Click the first element matching the selector (CSS or text=Label) in the running app.", parameters: obj({ selector: { type: "string" } }, ["selector"]) }, run: async (a) => res(await host.call("click", { selector: String(a.selector ?? "") })) },
    preview_type: { def: { name: "preview_type", description: "Type text into an input/textarea/select (fires input and change); enter=true also presses Enter and submits its form.", parameters: obj({ selector: { type: "string" }, text: { type: "string" }, enter: { type: "boolean" } }, ["selector", "text"]) }, run: async (a) => res(await host.call("type", { selector: String(a.selector ?? ""), text: String(a.text ?? ""), enter: !!a.enter })) },
    preview_wait: { def: { name: "preview_wait", description: "Wait (up to timeout_ms, max 15000) until an element is visible and/or the page contains a text.", parameters: obj({ selector: { type: "string" }, text: { type: "string" }, timeout_ms: { type: "number" } }) }, run: async (a) => res(await host.call("wait", { selector: a.selector ? String(a.selector) : undefined, text: a.text ? String(a.text) : undefined, timeoutMs: Number(a.timeout_ms) || 3000 })) },
    preview_console: { def: { name: "preview_console", description: "Console errors (incl. uncaught exceptions and rejections) and warnings captured in the running app since it was opened.", parameters: obj({}) }, run: async () => res(await host.call("console")) },
  };
}

export interface SecurityToolOptions {
  /** Fetch for OSV.dev; absent (or local-only) = dependency check unavailable, said so honestly. */
  osvFetch?: typeof fetch;
  osvUnavailable?: string;
  projectName?: string;
}

export function securityTools(o: SecurityToolOptions): Record<string, HostTool> {
  let last: SecFinding[] = [];
  const keep = (f: SecFinding[]) => { const k = (x: SecFinding) => `${x.kind}:${x.path}:${x.line}:${x.title}`; const m = new Map(last.map((x) => [k(x), x])); for (const x of f) m.set(k(x), x); last = [...m.values()]; };
  const lines = (f: SecFinding[]) => f.map((x) => `[${x.severity}] ${x.path}:${x.line} ${x.title}${x.excerpt ? ` — ${x.excerpt}` : ""}`).join("\n");
  return {
    scan_secrets: { def: { name: "scan_secrets", description: "Scan every workspace file with gitleaks' rules. Returns file:line findings with the secret redacted.", parameters: obj({}) }, run(_a, c) { const f = scanSecrets(files(c.fs)); keep(f); return f.length ? `${f.length} secret(s):\n${lines(f)}` : "No secrets found (gitleaks rules)."; } },
    scan_dependencies: {
      def: { name: "scan_dependencies", description: "Parse manifests/lockfiles and check exact versions against OSV.dev for known vulnerabilities (sends package names + versions to api.osv.dev).", parameters: obj({}) },
      async run(_a, c) {
        if (!o.osvFetch) return `Error: the dependency check is unavailable: ${o.osvUnavailable ?? "no network access to api.osv.dev"}`;
        try {
          const r = await scanDependencies(files(c.fs), { fetch: o.osvFetch, signal: c.signal }); keep(r.findings);
          return `${r.dependencies} dependencies declared; ${r.checked} exact versions checked; ${r.skipped} skipped (ranges, not exact versions).\n${r.findings.length ? `${r.findings.length} vulnerable:\n${lines(r.findings)}` : "No known vulnerabilities in the checked versions."}`;
        } catch (e) { return `Error: OSV.dev check failed: ${(e as Error).message}`; }
      },
    },
    export_sbom: { def: { name: "export_sbom", description: "Write a CycloneDX 1.5 SBOM of the workspace's declared dependencies.", parameters: obj({ path: { type: "string", description: "default security/sbom.cdx.json" } }) }, run(a, c) { const p = String(a.path || "security/sbom.cdx.json"); const bom = workspaceSbom(o.projectName ?? "workspace", files(c.fs)); try { c.fs.write(p, JSON.stringify(bom, null, 2)); } catch (e) { return `Error: ${(e as Error).message}`; } return `Wrote ${p} (${(bom.components as unknown[]).length} components)`; } },
    export_sarif: { def: { name: "export_sarif", description: "Write the findings of this run's scans as SARIF 2.1.0 (with file/line regions) and a Markdown report next to it.", parameters: obj({ path: { type: "string", description: "default security/findings.sarif" } }) }, run(a, c) { const p = String(a.path || "security/findings.sarif"); const md = p.replace(/\.sarif(\.json)?$/, "") + ".md"; try { c.fs.write(p, JSON.stringify(findingsSarif(o.projectName ?? "workspace", last), null, 2)); c.fs.write(md, securityReport(last)); } catch (e) { return `Error: ${(e as Error).message}`; } return `Wrote ${p} and ${md} (${last.length} finding(s))`; } },
  };
}

export interface JuiceToolOptions {
  /** Runs one Juice generation (create → poll → HTML). The host asks the user first (credits) and handles the key. */
  generate: (prompt: string, o: { signal?: AbortSignal; onProgress?: (line: string) => void }) => Promise<DesignResult>;
}

export function juiceTool(o: JuiceToolOptions): Record<string, HostTool> {
  return {
    design_with_juice: {
      def: { name: "design_with_juice", description: "Ask Juice-1 (MagicPath's design-taste model) for one finished, designed HTML page from a brief, and save it to the workspace. Takes 1–3 minutes and uses the user's Juice credits. Use the result as the design direction; do not restyle it.", parameters: obj({ prompt: { type: "string", description: "The brief in the user's words, with the real content they gave" }, path: { type: "string", description: "Where to save, e.g. design/landing.html" } }, ["prompt", "path"]) },
      async run(a, c) {
        const path = String(a.path ?? ""); if (!/\.html?$/i.test(path)) return "Error: path must end in .html";
        if (!inScope(path, c.agent.scope)) return `Error: ${path} is outside ${c.agent.name}'s write scope (${c.agent.scope.join(", ") || "read-only agent"}); nothing was sent to Juice`; // checked before spending credits
        try {
          const r = await o.generate(String(a.prompt ?? ""), { signal: c.signal, onProgress: c.log });
          c.fs.write(path, r.html);
          return `Wrote ${path} (${r.html.length} bytes) from Juice generation ${r.id}${r.title ? ` “${r.title}”` : ""}.${r.warnings.length ? ` Warnings: ${r.warnings.join(" ")}` : ""}`;
        } catch (e) { return `Error: ${(e as Error).message}`; }
      },
    },
  };
}
