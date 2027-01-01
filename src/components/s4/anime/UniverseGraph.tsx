"use client";
import Link from "next/link";
import { useState } from "react";
import type { GraphEdge, GraphNode } from "@/lib/s4/anime/universe";

/** Lightweight SVG relationship map (precomputed layout; no physics). Scrolls sideways on phones. */
export function UniverseGraph({ nodes, edges, width, height }: { nodes: GraphNode[]; edges: GraphEdge[]; width: number; height: number }) {
  const [focus, setFocus] = useState<number | null>(null);
  const at = new Map(nodes.map((n) => [n.id, n]));
  const W = 150, H = 56;
  const lit = (e: GraphEdge) => focus == null || e.from === focus || e.to === focus;
  return (
    <div className="an-graph-wrap">
      <svg className="an-graph" viewBox={`0 0 ${width} ${height}`} width={width} height={height} role="img" aria-label={`Relationship map: ${nodes.length} titles and ${edges.length} connections. The same connections are listed below.`}>
        <defs>
          <marker id="an-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="currentColor" /></marker>
        </defs>
        {edges.map((e) => {
          const a = at.get(e.from), b = at.get(e.to);
          if (!a || !b) return null;
          const x1 = a.x + W / 2, y1 = a.y + H / 2, x2 = b.x + W / 2, y2 = b.y + H / 2;
          const mx = (x1 + x2) / 2, my = (y1 + y2) / 2 - (y1 === y2 ? 26 : 0);
          return (
            <g key={e.id} className={`an-edge r-${e.relation}${lit(e) ? "" : " dim"}`}>
              <path d={`M${x1},${y1} Q${mx},${my} ${x2},${y2}`} fill="none" markerEnd="url(#an-arrow)" />
              <text x={mx} y={my - 4} textAnchor="middle">{e.label}</text>
            </g>
          );
        })}
        {nodes.map((n) => (
          <g key={n.id} className={`an-node g-${n.group}${n.member ? "" : " outside"}${n.status === "completed" ? " done" : ""}`} transform={`translate(${n.x},${n.y})`} onMouseEnter={() => setFocus(n.id)} onMouseLeave={() => setFocus(null)}>
            <Link href={n.href} onFocus={() => setFocus(n.id)} onBlur={() => setFocus(null)}>
              <rect width={W} height={H} rx={12} />
              <text x={10} y={22} className="t">{n.title.length > 20 ? `${n.title.slice(0, 19)}…` : n.title}</text>
              <text x={10} y={40} className="s">{[n.type, n.year, n.status === "completed" ? "✓" : null].filter(Boolean).join(" · ")}</text>
            </Link>
          </g>
        ))}
      </svg>
    </div>
  );
}
