import { useMemo } from "react";
import { FINDING_SEVERITIES, formatBytes, investigationInsights, type Investigation, type InvestigationInsights } from "@omniforge/core";
import { Card, CardBody, CardHeader, CardTitle } from "@/components/ui/primitives";

/*
 * Insights: dependency-free inline SVG charts. Colours are the app's theme tokens, so every chart follows all themes.
 * Marks carry colour; text always uses text tokens (fg / muted). Every chart has an aria-label and a visually-hidden table.
 * Motion is transform/opacity only (.ins-grow-x / .ins-grow-y / .ins-fade in index.css) and is disabled under prefers-reduced-motion.
 */

const SEV_COLOR: Record<(typeof FINDING_SEVERITIES)[number], string> = { high: "var(--bad)", medium: "var(--warn)", low: "var(--info)", info: "var(--muted)" };
const COV_PARTS = [
  { key: "done", label: "Done", color: "var(--ok)" },
  { key: "partial", label: "Partial", color: "var(--warn)" },
  { key: "skipped", label: "Skipped", color: "var(--bad)" },
  { key: "unavailable", label: "Unavailable", color: "var(--line-strong)" },
] as const;
const pct = (n: number) => `${Math.round(n * 100)}%`;
const tone = (score: number) => (score >= 75 ? "var(--ok)" : score >= 50 ? "var(--warn)" : "var(--bad)");

/** Horizontal bar: square at the baseline, 4px rounded data end. */
function hbar(x: number, y: number, w: number, h: number, round = true) {
  if (w <= 0) return "";
  const r = round ? Math.min(4, w / 2, h / 2) : 0;
  return `M${x},${y}H${x + w - r}${r ? `A${r},${r} 0 0 1 ${x + w},${y + r}` : ""}V${y + h - r}${r ? `A${r},${r} 0 0 1 ${x + w - r},${y + h}` : ""}H${x}Z`;
}
/** Vertical column from a baseline at y+h, rounded top. */
function vbar(x: number, y: number, w: number, h: number) {
  if (h <= 0) return "";
  const r = Math.min(4, w / 2, h / 2);
  return `M${x},${y + h}V${y + r}A${r},${r} 0 0 1 ${x + r},${y}H${x + w - r}A${r},${r} 0 0 1 ${x + w},${y + r}V${y + h}Z`;
}

function SrTable({ caption, head, rows }: { caption: string; head: string[]; rows: (string | number)[][] }) {
  return (
    <table className="sr-only">
      <caption>{caption}</caption>
      <thead><tr>{head.map((h) => <th key={h} scope="col">{h}</th>)}</tr></thead>
      <tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => (j === 0 ? <th key={j} scope="row">{c}</th> : <td key={j}>{c}</td>))}</tr>)}</tbody>
    </table>
  );
}

function ChartCard({ title, sub, children, testId }: { title: string; sub?: React.ReactNode; children: React.ReactNode; testId: string }) {
  return (
    <Card data-testid={testId}>
      <CardHeader><CardTitle>{title}</CardTitle>{sub && <span className="text-xs text-muted">{sub}</span>}</CardHeader>
      <CardBody>{children}</CardBody>
    </Card>
  );
}

