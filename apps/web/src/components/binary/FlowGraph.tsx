import { memo, useMemo } from "react";
import { Background, BackgroundVariant, Controls, Handle, Position, ReactFlow, type Edge, type Node, type NodeProps } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import dagre from "@dagrejs/dagre";
import { useApp } from "@/lib/store";
import { cn } from "@/lib/utils";

/** A small directed graph (control-flow blocks or a call graph) laid out top-to-bottom with dagre. */
export interface FlowNode { id: string; title: string; lines?: string[]; tone?: "entry" | "exit" | "import" | "export" | "normal"; selected?: boolean }
export interface FlowEdge { from: string; to: string; kind?: "taken" | "fall" | "jump" | "call" }

const CH = 6.6, LH = 15, PAD = 26;
const TONE: Record<NonNullable<FlowNode["tone"]>, string> = { entry: "var(--accent)", exit: "var(--bad)", import: "var(--faint)", export: "var(--ok)", normal: "var(--line-strong)" };
const EDGE: Record<NonNullable<FlowEdge["kind"]>, string> = { taken: "var(--ok)", fall: "var(--bad)", jump: "var(--info)", call: "var(--line-strong)" };

type Data = { node: FlowNode; w: number };
const Box = memo(({ data }: NodeProps<Node<Data>>) => (
  <div className={cn("rounded-md border bg-surface text-[11px] shadow-sm", data.node.selected ? "border-accent ring-2 ring-accent/30" : "border-line")} style={{ width: data.w, borderTop: `3px solid ${TONE[data.node.tone ?? "normal"]}` }} data-testid="flow-node">
    <Handle type="target" position={Position.Top} className="!size-1.5 !border-0 !bg-line-strong" />
    <div className="truncate border-b border-line px-2 py-1 font-mono font-semibold" title={data.node.title}>{data.node.title}</div>
    {data.node.lines?.length ? <pre className="overflow-hidden px-2 py-1 font-mono leading-[15px] text-muted">{data.node.lines.join("\n")}</pre> : null}
    <Handle type="source" position={Position.Bottom} className="!size-1.5 !border-0 !bg-line-strong" />
  </div>
));
Box.displayName = "Box";
const nodeTypes = { box: Box };

export function FlowGraph({ nodes, edges, onSelect, className, testId }: { nodes: FlowNode[]; edges: FlowEdge[]; onSelect?: (id: string) => void; className?: string; testId?: string }) {
  const theme = useApp((s) => s.settings.theme);
  const laid = useMemo(() => {
    const g = new dagre.graphlib.Graph(); g.setGraph({ rankdir: "TB", nodesep: 24, ranksep: 42, marginx: 16, marginy: 16 }); g.setDefaultEdgeLabel(() => ({}));
    const size = new Map<string, { w: number; h: number }>();
    for (const n of nodes) {
      const longest = Math.max(n.title.length, ...(n.lines ?? []).map((l) => l.length));
      const s = { w: Math.min(520, Math.max(120, longest * CH + 20)), h: PAD + (n.lines?.length ?? 0) * LH + (n.lines?.length ? 8 : 0) };
      size.set(n.id, s); g.setNode(n.id, { width: s.w, height: s.h });
    }
    const ids = new Set(nodes.map((n) => n.id));
    const es = edges.filter((e) => ids.has(e.from) && ids.has(e.to));
    for (const e of es) g.setEdge(e.from, e.to);
    dagre.layout(g);
    return {
      nodes: nodes.map((n) => { const p = g.node(n.id); const s = size.get(n.id)!; return { id: n.id, type: "box", position: { x: p.x - s.w / 2, y: p.y - s.h / 2 }, data: { node: n, w: s.w } } as Node; }),
      edges: es.map((e, i) => ({ id: `${e.from}-${e.to}-${i}`, source: e.from, target: e.to, style: { stroke: EDGE[e.kind ?? "jump"], strokeWidth: 1.4 }, markerEnd: undefined }) as Edge),
    };
  }, [nodes, edges]);
  return (
    <div className={cn("h-[520px] overflow-hidden rounded-lg border border-line bg-base", className)} data-testid={testId}>
      <ReactFlow nodes={laid.nodes} edges={laid.edges} nodeTypes={nodeTypes} colorMode={theme} fitView minZoom={0.1} nodesDraggable={false} nodesConnectable={false} onNodeClick={(_, n) => onSelect?.(n.id)} proOptions={{ hideAttribution: true }}>
        <Background variant={BackgroundVariant.Dots} gap={18} size={1} />
        <Controls showInteractive={false} />
      </ReactFlow>
    </div>
  );
}
