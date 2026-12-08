import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { useNavigate } from "react-router";
import { ExternalLink, Github, Loader2, Rocket } from "lucide-react";
import { github, uid, type DeploymentRecord } from "@omniforge/core";
import { useApp } from "@/lib/store";
import { VC_KEY, ghOpts, publishBranch, publishPullRequest, publishToGitHub } from "@/lib/github";
import { vault } from "@/lib/vault";
import { blocked, preflight } from "@/lib/deploy";
import { Button, Field, Input, Segmented, Textarea } from "@/components/ui/primitives";
import { Dialog, DialogContent, Select } from "@/components/ui/overlay";
import { StaticPanel, VercelPanel } from "@/pages/Deployments";
import { detectFramework } from "@/lib/deploy";

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 52) || "app";
type Where = "new" | "existing" | "deploy";

/**
 * One "Publish" dialog for Remake, AI Studio and the Workspace: a new GitHub repository (public/private), a new branch of an
 * existing repository with or without a pull request (the base branch is never written to), or the existing Vercel /
 * Netlify / Cloudflare deploys. Every write still goes through the approval prompt.
 */
export function PublishDialog({ open, onOpenChange, files, name }: { open: boolean; onOpenChange: (o: boolean) => void; files: Record<string, string>; name: string }) {
  const { settings, mutate } = useApp(); const nav = useNavigate();
  const [where, setWhere] = useState<Where>("new");
  const [url, setUrl] = useState<string | null>(null);
  const checks = useMemo(() => preflight(files), [files]);
  const stop = blocked(checks);
  const list = () => Object.entries(files).map(([path, data]) => ({ path, data }));
  const record = (d: { provider: DeploymentRecord["provider"]; url?: string; status: string; detail?: string }) => mutate((p) => ({ ...p, deployments: [{ id: uid("dep"), at: new Date().toISOString(), ...d }, ...p.deployments] }));
  const connected = !!settings.github.login;
  const [hasVc, setHasVc] = useState(false);
  useEffect(() => { if (open) { setUrl(null); void vault.get(VC_KEY).then((t) => setHasVc(!!t)).catch(() => setHasVc(false)); } }, [open]);
  const failing = checks.filter((c) => c.status === "fail");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Publish" description={`${Object.keys(files).length} file${Object.keys(files).length === 1 ? "" : "s"} from “${name}”. Nothing is sent until you approve it.`} className="max-w-xl">
        <div className="space-y-4" data-testid="publish-dialog">
          <Segmented size="sm" value={where} onChange={(w) => { setWhere(w); setUrl(null); }} options={[{ value: "new", label: "New repository" }, { value: "existing", label: "Existing repository" }, { value: "deploy", label: "Deploy" }]} />
          {failing.length > 0 && <ul className="space-y-1 rounded-lg border border-bad/30 bg-bad/5 p-2 text-xs text-bad" data-testid="publish-preflight">{failing.map((c) => <li key={c.id}><b>{c.label}:</b> {c.detail}</li>)}</ul>}
          {where !== "deploy" && !connected ? <div className="space-y-3 text-[13px] text-muted"><p>Connect GitHub (a personal access token, kept in the vault) to publish from here.</p><Button variant="secondary" onClick={() => { onOpenChange(false); nav("/integrations"); }}>Connect GitHub</Button></div>
            : where === "new" ? <NewRepo files={list} name={name} blocked={stop} record={record} setUrl={setUrl} />
            : where === "existing" ? <ExistingRepo files={list} name={name} blocked={stop} record={record} setUrl={setUrl} />
            : <div className="max-h-[60vh] space-y-4 overflow-y-auto pr-1"><VercelPanel files={files} fw={detectFramework(files)} blocked={stop} hasToken={hasVc} name={slug(name)} record={record} teamId={settings.vercel.teamId} /><StaticPanel files={files} blocked={stop} name={slug(name)} record={record} /></div>}
          {url && <a href={url} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1 break-all text-[13px] text-accent hover:underline" data-testid="publish-result">{url}<ExternalLink className="size-3 shrink-0" /></a>}
        </div>
      </DialogContent>
    </Dialog>
  );
}

type Rec = (d: { provider: DeploymentRecord["provider"]; url?: string; status: string; detail?: string }) => void;

function NewRepo({ files, name, blocked: stop, record, setUrl }: { files: () => { path: string; data: string }[]; name: string; blocked: boolean; record: Rec; setUrl: (u: string) => void }) {
  const [n, setN] = useState(slug(name)); const [visibility, setVisibility] = useState<"private" | "public">("private"); const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try { const r = await publishToGitHub(n, files(), { private: visibility === "private", description: "Created with OmniForge RE (Remake)" }); setUrl(r.url); record({ provider: "github", url: r.url, status: `pushed ${files().length} files to a new ${visibility} repository (commit ${String(r.commit?.sha ?? "").slice(0, 7)})` }); toast.success(`Created ${r.repo}`); }
    catch (e) { toast.error((e as Error).message); if (!/cancelled/i.test((e as Error).message)) record({ provider: "github", status: "failed", detail: (e as Error).message }); } finally { setBusy(false); }
  };
  return (
    <div className="space-y-3">
      <Field label="Repository name"><Input value={n} onChange={(e) => setN(slug(e.target.value))} spellCheck={false} /></Field>
      <Field label="Visibility" group><Segmented size="sm" value={visibility} onChange={setVisibility} options={[{ value: "private", label: "Private" }, { value: "public", label: "Public" }]} /></Field>
      <Button variant="primary" icon={busy ? <Loader2 className="size-4 animate-spin" /> : <Github className="size-4" />} disabled={stop || busy || !n} onClick={go}>Create repository & push</Button>
    </div>
  );
}

