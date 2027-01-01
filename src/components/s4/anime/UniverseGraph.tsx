"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import type { GraphEdge, GraphNode } from "@/lib/s4/anime/universe";

// Node box, gaps and the grid pitch of the server layout (columns by year, lanes by group).
const W = 190, H = 66, PAD = 20, TOP = 40, ROWH = H + 92, MIN_COLW = W + 70, MAX_COLW = W + 320;
const SRV_COLW = 170, SRV_ROWH = 110, SRV_PAD = 20;
const LABEL_H = 18, CHAR_W = 6;

type Pt = { x: number; y: number };
type Box = { x: number; y: number; w: number; h: number };
const overlap = (a: Box, b: Box) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
const inBox = (p: Pt, b: Box) => p.x > b.x && p.x < b.x + b.w && p.y > b.y && p.y < b.y + b.h;
const quad = (p0: Pt, c: Pt, p2: Pt, t: number): Pt => ({ x: (1 - t) ** 2 * p0.x + 2 * (1 - t) * t * c.x + t * t * p2.x, y: (1 - t) ** 2 * p0.y + 2 * (1 - t) * t * c.y + t * t * p2.y });

/** Where the line from a box's centre towards `to` leaves the box (plus a small gap). */
function exitPoint(c: Pt, to: Pt, gap: number): Pt {
  const dx = to.x - c.x, dy = to.y - c.y;
  if (!dx && !dy) return c;
  const t = Math.min(dx ? (W / 2 + gap) / Math.abs(dx) : Infinity, dy ? (H / 2 + gap) / Math.abs(dy) : Infinity);
  return { x: c.x + dx * t, y: c.y + dy * t };
}

/** Up to two lines of at most `max` characters, breaking at spaces; the second line ends in "…" if cut. */
function titleLines(title: string, max = 24): [string, string?] {
  if (title.length <= max) return [title];
  // "Series: Subtitle" breaks after the colon when the series name fits on the first line.
  const colon = title.indexOf(": ");
  if (colon > 0 && colon < max) {
    const rest = title.slice(colon + 2);
    return [title.slice(0, colon + 1), rest.length > max ? `${rest.slice(0, max - 1).trimEnd()}…` : rest];
  }
  const words = title.split(/\s+/);
  let a = "";
  while (words.length && (a ? `${a} ${words[0]}` : words[0]).length <= max) a = a ? `${a} ${words.shift()}` : words.shift()!;
  if (!a) { a = title.slice(0, max); words.splice(0, words.length, title.slice(max)); }
  const rest = words.join(" ");
  return [a, rest.length > max ? `${rest.slice(0, max - 1).trimEnd()}…` : rest];
}

/**
 * Lightweight SVG relationship map: the server's deterministic grid (columns by year, lanes by group),
 * spread to the available width. Edges leave and enter at node borders, parallel edges fan out and
 * edges that would cross a node bend around it; labels sit on a background near each edge's midpoint,
 * nudged along the edge to avoid nodes and other labels. Scrolls sideways when there's no room.
 */