function Legend({ items }: { items: { label: string; color: string; value?: number }[] }) {
  return (
    <ul className="mb-3 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted" aria-hidden>
      {items.map((i) => <li key={i.label} className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm" style={{ background: i.color }} />{i.label}{i.value !== undefined && <span className="tabular-nums text-fg">{i.value}</span>}</li>)}
    </ul>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="py-6 text-center text-sm text-muted">{children}</p>;
}

/* ---------------- Coverage donut ---------------- */
function CoverageDonut({ c }: { c: InvestigationInsights["coverage"] }) {
  const size = 160, sw = 18, r = (size - sw) / 2, circ = 2 * Math.PI * r, gap = c.total > 1 ? 2 : 0;
  let acc = 0;
  const segs = COV_PARTS.map((p) => ({ ...p, n: c[p.key] })).filter((p) => p.n > 0).map((p) => {
    const len = (p.n / c.total) * circ; const s = { ...p, len: Math.max(0, len - gap), off: acc }; acc += len; return s;
  });
  const label = `Coverage ${pct(c.score)}: ${COV_PARTS.map((p) => `${c[p.key]} ${p.label.toLowerCase()}`).join(", ")} of ${c.total} checks`;
  return (
    <ChartCard title="Coverage" sub={`${c.total} checks`} testId="insight-coverage">
      {c.total === 0 ? <Empty>No coverage checks recorded.</Empty> : (
        <div className="flex flex-wrap items-center justify-center gap-6">
          <figure className="relative m-0" style={{ width: size, height: size }}>
            <svg role="img" aria-label={label} viewBox={`0 0 ${size} ${size}`} width={size} height={size} className="ins-spin -rotate-90">
              <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--line)" strokeWidth={sw} />
              {segs.map((s) => <circle key={s.key} cx={size / 2} cy={size / 2} r={r} fill="none" stroke={s.color} strokeWidth={sw} strokeDasharray={`${s.len} ${circ - s.len}`} strokeDashoffset={-s.off}><title>{`${s.label}: ${s.n} of ${c.total}`}</title></circle>)}
            </svg>
            <figcaption className="absolute inset-0 grid place-items-center text-center" aria-hidden><span><span className="block text-2xl font-semibold tabular-nums">{pct(c.score)}</span><span className="text-[11px] text-muted">covered</span></span></figcaption>
          </figure>
          <ul className="space-y-1.5 text-sm" aria-hidden>{COV_PARTS.map((p) => <li key={p.key} className="flex items-center gap-2"><span className="size-2.5 rounded-sm" style={{ background: p.color }} /><span className="w-24 text-muted">{p.label}</span><span className="tabular-nums">{c[p.key]}</span></li>)}</ul>
          <SrTable caption="Coverage checks by status" head={["Status", "Checks"]} rows={COV_PARTS.map((p) => [p.label, c[p.key]])} />
        </div>
      )}
    </ChartCard>
  );
}

/* ---------------- Readiness gauge ---------------- */
function ReadinessGauge({ r }: { r: InvestigationInsights["readiness"] }) {
  const w = 200, sw = 16, rad = (w - sw) / 2, cx = w / 2, cy = rad + sw / 2, half = Math.PI * rad;
  const arc = `M${sw / 2},${cy}A${rad},${rad} 0 0 1 ${w - sw / 2},${cy}`;
  return (
    <ChartCard title="Rebuild readiness" sub="0–100" testId="insight-readiness">
      <div className="grid items-center gap-5 sm:grid-cols-[auto_1fr]">
        <figure className="relative m-0 mx-auto" style={{ width: w, height: cy + 4 }}>
          <svg role="img" aria-label={`Rebuild readiness ${r.score} out of 100`} viewBox={`0 0 ${w} ${cy + 4}`} width={w} height={cy + 4}>
            <path d={arc} fill="none" stroke="var(--line)" strokeWidth={sw} strokeLinecap="round" />
            <path d={arc} fill="none" stroke={tone(r.score)} strokeWidth={sw} strokeLinecap="round" strokeDasharray={`${(half * r.score) / 100} ${half}`} className="ins-fade"><title>{`Readiness ${r.score}/100`}</title></path>
          </svg>
          <figcaption className="absolute inset-x-0 bottom-0 text-center" aria-hidden><span className="text-3xl font-semibold tabular-nums">{r.score}</span><span className="text-xs text-muted">/100</span></figcaption>
        </figure>
        <div>
          <ul className="space-y-2" aria-label="Why this readiness score">
            {r.reasons.map((x) => (
              <li key={x.id} className="text-sm">
                <div className="flex items-baseline justify-between gap-2"><span>{x.label}</span><span className="tabular-nums text-muted">{x.points}/{x.max}</span></div>
                <svg aria-hidden viewBox="0 0 100 6" preserveAspectRatio="none" className="mt-1 block h-1.5 w-full"><rect width="100" height="6" rx="3" fill="var(--line)" /><rect className="ins-grow-x" width={(100 * x.points) / x.max} height="6" rx="3" fill="var(--accent)" /></svg>
                <span className="text-xs text-muted">{x.detail}</span>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-xs text-muted">Formula: 30×coverage + 25×share of features with a behaviour spec + 20×share of recovered original source + 15×min(1, endpoints÷5) + 10×min(1, (pages+files)÷10).</p>
        </div>
      </div>
    </ChartCard>
  );
}

/* ---------------- Severity × area stacked bars ---------------- */
function SeverityStack({ f }: { f: InvestigationInsights["findings"] }) {
  const W = 360, labelW = 92, valW = 28, barH = 16, rowH = 26, plotW = W - labelW - valW;
  const max = Math.max(1, ...f.matrix.map((m) => m.total));
  const H = f.matrix.length * rowH;
  return (
    <ChartCard title="Findings by severity and area" sub={`${f.total} findings`} testId="insight-findings">
      {f.total === 0 ? <Empty>No findings recorded.</Empty> : <>
        <Legend items={FINDING_SEVERITIES.map((s) => ({ label: s, color: SEV_COLOR[s], value: f.bySeverity[s] }))} />
        <svg role="img" aria-label={`Findings by area, stacked by severity: ${f.matrix.filter((m) => m.total).map((m) => `${m.area} ${m.total}`).join(", ")}`} viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full">
          {f.matrix.map((m, i) => {
            const y = i * rowH + (rowH - barH) / 2; let x = labelW;
            const segs = FINDING_SEVERITIES.filter((s) => m.counts[s] > 0);
            return (
              <g key={m.area}>
                <text x={labelW - 8} y={y + barH / 2} dominantBaseline="central" textAnchor="end" className="fill-muted text-[11px] capitalize">{m.area}</text>
                <line x1={labelW} x2={labelW} y1={y - 3} y2={y + barH + 3} stroke="var(--line-strong)" />
                <g className="ins-grow-x">
                  {segs.map((s, j) => {
                    const w = (m.counts[s] / max) * plotW; const last = j === segs.length - 1;
                    const d = hbar(x, y, Math.max(0, w - (last ? 0 : 2)), barH, last); x += w;
                    return <path key={s} d={d} fill={SEV_COLOR[s]}><title>{`${m.area} · ${s}: ${m.counts[s]}`}</title></path>;
                  })}
                </g>
                <text x={labelW + (m.total / max) * plotW + 6} y={y + barH / 2} dominantBaseline="central" className="fill-fg text-[11px] tabular-nums">{m.total}</text>
              </g>
            );
          })}
        </svg>
        <SrTable caption="Findings by area and severity" head={["Area", ...FINDING_SEVERITIES, "Total"]} rows={f.matrix.map((m) => [m.area, ...FINDING_SEVERITIES.map((s) => m.counts[s]), m.total])} />
      </>}
    </ChartCard>
  );
}

/* ---------------- Generic horizontal bars (single series) ---------------- */
function HBars({ rows, label, color = "var(--accent)", max: fixedMax, fmt = (n: number) => String(n), caption, head }: { rows: { key: string; label: string; value: number; tip?: string }[]; label: string; color?: string; max?: number; fmt?: (n: number) => string; caption: string; head: [string, string] }) {
  const W = 360, labelW = 120, valW = 40, barH = 14, rowH = 24, plotW = W - labelW - valW;
  const max = fixedMax ?? Math.max(1, ...rows.map((r) => r.value));
  const H = rows.length * rowH;
  const short = (s: string) => (s.length > 18 ? s.slice(0, 17) + "…" : s);
  return <>
    <svg role="img" aria-label={label} viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full">
      {rows.map((r, i) => {
        const y = i * rowH + (rowH - barH) / 2; const w = (r.value / max) * plotW;
        return (
          <g key={r.key}>
            <title>{r.tip ?? `${r.label}: ${fmt(r.value)}`}</title>
            <rect x={0} y={i * rowH} width={W} height={rowH} fill="transparent" />
            <text x={labelW - 8} y={y + barH / 2} dominantBaseline="central" textAnchor="end" className="fill-muted text-[11px]">{short(r.label)}</text>
            <line x1={labelW} x2={labelW} y1={y - 3} y2={y + barH + 3} stroke="var(--line-strong)" />
            <path className="ins-grow-x" d={hbar(labelW, y, w, barH)} fill={color} />
            <text x={labelW + w + 6} y={y + barH / 2} dominantBaseline="central" className="fill-fg text-[11px] tabular-nums">{fmt(r.value)}</text>
          </g>
        );
      })}
    </svg>
    <SrTable caption={caption} head={head} rows={rows.map((r) => [r.label, fmt(r.value)])} />
  </>;
}

/* ---------------- Depth histogram (columns) ---------------- */
function DepthHistogram({ d }: { d: InvestigationInsights["depth"] }) {
  const W = 360, H = 150, padB = 22, padT = 16, padL = 8, n = Math.max(1, d.length);
  const max = Math.max(1, ...d.map((x) => x.count));
  const band = (W - padL * 2) / n, colW = Math.min(24, band * 0.6), plotH = H - padB - padT;
  const total = d.reduce((s, x) => s + x.count, 0);
  return (
    <ChartCard title="Page depth" sub={`${total} pages`} testId="insight-depth">
      {d.length === 0 ? <Empty>No pages crawled (source-only investigation).</Empty> : <>
        <svg role="img" aria-label={`Pages by crawl depth: ${d.map((x) => `depth ${x.depth}: ${x.count}`).join(", ")}`} viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full">
          <line x1={padL} x2={W - padL} y1={H - padB} y2={H - padB} stroke="var(--line-strong)" />
          {d.map((x, i) => {
            const h = (x.count / max) * plotH; const cx = padL + band * i + band / 2;
            return (
              <g key={x.depth}>
                <title>{`Depth ${x.depth}: ${x.count} page${x.count === 1 ? "" : "s"}`}</title>
                <rect x={padL + band * i} y={padT} width={band} height={plotH} fill="transparent" />
                <path className="ins-grow-y" d={vbar(cx - colW / 2, H - padB - h, colW, h)} fill="var(--teal)" />
                <text x={cx} y={H - padB - h - 5} textAnchor="middle" className="fill-fg text-[11px] tabular-nums">{x.count}</text>
                <text x={cx} y={H - 6} textAnchor="middle" className="fill-muted text-[11px]">{x.depth}</text>
              </g>
            );
          })}
        </svg>
        <p className="mt-1 text-center text-[11px] text-muted" aria-hidden>Link depth from the start page</p>
        <SrTable caption="Pages by crawl depth" head={["Depth", "Pages"]} rows={d.map((x) => [x.depth, x.count])} />
      </>}
    </ChartCard>
  );
}

export function InsightsTab({ inv }: { inv: Investigation }) {
  const ins = useMemo(() => investigationInsights(inv), [inv]);
  const techRows = ins.technologies.flatMap((c) => c.items.map((t) => ({ key: `${c.category}:${t.name}`, label: t.name, value: t.confidence, tip: `${t.name}${t.version ? ` ${t.version}` : ""} (${c.category}): ${pct(t.confidence)} confidence` }))).slice(0, 12);
  return (
    <div className="grid gap-4 lg:grid-cols-2" data-testid="insights">
      <ReadinessGauge r={ins.readiness} />
      <CoverageDonut c={ins.coverage} />
      <SeverityStack f={ins.findings} />
      <ChartCard title="Technology confidence" sub={`${ins.technologies.reduce((s, c) => s + c.items.length, 0)} detected`} testId="insight-tech">
        {techRows.length === 0 ? <Empty>No technologies detected.</Empty>
          : <HBars rows={techRows} max={1} fmt={pct} label={`Detection confidence per technology: ${techRows.map((r) => `${r.label} ${pct(r.value)}`).join(", ")}`} caption="Technology detection confidence" head={["Technology", "Confidence"]} />}
      </ChartCard>
      <DepthHistogram d={ins.depth} />
      <ChartCard title="Evidence by kind" sub={`${ins.evidence.total} items`} testId="insight-evidence">
        {ins.evidence.total === 0 ? <Empty>No evidence recorded.</Empty>
          : <HBars rows={ins.evidence.byKind.map((k) => ({ key: k.kind, label: k.kind, value: k.count }))} color="var(--info)" label={`Evidence items by kind: ${ins.evidence.byKind.map((k) => `${k.kind} ${k.count}`).join(", ")}`} caption="Evidence items by kind" head={["Kind", "Items"]} />}
      </ChartCard>
      {ins.endpoints.total > 0 && (
        <ChartCard title="API endpoints" sub={`${ins.endpoints.total} found`} testId="insight-endpoints">
          <HBars rows={[...ins.endpoints.methods.map((m) => ({ key: "m:" + m.method, label: m.method, value: m.count })), ...ins.endpoints.kinds.map((k) => ({ key: "k:" + k.kind, label: `${k.kind} (kind)`, value: k.count }))]} label={`Endpoints by method: ${ins.endpoints.methods.map((m) => `${m.method} ${m.count}`).join(", ")}; by kind: ${ins.endpoints.kinds.map((k) => `${k.kind} ${k.count}`).join(", ")}`} caption="Endpoints by method and kind" head={["Method or kind", "Endpoints"]} />
        </ChartCard>
      )}
      {ins.heaviestAssets.length > 0 && (
        <ChartCard title="Heaviest assets" sub={`top ${ins.heaviestAssets.length}`} testId="insight-assets">
          <HBars rows={ins.heaviestAssets.map((a) => ({ key: a.url, label: a.url.split(/[?#]/)[0]!.split("/").filter(Boolean).pop() ?? a.url, value: a.bytes, tip: `${a.url} (${a.kind}): ${formatBytes(a.bytes)}` }))} fmt={formatBytes} label={`Ten largest assets by size: ${ins.heaviestAssets.map((a) => `${a.url.split("/").pop()} ${formatBytes(a.bytes)}`).join(", ")}`} caption="Heaviest assets" head={["Asset", "Size"]} />
        </ChartCard>
      )}
    </div>
  );
}