function ExistingRepo({ files, name, blocked: stop, record, setUrl }: { files: () => { path: string; data: string }[]; name: string; blocked: boolean; record: Rec; setUrl: (u: string) => void }) {
  type Repo = { full_name: string; private: boolean; default_branch: string };
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const [repos, setRepos] = useState<Repo[] | null>(null); const [loading, setLoading] = useState(false);
  const [repo, setRepo] = useState(""); const [base, setBase] = useState("main"); const [branch, setBranch] = useState(`remake/${slug(name)}-${stamp}`);
  const [pr, setPr] = useState(true); const [title, setTitle] = useState(`Remake: ${name}`); const [body, setBody] = useState(""); const [busy, setBusy] = useState(false);
  const load = async () => { setLoading(true); try { const r = await github.listRepos(await ghOpts(), 100); setRepos(r); if (r[0] && !repo) { setRepo(r[0].full_name); setBase(r[0].default_branch); } } catch (e) { toast.error((e as Error).message); } finally { setLoading(false); } };
  const bad = github.branchNameProblem(branch) ?? (branch === base ? "Must differ from the base branch." : null); const okRepo = /^[\w.-]+\/[\w.-]+$/.test(repo);
  const go = async () => {
    setBusy(true);
    try {
      if (pr) { const r = await publishPullRequest(repo, files(), { base, branch, title, body: body || undefined }); setUrl(r.url); record({ provider: "github", url: r.url, status: `pull request #${r.number} opened on ${repo} (${files().length} files, commit ${r.commit.sha.slice(0, 7)})` }); toast.success(`Pull request #${r.number} opened`); }
      else { const r = await publishBranch(repo, files(), { base, branch, message: title }); setUrl(r.url); record({ provider: "github", url: r.url, status: `pushed ${r.files} files to new branch ${branch} of ${repo} (commit ${r.sha.slice(0, 7)}; ${base} untouched)` }); toast.success(`Pushed to branch ${branch}`); }
    } catch (e) { toast.error((e as Error).message); if (!/cancelled/i.test((e as Error).message)) record({ provider: "github", status: "failed", detail: (e as Error).message }); } finally { setBusy(false); }
  };
  return (
    <div className="space-y-3">
      {repos === null ? <div className="space-y-2"><Field label="Repository (owner/name)"><Input value={repo} onChange={(e) => setRepo(e.target.value.trim())} placeholder="octocat/hello-world" spellCheck={false} /></Field><Button size="xs" variant="ghost" loading={loading} onClick={load}>Pick from my repositories</Button></div>
        : <Field label="Repository" group><Select label="Repository" value={repo} onValueChange={(v) => { setRepo(v); const r = repos.find((x) => x.full_name === v); if (r) setBase(r.default_branch); }} options={repos.map((r) => ({ value: r.full_name, label: r.full_name, hint: r.private ? "private" : "public" }))} /></Field>}
      <div className="grid grid-cols-2 gap-3"><Field label="Base branch"><Input value={base} onChange={(e) => setBase(e.target.value.trim())} spellCheck={false} /></Field><Field label="New branch" hint={bad ?? undefined}><Input value={branch} onChange={(e) => setBranch(e.target.value.trim())} spellCheck={false} aria-invalid={!!bad} /></Field></div>
      <label className="flex items-center gap-2 text-[13px]"><input type="checkbox" checked={pr} onChange={(e) => setPr(e.target.checked)} />Open a pull request</label>
      <Field label={pr ? "Pull request title" : "Commit message"}><Input value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
      {pr && <Field label="Description (optional)"><Textarea rows={2} value={body} onChange={(e) => setBody(e.target.value)} /></Field>}
      <p className="text-xs text-muted">Commits {files().length} file{files().length === 1 ? "" : "s"} to the new branch{pr ? " and opens the pull request" : " only — no pull request"}. “{base || "base"}” is never modified, and no files are deleted.</p>
      <Button variant="primary" icon={busy ? <Loader2 className="size-4 animate-spin" /> : pr ? <Github className="size-4" /> : <Rocket className="size-4" />} disabled={stop || busy || !okRepo || !!bad || !base || !title.trim() || files().length === 0} onClick={go}>{pr ? "Push & open pull request" : "Push branch"}</Button>
    </div>
  );
}
