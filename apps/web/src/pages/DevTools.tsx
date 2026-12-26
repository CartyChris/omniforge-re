import { lazy, Suspense, useEffect, useMemo, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router";
import { Binary, Braces, CalendarClock, Clock, Fingerprint, GitCompare, Globe, Hash, KeyRound, Link2, Palette, Regex, Send, Type } from "lucide-react";
import * as T from "@omniforge/core";
import { Badge, Button, CopyButton, Input, SectionTitle, Segmented, Textarea } from "@/components/ui/primitives";
import { cn } from "@/lib/utils";
import { runRegex, type RegexOutcome } from "@/lib/regex";

const LazyDiff = lazy(async () => { await import("@/lib/monaco"); const m = await import("@/components/workspace/Editor"); return { default: m.DiffView }; });

type ToolId = "json" | "jwt" | "encode" | "hash" | "regex" | "diff" | "time" | "color" | "base" | "text" | "url" | "cron" | "ids" | "http";
const TOOLS: { id: ToolId; label: string; icon: ReactNode; desc: string }[] = [
  { id: "json", label: "JSON", icon: <Braces className="size-4" />, desc: "Format, minify, sort keys, YAML ⇄ JSON, TypeScript types" },
  { id: "jwt", label: "JWT decoder", icon: <KeyRound className="size-4" />, desc: "Header, claims and expiry — decoded locally, never verified or sent" },
  { id: "encode", label: "Encode / decode", icon: <Binary className="size-4" />, desc: "Base64 (incl. URL-safe), URL and HTML entities" },
  { id: "hash", label: "Hashes", icon: <Hash className="size-4" />, desc: "SHA-1/256/384/512 of text, via Web Crypto" },
  { id: "regex", label: "Regex tester", icon: <Regex className="size-4" />, desc: "Live matches, groups and replace" },
  { id: "diff", label: "Diff", icon: <GitCompare className="size-4" />, desc: "Side-by-side text diff" },
  { id: "time", label: "Timestamps", icon: <Clock className="size-4" />, desc: "Unix seconds/ms ⇄ ISO dates" },
  { id: "color", label: "Colours", icon: <Palette className="size-4" />, desc: "HEX/RGB/HSL and WCAG contrast" },
  { id: "base", label: "Number bases", icon: <Binary className="size-4" />, desc: "Binary, octal, decimal, hex (big integers)" },
  { id: "text", label: "Case & text", icon: <Type className="size-4" />, desc: "camelCase, snake_case, kebab-case… and counts" },
  { id: "url", label: "URL parser", icon: <Link2 className="size-4" />, desc: "Break a URL into parts and edit its query" },
  { id: "cron", label: "Cron", icon: <CalendarClock className="size-4" />, desc: "Next run times of a cron schedule" },
  { id: "ids", label: "UUID / ULID", icon: <Fingerprint className="size-4" />, desc: "Random UUID v4 and time-sortable ULIDs" },
  { id: "http", label: "HTTP client", icon: <Globe className="size-4" />, desc: "Send a request and inspect the response" },
];

export default function DevTools() {
  const [params, setParams] = useSearchParams();
  const tool = (TOOLS.find((t) => t.id === params.get("tool"))?.id ?? "json") as ToolId;
  const meta = TOOLS.find((t) => t.id === tool)!;
  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-4 p-4 sm:p-6">
      <SectionTitle title="Dev Tools" sub="Everyday developer utilities that run entirely in your browser — nothing you paste here leaves your device (except requests you send with the HTTP client)." />
      <div className="grid gap-4 md:grid-cols-[13rem_1fr]">
        <nav aria-label="Tools" className="flex gap-1 overflow-x-auto md:flex-col md:overflow-visible [scrollbar-width:none]">
          {TOOLS.map((t) => <button key={t.id} type="button" aria-current={t.id === tool ? "page" : undefined} onClick={() => setParams({ tool: t.id }, { replace: true })} className={cn("flex shrink-0 items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm transition", t.id === tool ? "bg-accent-soft font-medium text-fg" : "text-muted hover:bg-elevated hover:text-fg")}>{t.icon}{t.label}</button>)}
        </nav>
        <section aria-labelledby="tool-title" className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-4">
          <h2 id="tool-title" className="flex items-center gap-2 text-base font-semibold">{meta.icon}{meta.label}</h2>
          <p className="mb-3 mt-0.5 text-sm text-muted">{meta.desc}</p>
          {tool === "json" && <JsonTool />}{tool === "jwt" && <JwtTool />}{tool === "encode" && <EncodeTool />}{tool === "hash" && <HashTool />}
          {tool === "regex" && <RegexTool />}{tool === "diff" && <DiffTool />}{tool === "time" && <TimeTool />}{tool === "color" && <ColorTool />}
          {tool === "base" && <BaseTool />}{tool === "text" && <TextTool />}{tool === "url" && <UrlTool />}{tool === "cron" && <CronTool />}
          {tool === "ids" && <IdTool />}{tool === "http" && <HttpTool />}
        </section>
      </div>
    </div>
  );
}

