import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { FolderOpen, Github, Puzzle, TriangleAlert, Upload } from "lucide-react";
import { pluginSummary, pluginsOf, type PluginBundle } from "@omniforge/core";
import { previewGithub, previewUpload } from "@/lib/pluginPreview";
import { installPlugins, installedPlugins, removePlugin, setPluginEnabled, subscribePlugins, type InstalledPlugin } from "@/lib/plugins";
import { Badge, Button, Card, CardBody, CardHeader, CardTitle, Input } from "@/components/ui/primitives";
import { Switch } from "@/components/ui/overlay";

const Untrusted = () => <Badge tone="warn" title="Written by a third party. Review it before installing; OmniForge never runs plugin code.">untrusted, review</Badge>;

function Section({ title, items }: { title: string; items: { key: string; label: string; detail?: string; bad?: string; flags?: string[] }[] }) {
  if (!items.length) return null;
  return (
    <div data-testid={`plugin-preview-${title.toLowerCase().replace(/\s+/g, "-")}`}>
      <p className="flex items-center gap-2 text-xs font-medium text-muted">{title} ({items.length}) <Untrusted /></p>
      <ul className="mt-1 space-y-0.5 text-xs">{items.map((i) => <li key={i.key} className="break-words"><span className={i.bad ? "font-mono text-bad line-through" : "font-mono"}>{i.label}</span>{i.detail && <span className="text-muted"> — {i.detail}</span>}{i.bad && <span className="block text-bad">Refused: {i.bad}</span>}{i.flags?.length ? <Badge tone="warn" className="ml-1" title={i.flags.join(", ")}>contains instruction-like text</Badge> : null}</li>)}</ul>
    </div>
  );
}

function PluginDetails({ p }: { p: Omit<PluginBundle, "marketplace"> }) {
  return (
    <div className="space-y-2">
      <Section title="Skills" items={p.skills.map((s) => ({ key: s.name, label: s.name, detail: s.description, flags: s.flags }))} />
      <Section title="Commands" items={p.commands.map((c) => ({ key: c.name, label: `/${p.plugin.name}:${c.name}${c.argumentHint ? ` ${c.argumentHint}` : ""}`, detail: c.description, flags: c.flags }))} />
      <Section title="Agents" items={p.agents.map((a) => ({ key: a.name, label: a.name, detail: a.description, flags: a.flags }))} />
      <Section title="MCP servers" items={p.mcpServers.map((s) => ({ key: s.name, label: s.display, detail: s.spec ? "added switched off; enable and approve it under MCP tools" : undefined, bad: s.problem }))} />
    </div>
  );
}