export function UniverseGraph({ nodes, edges }: { nodes: GraphNode[]; edges: GraphEdge[]; width?: number; height?: number }) {
  const [focus, setFocus] = useState<number | null>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const [avail, setAvail] = useState<number | null>(null);
  useEffect(() => {
    const el = wrap.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setAvail(el.clientWidth - 12));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const cell = new Map(nodes.map((n) => [n.id, { col: Math.max(0, Math.round((n.x - SRV_PAD) / SRV_COLW)), lane: Math.max(0, Math.round((n.y - SRV_PAD) / SRV_ROWH)) }]));
  const cols = Math.max(1, ...[...cell.values()].map((c) => c.col + 1));
  const lanes = Math.max(1, ...[...cell.values()].map((c) => c.lane + 1));
  const colW = cols > 1 ? Math.min(MAX_COLW, Math.max(MIN_COLW, ((avail ?? 0) - 2 * PAD - W) / (cols - 1))) : 0;
  const width = Math.max(avail ?? 0, 2 * PAD + W + (cols - 1) * colW);
  const offsetX = Math.max(0, (width - (2 * PAD + W + (cols - 1) * colW)) / 2);
  const height = TOP + (lanes - 1) * ROWH + H + PAD;
  const pos = new Map(nodes.map((n) => { const c = cell.get(n.id)!; return [n.id, { x: offsetX + PAD + c.col * colW, y: TOP + c.lane * ROWH }]; }));
  const boxes = nodes.map((n) => ({ id: n.id, ...pos.get(n.id)!, w: W, h: H }));

  // Fan out edges between the same pair of titles.
  const pairKey = (e: GraphEdge) => `${Math.min(e.from, e.to)}:${Math.max(e.from, e.to)}`;
  const pairs = new Map<string, GraphEdge[]>();
  for (const e of edges) pairs.set(pairKey(e), [...(pairs.get(pairKey(e)) ?? []), e]);

  const placed: Box[] = [];
  const drawn = edges.flatMap((e) => {
    const a = pos.get(e.from), b = pos.get(e.to);
    if (!a || !b || e.from === e.to) return [];
    const group = pairs.get(pairKey(e))!;
    const fan = (group.indexOf(e) - (group.length - 1) / 2) * 34 * (e.from < e.to ? 1 : -1);
    const ca = { x: a.x + W / 2, y: a.y + H / 2 }, cb = { x: b.x + W / 2, y: b.y + H / 2 };
    const others = boxes.filter((x) => x.id !== e.from && x.id !== e.to).map((x) => ({ x: x.x - 8, y: x.y - 8, w: x.w + 16, h: x.h + 16 }));
    let p0: Pt, p2: Pt, c: Pt;
    if (a.y === b.y) {
      // Same lane: arc over the top, higher for longer spans, so it never runs through a neighbour.
      const dir = Math.sign(cb.x - ca.x);
      const span = Math.round(Math.abs(cb.x - ca.x) / Math.max(1, colW));
      p0 = { x: ca.x + dir * W / 4, y: a.y - 3 };
      p2 = { x: cb.x - dir * W / 4, y: b.y - 5 };
      c = { x: (p0.x + p2.x) / 2, y: a.y - 44 - 22 * (span - 1) - Math.abs(fan) };
    } else {
      const len = Math.hypot(cb.x - ca.x, cb.y - ca.y) || 1;
      const perp = { x: -(cb.y - ca.y) / len, y: (cb.x - ca.x) / len };
      const mid = { x: (ca.x + cb.x) / 2, y: (ca.y + cb.y) / 2 };
      const hits = (off: number) => {
        const cc = { x: mid.x + perp.x * off * 2, y: mid.y + perp.y * off * 2 };
        let n = 0;
        for (let t = 0.12; t < 0.9; t += 0.04) { const p = quad(ca, cc, cb, t); if (others.some((o) => inBox(p, o))) n++; }
        return n;
      };
      // The plain (or fanned) line unless it crosses another title; then the smallest bend that clears it.
      const tries = [0, 40, -40, 80, -80, 120, -120, 170, -170].map((d) => fan + d);
      const off = tries.find((o) => hits(o) === 0) ?? tries.reduce((best, o) => (hits(o) < hits(best) ? o : best), tries[0]);
      c = { x: mid.x + perp.x * off * 2, y: mid.y + perp.y * off * 2 };
      p0 = exitPoint(ca, c.x === mid.x && c.y === mid.y ? cb : c, 3);
      p2 = exitPoint(cb, c.x === mid.x && c.y === mid.y ? ca : c, 5);
    }
    // Label: nearest spot to the midpoint that clears titles and earlier labels.
    const lw = e.label.length * CHAR_W + 14;
    let best: { box: Box; score: number } | null = null;
    for (const t of [0.5, 0.42, 0.58, 0.34, 0.66, 0.26, 0.74]) {
      const m = quad(p0, c, p2, t);
      for (const dy of [0, -14, 14]) {
        const box = { x: m.x - lw / 2, y: m.y - LABEL_H / 2 + dy, w: lw, h: LABEL_H };
        const score = boxes.reduce((s, n) => s + overlap(box, { x: n.x - 2, y: n.y - 2, w: n.w + 4, h: n.h + 4 }) * 4, 0) + placed.reduce((s, l) => s + overlap(box, { x: l.x - 3, y: l.y - 2, w: l.w + 6, h: l.h + 4 }), 0) + (box.x < 0 || box.x + lw > width || box.y < 0 ? 1e4 : 0);
        if (!best || score < best.score) best = { box, score };
        if (score === 0) break;
      }
      if (best?.score === 0) break;
    }
    placed.push(best!.box);
    return [{ e, d: `M${p0.x},${p0.y} Q${c.x},${c.y} ${p2.x},${p2.y}`, label: best!.box }];
  });

  const lit = (e: GraphEdge) => focus == null || e.from === focus || e.to === focus;
  return (
    <div className="an-graph-wrap" ref={wrap}>
      <svg className="an-graph" viewBox={`0 0 ${width} ${height}`} width={width} height={height} role="img" aria-label={`Relationship map: ${nodes.length} titles and ${edges.length} connections. The same connections are listed below.`}>
        <defs>
          <marker id="an-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="currentColor" /></marker>
        </defs>
        {drawn.map(({ e, d }) => (
          <g key={e.id} className={`an-edge r-${e.relation}${lit(e) ? "" : " dim"}`}>
            <path d={d} fill="none" markerEnd="url(#an-arrow)" />
          </g>
        ))}
        {nodes.map((n) => {
          const p = pos.get(n.id)!;
          const [l1, l2] = titleLines(n.title);
          const sub = [n.type, n.year, n.status === "completed" ? "✓" : null].filter(Boolean).join(" · ");
          return (
            <g key={n.id} className={`an-node g-${n.group}${n.member ? "" : " outside"}${n.status === "completed" ? " done" : ""}`} transform={`translate(${p.x},${p.y})`} onMouseEnter={() => setFocus(n.id)} onMouseLeave={() => setFocus(null)}>
              <title>{n.title}</title>
              <Link href={n.href} aria-label={`${n.title}, ${[n.type, n.year, n.status === "completed" ? "completed" : null].filter(Boolean).join(", ")}`} onFocus={() => setFocus(n.id)} onBlur={() => setFocus(null)}>
                <rect width={W} height={H} rx={12} />
                <text x={10} y={l2 ? 20 : 26} className="t">{l1}</text>
                {l2 && <text x={10} y={36} className="t">{l2}</text>}
                <text x={10} y={l2 ? 54 : 46} className="s">{sub}</text>
              </Link>
            </g>
          );
        })}
        {drawn.map(({ e, label }) => (
          <g key={`l${e.id}`} className={`an-edge-label${lit(e) ? "" : " dim"}`} aria-hidden="true">
            <rect x={label.x} y={label.y} width={label.w} height={label.h} rx={label.h / 2} />
            <text x={label.x + label.w / 2} y={label.y + label.h / 2} textAnchor="middle" dominantBaseline="central">{e.label}</text>
          </g>
        ))}
      </svg>
    </div>
  );
}