const mono = "font-mono text-[13px]";
function Out({ label, value, error, testId }: { label: string; value?: string; error?: string; testId?: string }) {
  return <div className="space-y-1"><div className="flex items-center justify-between"><span className="text-xs font-medium text-muted">{label}</span>{value && <CopyButton text={value} />}</div>
    {error ? <p role="alert" className="rounded-lg border border-bad/40 bg-bad/10 px-3 py-2 text-sm text-bad" data-testid={testId}>{error}</p>
      : <pre className={cn(mono, "max-h-[28rem] min-h-10 overflow-auto whitespace-pre-wrap break-all rounded-lg border border-line bg-bg p-3")} data-testid={testId}>{value}</pre>}</div>;
}
function Row({ k, v }: { k: string; v: string }) { return <div className="flex items-center gap-2 border-b border-line py-1.5 last:border-0"><span className="w-36 shrink-0 text-xs text-muted">{k}</span><code className={cn(mono, "min-w-0 flex-1 break-all")}>{v}</code><CopyButton text={v} label="" /></div>; }
const res = <V,>(r: T.Result<V>) => (r.ok ? { value: r.value } : { error: r.error });

function JsonTool() {
  const [src, setSrc] = useState('{"name":"OmniForge","tags":["re","ai"],"owner":{"login":"you"},"stars":42}');
  const [mode, setMode] = useState<"pretty" | "min" | "sorted" | "yaml" | "fromYaml" | "ts">("pretty");
  const r = useMemo(() => mode === "pretty" ? T.formatJson(src) : mode === "min" ? T.formatJson(src, "min") : mode === "sorted" ? T.formatJson(src, 2, true) : mode === "yaml" ? T.jsonToYaml(src) : mode === "fromYaml" ? T.yamlToJson(src) : T.jsonToTypeScript(src), [src, mode]);
  return <div className="space-y-3"><Segmented size="sm" value={mode} onChange={setMode} options={[{ value: "pretty", label: "Pretty" }, { value: "min", label: "Minify" }, { value: "sorted", label: "Sort keys" }, { value: "yaml", label: "→ YAML" }, { value: "fromYaml", label: "YAML →" }, { value: "ts", label: "→ TypeScript" }]} />
    <Textarea aria-label="JSON input" className={cn(mono, "min-h-40")} value={src} onChange={(e) => setSrc(e.target.value)} spellCheck={false} />
    <Out label="Result" {...res(r)} testId="json-out" /></div>;
}