/** Plugins (Claude Code plugin format): install from GitHub or an upload, preview first, then enable/disable/remove. */
export function PluginsCard() {
  const [list, setList] = useState<InstalledPlugin[]>([]); const [preview, setPreview] = useState<PluginBundle | null>(null);
  const [repo, setRepo] = useState(""); const [subdir, setSubdir] = useState(""); const [busy, setBusy] = useState<string | null>(null);
  const zip = useRef<HTMLInputElement>(null); const dir = useRef<HTMLInputElement>(null);
  const refresh = async () => setList([...(await installedPlugins())]);
  useEffect(() => { void refresh(); return subscribePlugins(() => void refresh()); }, []);
  const run = async (what: string, f: () => Promise<PluginBundle>) => { setBusy(what); setPreview(null); try { setPreview(await f()); } catch (e) { toast.error((e as Error).message); } finally { setBusy(null); } };
  const onFiles = (fl: FileList | null) => { if (fl?.length) void run("upload", () => previewUpload([...fl])); };
  const plugins = preview ? pluginsOf(preview) : [];
  const installable = plugins.filter((p) => { const s = pluginSummary(p); return s.skills + s.commands + s.agents + s.mcp > 0; });
  const install = async () => { if (!preview) return; setBusy("install"); try { const added = await installPlugins({ ...preview, marketplace: preview.marketplace?.filter((p) => installable.includes(p)) }); toast.success(`Installed ${added.map((p) => p.plugin.name).join(", ")}`); setPreview(null); } finally { setBusy(null); } };
  return (
    <Card><CardHeader><CardTitle className="flex items-center gap-2"><Puzzle className="size-4" />Plugins</CardTitle></CardHeader>
      <CardBody className="space-y-3 text-[13px]">
        <p className="text-muted">Plugins in the Claude Code format bundle skills, slash commands (<span className="font-mono">/plugin:command</span> in AI Chat), agent personas and MCP servers. Everything in a plugin is third-party text: you see it before installing, hooks and scripts are never run, and its MCP servers are added switched off so each still needs your approval.</p>
        <div className="grid gap-2 sm:grid-cols-[1fr_12rem_auto]">
          <Input value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="owner/repo or https://github.com/owner/repo" aria-label="GitHub repository" onKeyDown={(e) => { if (e.key === "Enter" && repo.trim()) void run("github", () => previewGithub(repo, subdir)); }} />
          <Input value={subdir} onChange={(e) => setSubdir(e.target.value)} placeholder="subfolder (optional)" aria-label="Plugin subfolder" />
          <Button size="sm" variant="secondary" icon={<Github className="size-4" />} loading={busy === "github"} disabled={!repo.trim()} onClick={() => void run("github", () => previewGithub(repo, subdir))}>Install from GitHub</Button>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" icon={<Upload className="size-4" />} loading={busy === "upload"} onClick={() => zip.current?.click()}>Upload plugin (.zip)</Button>
          <Button size="sm" variant="secondary" icon={<FolderOpen className="size-4" />} onClick={() => dir.current?.click()}>Upload plugin folder</Button>
          <input ref={zip} type="file" accept=".zip" hidden aria-label="Plugin archive" onChange={(e) => { onFiles(e.target.files); e.target.value = ""; }} />
          <input ref={dir} type="file" hidden aria-label="Plugin folder" {...({ webkitdirectory: "" } as Record<string, string>)} onChange={(e) => { onFiles(e.target.files); e.target.value = ""; }} />
        </div>
        {preview && <section aria-label="Plugin preview" data-testid="plugin-preview" className="space-y-3 rounded-lg border border-warn/40 bg-overlay/40 p-3">
          <p className="text-xs text-warn">Review before installing. Plugin text comes from a third party and may try to steer agents.</p>
          {preview.marketplace && <p className="text-xs text-muted">Marketplace <span className="font-medium">{preview.plugin.name}</span> lists {preview.marketplace.length} plugin(s).</p>}
          {plugins.map((p) => <div key={`${p.plugin.root}:${p.plugin.name}`} className="space-y-2">
            <p><span className="font-medium">{p.plugin.name}</span>{p.plugin.version && <Badge className="ml-1.5">v{p.plugin.version}</Badge>} {p.plugin.source.kind === "github" ? <span className="font-mono text-[11px] text-muted" data-testid="plugin-preview-source">{p.plugin.source.url}{p.plugin.root ? `/${p.plugin.root}` : ""}{p.plugin.source.sha ? ` @ ${p.plugin.source.sha.slice(0, 12)}` : ""}</span> : <Badge>upload</Badge>}</p>
            {p.plugin.description && <p className="text-xs text-muted">{p.plugin.description}</p>}
            <PluginDetails p={p} />
            {p.problems.length > 0 && <ul className="space-y-0.5 text-xs text-warn">{p.problems.slice(0, 12).map((x, i) => <li key={i} className="flex gap-1.5"><TriangleAlert className="mt-0.5 size-3.5 shrink-0" /><span className="break-all">{x.path}: {x.problem}</span></li>)}</ul>}
          </div>)}
          {preview.marketplace && preview.problems.length > 0 && <ul className="space-y-0.5 text-xs text-warn">{preview.problems.slice(0, 12).map((x, i) => <li key={i}>{x.path}: {x.problem}</li>)}</ul>}
          <div className="flex gap-2"><Button size="sm" disabled={!installable.length} loading={busy === "install"} onClick={() => void install()}>Install{installable.length > 1 ? ` ${installable.length} plugins` : ""}</Button><Button size="sm" variant="ghost" onClick={() => setPreview(null)}>Cancel</Button></div>
        </section>}
        {list.length > 0 && <ul className="divide-y divide-line rounded-lg border border-line" data-testid="plugins-list">{list.map((p) => { const s = pluginSummary(p); return (
          <li key={p.id} className="space-y-1 px-3 py-2.5">
            <div className="flex items-center gap-2"><span className="font-medium">{p.plugin.name}</span>{p.plugin.version && <Badge>v{p.plugin.version}</Badge>}<span className="min-w-0 flex-1 truncate text-xs text-muted">{s.skills} skill(s) · {s.commands} command(s) · {s.agents} agent(s) · {s.mcp} MCP server(s){p.plugin.source.kind === "github" ? ` · ${p.plugin.source.url}${p.plugin.source.sha ? `@${p.plugin.source.sha.slice(0, 7)}` : ""}` : " · upload"}</span>
              <Button size="xs" variant="ghost" aria-label={`Remove plugin ${p.plugin.name}`} onClick={() => void removePlugin(p.id)}>Remove</Button>
              <Switch aria-label={`Enable plugin ${p.plugin.name}`} checked={p.enabled} onCheckedChange={(on: boolean) => void setPluginEnabled(p.id, on)} /></div>
            {p.agents.length > 0 && <p className="text-xs text-muted">Personas: {p.agents.map((a) => a.name).join(", ")}</p>}
          </li>); })}</ul>}
      </CardBody></Card>
  );
}