function JwtTool() {
  const [tok, setTok] = useState("");
  const r = useMemo(() => (tok.trim() ? T.decodeJwt(tok) : undefined), [tok]);
  return <div className="space-y-3"><Textarea aria-label="JWT" placeholder="Paste a JWT (eyJ…)" className={cn(mono, "min-h-24")} value={tok} onChange={(e) => setTok(e.target.value)} spellCheck={false} />
    {r && !r.ok && <Out label="Error" error={r.error} />}
    {r?.ok && <><div className="flex flex-wrap gap-2">{r.value.expired !== undefined && <Badge tone={r.value.expired ? "bad" : "ok"}>{r.value.expired ? "Expired" : "Not expired"}</Badge>}<Badge tone="warn">Signature not verified</Badge></div>
      <div className="rounded-lg border border-line px-3">{r.value.issuedAt && <Row k="Issued (iat)" v={r.value.issuedAt} />}{r.value.expiresAt && <Row k="Expires (exp)" v={r.value.expiresAt} />}{r.value.notBefore && <Row k="Not before (nbf)" v={r.value.notBefore} />}</div>
      <Out label="Header" value={JSON.stringify(r.value.header, null, 2)} /><Out label="Payload" value={JSON.stringify(r.value.payload, null, 2)} testId="jwt-payload" /></>}</div>;
}

function EncodeTool() {
  const [src, setSrc] = useState("Hello, wörld! <tag> & 'quotes'");
  const [kind, setKind] = useState<"b64" | "b64url" | "url" | "html">("b64"); const [dir, setDir] = useState<"enc" | "dec">("enc");
  const r: T.Result<string> = useMemo(() => {
    if (dir === "enc") return { ok: true, value: kind === "b64" ? T.base64Encode(src) : kind === "b64url" ? T.base64Encode(src, true) : kind === "url" ? T.urlEncode(src) : T.htmlEscape(src) };
    return kind === "url" ? T.urlDecode(src) : kind === "html" ? { ok: true, value: T.htmlUnescape(src) } : T.base64Decode(src);
  }, [src, kind, dir]);
  return <div className="space-y-3"><div className="flex flex-wrap gap-2"><Segmented size="sm" value={kind} onChange={setKind} options={[{ value: "b64", label: "Base64" }, { value: "b64url", label: "Base64url" }, { value: "url", label: "URL" }, { value: "html", label: "HTML" }]} /><Segmented size="sm" value={dir} onChange={setDir} options={[{ value: "enc", label: "Encode" }, { value: "dec", label: "Decode" }]} />
    {r.ok && <Button size="xs" variant="ghost" onClick={() => { setSrc(r.value); setDir(dir === "enc" ? "dec" : "enc"); }}>Swap ⇄</Button>}</div>
    <Textarea aria-label="Input text" className={cn(mono, "min-h-28")} value={src} onChange={(e) => setSrc(e.target.value)} spellCheck={false} />
    <Out label="Result" {...res(r)} testId="encode-out" /></div>;
}

function HashTool() {
  const [src, setSrc] = useState("OmniForge"); const [out, setOut] = useState<[string, string][]>([]);
  useEffect(() => { let live = true; void (async () => { const data = new TextEncoder().encode(src); const algs = ["SHA-1", "SHA-256", "SHA-384", "SHA-512"]; const rows = await Promise.all(algs.map(async (a) => [a, [...new Uint8Array(await crypto.subtle.digest(a, data))].map((b) => b.toString(16).padStart(2, "0")).join("")] as [string, string])); if (live) setOut(rows); })(); return () => { live = false; }; }, [src]);
  return <div className="space-y-3"><Textarea aria-label="Text to hash" className={cn(mono, "min-h-24")} value={src} onChange={(e) => setSrc(e.target.value)} spellCheck={false} />
    <div className="rounded-lg border border-line px-3" data-testid="hash-out">{out.map(([k, v]) => <Row key={k} k={k} v={v} />)}</div></div>;
}

function RegexTool() {
  const [pat, setPat] = useState("(?<user>[\\w.]+)@(?<domain>[\\w.-]+)"); const [flags, setFlags] = useState("gi");
  const [text, setText] = useState("Contact ada@example.com or grace.h@navy.mil today."); const [rep, setRep] = useState("$<domain>/$<user>");
  const [run, setRun] = useState<(RegexOutcome & { text: string }) | null>(null); // keeps the text it was run on, so highlights always line up
  useEffect(() => { let cancel = () => {}; const t = setTimeout(() => { cancel = runRegex({ pattern: pat, flags, text, replacement: rep }, (r) => setRun({ ...r, text })); }, 100); return () => { clearTimeout(t); cancel(); }; }, [pat, flags, text, rep]);
  const m = run?.matches, replaced = run?.replaced;
  const marked = useMemo(() => { if (!run?.matches.ok) return null; const { text, matches: m } = run; const parts: ReactNode[] = []; let last = 0; m.value.forEach((x, i) => { parts.push(text.slice(last, x.index)); parts.push(<mark key={i} className="rounded bg-accent/30 text-fg">{x.text || "∅"}</mark>); last = x.end; }); parts.push(text.slice(last)); return parts; }, [run]);
  return <div className="space-y-3"><div className="flex gap-2"><Input aria-label="Pattern" className={cn(mono, "flex-1")} value={pat} onChange={(e) => setPat(e.target.value)} spellCheck={false} /><Input aria-label="Flags" className={cn(mono, "w-20")} value={flags} onChange={(e) => setFlags(e.target.value.replace(/[^dgimsuvy]/g, ""))} /></div>
    <Textarea aria-label="Test text" className={cn(mono, "min-h-24")} value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} />
    {!m ? <p className="text-xs text-muted">Matching…</p> : !m.ok ? <Out label="Error" error={m.error} /> : <>
      <div className="space-y-1"><span className="text-xs font-medium text-muted" data-testid="regex-count">{m.value.length}{m.value.length >= 1000 ? "+" : ""} match{m.value.length === 1 ? "" : "es"}</span><div className={cn(mono, "whitespace-pre-wrap rounded-lg border border-line bg-bg p-3")}>{marked}</div></div>
      {m.value.length > 0 && <div className="overflow-x-auto"><table className="w-full text-left text-xs"><thead className="text-muted"><tr><th className="py-1 pr-3 font-medium">#</th><th className="pr-3 font-medium">Match</th><th className="pr-3 font-medium">Index</th><th className="font-medium">Groups</th></tr></thead><tbody>{m.value.slice(0, 100).map((x, i) => <tr key={i} className="border-t border-line"><td className="py-1 pr-3">{i + 1}</td><td className={cn(mono, "pr-3")}>{x.text}</td><td className="pr-3">{x.index}</td><td className={mono}>{x.named ? Object.entries(x.named).map(([k, v]) => `${k}=${v ?? "∅"}`).join("  ") : x.groups.map((g, j) => `$${j + 1}=${g ?? "∅"}`).join("  ")}</td></tr>)}</tbody></table></div>}</>}
    <div className="flex items-center gap-2"><span className="text-xs text-muted">Replace with</span><Input aria-label="Replacement" className={cn(mono, "flex-1")} value={rep} onChange={(e) => setRep(e.target.value)} /></div>
    {replaced && m?.ok && <Out label="Replaced" {...res(replaced)} />}</div>;
}

function DiffTool() {
  const [a, setA] = useState("function add(a, b) {\n  return a + b;\n}\n"); const [b, setB] = useState("function add(a: number, b: number): number {\n  return a + b;\n}\n");
  const stats = useMemo(() => T.lineDiffStats(a, b), [a, b]);
  return <div className="space-y-3"><div className="grid gap-2 sm:grid-cols-2"><Textarea aria-label="Original text" className={cn(mono, "min-h-28")} value={a} onChange={(e) => setA(e.target.value)} spellCheck={false} /><Textarea aria-label="Changed text" className={cn(mono, "min-h-28")} value={b} onChange={(e) => setB(e.target.value)} spellCheck={false} /></div>
    <div className="flex gap-2"><Badge tone="ok">+{stats.added}</Badge><Badge tone="bad">−{stats.removed}</Badge></div>
    <div className="h-80 overflow-hidden rounded-lg border border-line"><Suspense fallback={<p className="p-3 text-sm text-muted">Loading diff editor…</p>}><LazyDiff path="diff.txt" original={a} modified={b} /></Suspense></div></div>;
}

function TimeTool() {
  const [src, setSrc] = useState(String(Math.floor(Date.now() / 1000)));
  const r = useMemo(() => T.parseTime(src), [src]);
  return <div className="space-y-3"><div className="flex gap-2"><Input aria-label="Timestamp or date" className={cn(mono, "flex-1")} value={src} onChange={(e) => setSrc(e.target.value)} /><Button size="sm" variant="secondary" onClick={() => setSrc(String(Math.floor(Date.now() / 1000)))}>Now</Button></div>
    {r.ok ? <div className="rounded-lg border border-line px-3" data-testid="time-out"><Row k="ISO 8601 (UTC)" v={r.value.iso} /><Row k="RFC 7231" v={r.value.utc} /><Row k="Local" v={new Date(r.value.unixMs).toLocaleString()} /><Row k="Unix seconds" v={String(r.value.unixSeconds)} /><Row k="Unix milliseconds" v={String(r.value.unixMs)} /><Row k="Relative" v={r.value.relative} /></div> : <Out label="Error" error={r.error} />}</div>;
}

function ColorTool() {
  const [fg, setFg] = useState("#7c9cff"); const [bg, setBg] = useState("#0f1219");
  const a = T.parseColor(fg), b = T.parseColor(bg);
  const ratio = a.ok && b.ok ? T.contrastRatio(a.value, b.value) : undefined; const g = ratio ? T.wcagGrade(ratio) : undefined;
  const info = (r: T.Result<T.Rgb>) => { if (!r.ok) return null; const h = T.rgbToHsl(r.value); return <div className="rounded-lg border border-line px-3"><Row k="HEX" v={T.toHex(r.value)} /><Row k="RGB" v={`rgb(${r.value.r} ${r.value.g} ${r.value.b}${r.value.a < 1 ? ` / ${r.value.a}` : ""})`} /><Row k="HSL" v={`hsl(${h.h} ${h.s}% ${h.l}%)`} /></div>; };
  const picker = (label: string, v: string, set: (s: string) => void, r: T.Result<T.Rgb>) => <div className="space-y-2"><div className="flex items-center gap-2"><input type="color" aria-label={`${label} picker`} value={r.ok ? T.toHex({ ...r.value, a: 1 }) : "#000000"} onChange={(e) => set(e.target.value)} className="size-9 cursor-pointer rounded border border-line bg-transparent" /><Input aria-label={label} className={cn(mono, "flex-1")} value={v} onChange={(e) => set(e.target.value)} /></div>{r.ok ? info(r) : <Out label="Error" error={r.error} />}</div>;
  return <div className="space-y-3"><div className="grid gap-3 sm:grid-cols-2">{picker("Foreground", fg, setFg, a)}{picker("Background", bg, setBg, b)}</div>
    {ratio !== undefined && g && a.ok && b.ok && <div className="flex flex-wrap items-center gap-3 rounded-lg border border-line p-3" style={{ background: T.toHex(b.value), color: T.toHex(a.value) }}><span className="text-2xl font-semibold" data-testid="contrast-ratio">{ratio}:1</span><span className="text-sm">The quick brown fox</span>
      <span className="ml-auto flex gap-1">{([["AA", g.aaNormal], ["AA large", g.aaLarge], ["AAA", g.aaaNormal]] as const).map(([k, v]) => <Badge key={k} tone={v ? "ok" : "bad"}>{k} {v ? "✓" : "✗"}</Badge>)}</span></div>}</div>;
}

function BaseTool() {
  const [src, setSrc] = useState("255"); const [from, setFrom] = useState<"2" | "8" | "10" | "16">("10");
  const r = useMemo(() => T.convertBase(src, Number(from)), [src, from]);
  return <div className="space-y-3"><div className="flex flex-wrap gap-2"><Segmented size="sm" value={from} onChange={setFrom} options={[{ value: "2", label: "Binary" }, { value: "8", label: "Octal" }, { value: "10", label: "Decimal" }, { value: "16", label: "Hex" }]} /><Input aria-label="Number" className={cn(mono, "flex-1")} value={src} onChange={(e) => setSrc(e.target.value)} /></div>
    {r.ok ? <div className="rounded-lg border border-line px-3" data-testid="base-out"><Row k="Binary" v={r.value.bin} /><Row k="Octal" v={r.value.oct} /><Row k="Decimal" v={r.value.dec} /><Row k="Hex" v={r.value.hex} /></div> : <Out label="Error" error={r.error} />}</div>;
}

function TextTool() {
  const [src, setSrc] = useState("parseHTTPResponse body text"); const c = useMemo(() => T.caseStyles(src), [src]); const s = useMemo(() => T.textStats(src), [src]);
  return <div className="space-y-3"><Textarea aria-label="Text" className={cn(mono, "min-h-20")} value={src} onChange={(e) => setSrc(e.target.value)} />
    <div className="flex flex-wrap gap-2 text-xs"><Badge>{s.chars} chars</Badge><Badge>{s.bytes} bytes</Badge><Badge>{s.words} words</Badge><Badge>{s.lines} lines</Badge></div>
    <div className="rounded-lg border border-line px-3" data-testid="case-out">{Object.entries({ camelCase: c.camel, PascalCase: c.pascal, snake_case: c.snake, "kebab-case": c.kebab, CONSTANT_CASE: c.constant, "Title Case": c.title, "Sentence case": c.sentence, "dot.case": c.dot }).map(([k, v]) => <Row key={k} k={k} v={v} />)}</div></div>;
}

function UrlTool() {
  const [src, setSrc] = useState("https://api.example.com:8443/v1/search?q=omni+forge&page=2&sort=stars#results");
  const r = useMemo(() => T.parseUrl(src), [src]);
  const setParam = (i: number, k: string, v: string) => { if (!r.ok) return; const p = r.value.params.map((x, j) => (j === i ? [k, v] as [string, string] : x)); const b = T.buildUrl(src.split("?")[0]!.split("#")[0]! + (r.value.hash || ""), p); if (b.ok) setSrc(b.value.replace(/^([^#?]*)(#[^?]*)(\?.*)$/, "$1$3$2")); };
  return <div className="space-y-3"><Input aria-label="URL" className={mono} value={src} onChange={(e) => setSrc(e.target.value)} />
    {r.ok ? <><div className="rounded-lg border border-line px-3" data-testid="url-out"><Row k="Protocol" v={r.value.protocol} /><Row k="Host" v={r.value.host} />{r.value.port && <Row k="Port" v={r.value.port} />}{r.value.username && <Row k="User" v={r.value.username} />}<Row k="Path" v={r.value.pathname} />{r.value.hash && <Row k="Fragment" v={r.value.hash} />}</div>
      <div className="space-y-1.5"><span className="text-xs font-medium text-muted">Query ({r.value.params.length})</span>{r.value.params.map(([k, v], i) => <div key={i} className="flex gap-2"><Input aria-label={`Query key ${i + 1}`} className={cn(mono, "w-40")} value={k} onChange={(e) => setParam(i, e.target.value, v)} /><Input aria-label={`Query value ${i + 1}`} className={cn(mono, "flex-1")} value={v} onChange={(e) => setParam(i, k, e.target.value)} /></div>)}</div></> : <Out label="Error" error={r.error} />}</div>;
}

function CronTool() {
  const [src, setSrc] = useState("*/15 9-17 * * mon-fri"); const r = useMemo(() => T.cronNext(src, 8), [src]);
  return <div className="space-y-3"><Input aria-label="Cron expression" className={mono} value={src} onChange={(e) => setSrc(e.target.value)} />
    <div className="flex flex-wrap gap-1">{["@hourly", "@daily", "0 9 * * 1-5", "*/5 * * * *", "0 0 1 * *"].map((x) => <Button key={x} size="xs" variant="ghost" className="font-mono" onClick={() => setSrc(x)}>{x}</Button>)}</div>
    {r.ok ? <div className="rounded-lg border border-line px-3" data-testid="cron-out">{r.value.map((t, i) => <Row key={t} k={`Run ${i + 1} (UTC)`} v={t} />)}</div> : <Out label="Error" error={r.error} />}</div>;
}

function IdTool() {
  const [n, setN] = useState(0); const ids = useMemo(() => ({ uuids: Array.from({ length: 5 }, () => crypto.randomUUID()), ulids: Array.from({ length: 5 }, () => T.ulid()) }), [n]); // eslint-disable-line react-hooks/exhaustive-deps
  return <div className="space-y-3"><Button size="sm" variant="secondary" onClick={() => setN((x) => x + 1)}>Generate new</Button>
    <Out label="UUID v4" value={ids.uuids.join("\n")} testId="uuid-out" /><Out label="ULID (sortable by time)" value={ids.ulids.join("\n")} /></div>;
}

function HttpTool() {
  const [method, setMethod] = useState("GET"); const [url, setUrl] = useState("https://api.github.com/repos/copy/v86");
  const [headers, setHeaders] = useState("Accept: application/json"); const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false); const [resp, setResp] = useState<{ status: number; statusText: string; ms: number; headers: [string, string][]; body: string; size: number } | { error: string } | null>(null);
  const send = async () => {
    setBusy(true); setResp(null); const t0 = performance.now();
    try {
      const h = new Headers(); for (const line of headers.split("\n")) { const i = line.indexOf(":"); if (i > 0) h.append(line.slice(0, i).trim(), line.slice(i + 1).trim()); }
      const r = await fetch(url, { method, headers: h, body: method === "GET" || method === "HEAD" ? undefined : body });
      const text = await r.text(); let pretty = text; try { pretty = JSON.stringify(JSON.parse(text), null, 2); } catch { /* not JSON */ }
      setResp({ status: r.status, statusText: r.statusText, ms: Math.round(performance.now() - t0), headers: [...r.headers.entries()], body: pretty.slice(0, 500_000), size: text.length });
    } catch (e) { setResp({ error: `${(e as Error).message} — the browser blocks responses from servers that don't allow cross-origin requests (CORS). APIs that send Access-Control-Allow-Origin work.` }); }
    finally { setBusy(false); }
  };
  return <div className="space-y-3"><form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void send(); }}><select aria-label="Method" value={method} onChange={(e) => setMethod(e.target.value)} className="h-9 rounded-lg border border-line bg-bg px-2 text-sm">{["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"].map((m) => <option key={m}>{m}</option>)}</select>
    <Input aria-label="Request URL" className={cn(mono, "flex-1")} value={url} onChange={(e) => setUrl(e.target.value)} /><Button type="submit" variant="primary" loading={busy} icon={<Send className="size-4" />}>Send</Button></form>
    <div className="grid gap-2 sm:grid-cols-2"><Textarea aria-label="Request headers" placeholder="Header: value (one per line)" className={cn(mono, "min-h-20")} value={headers} onChange={(e) => setHeaders(e.target.value)} /><Textarea aria-label="Request body" placeholder="Body (for POST/PUT/PATCH)" className={cn(mono, "min-h-20")} value={body} onChange={(e) => setBody(e.target.value)} disabled={method === "GET" || method === "HEAD"} /></div>
    {resp && ("error" in resp ? <Out label="Request failed" error={resp.error} testId="http-out" /> : <><div className="flex flex-wrap gap-2" data-testid="http-status"><Badge tone={resp.status < 300 ? "ok" : resp.status < 400 ? "info" : "bad"}>{resp.status} {resp.statusText}</Badge><Badge>{resp.ms} ms</Badge><Badge>{resp.size.toLocaleString()} chars</Badge></div>
      <details className="rounded-lg border border-line px-3 py-2 text-sm"><summary className="cursor-pointer text-muted">Response headers ({resp.headers.length})</summary>{resp.headers.map(([k, v]) => <Row key={k} k={k} v={v} />)}</details>
      <Out label="Body" value={resp.body} testId="http-out" /></>)}</div>;
}
