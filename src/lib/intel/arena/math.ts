/**
 * Ranking Arena maths: a Bradley–Terry model fitted by maximum a posteriori.
 *
 *   P(i beats j) = 1 / (1 + e^(θj − θi))
 *
 * Each item's strength θ has a Normal(0, σ₀²) prior (σ₀ = 1), which keeps ratings finite when
 * something has only won (or only lost) and pulls little-compared items towards the middle.
 * A tie counts as half a win for each side; a skip carries no information and is ignored.
 *
 * The posterior is concave, so cyclic Newton steps on each θ converge to the unique optimum;
 * the result depends only on the set of matches, never on their order.
 *
 * Uncertainty is the Laplace approximation: sd(θi) = 1 / √(σ₀⁻² + Σ p(1−p)) over i's matches.
 * Shown on an Elo-like scale: rating = 1500 + θ·400/ln 10, ± 1.96·sd on that scale (a 95%
 * interval). An item never compared is 1500 ± 340.
 */

export const PRIOR_SD = 1;
export const SCALE = 400 / Math.LN10;
export const BASE = 1500;

export type Result = "left" | "right" | "tie" | "skip";
export interface Match {
  left: number;
  right: number;
  result: Result;
}
export interface Fit {
  theta: Map<number, number>;
  sd: Map<number, number>;
  /** Decisive or tied comparisons per item (skips excluded). */
  games: Map<number, number>;
}

export const pWin = (a: number, b: number) => 1 / (1 + Math.exp(b - a));

export function fit(items: Iterable<number>, matches: Match[], opts: { iterations?: number; tol?: number } = {}): Fit {
  const theta = new Map<number, number>();
  for (const i of items) theta.set(i, 0);
  const games = new Map<number, number>();
  const played = matches.filter((m) => m.result !== "skip" && m.left !== m.right);
  for (const m of played) for (const x of [m.left, m.right]) if (!theta.has(x)) theta.set(x, 0);
  const adj = new Map<number, { o: number; s: number }[]>();
  for (const id of theta.keys()) adj.set(id, []);
  for (const m of played) {
    const s = m.result === "left" ? 1 : m.result === "right" ? 0 : 0.5;
    adj.get(m.left)!.push({ o: m.right, s });
    adj.get(m.right)!.push({ o: m.left, s: 1 - s });
    games.set(m.left, (games.get(m.left) ?? 0) + 1);
    games.set(m.right, (games.get(m.right) ?? 0) + 1);
  }
  const prec = 1 / (PRIOR_SD * PRIOR_SD);
  const ids = [...theta.keys()].sort((a, b) => a - b);
  const maxIt = opts.iterations ?? 200;
  const tol = opts.tol ?? 1e-9;
  for (let it = 0; it < maxIt; it++) {
    let delta = 0;
    for (const i of ids) {
      const ti = theta.get(i)!;
      let g = -ti * prec;
      let h = prec;
      for (const { o, s } of adj.get(i)!) {
        const p = pWin(ti, theta.get(o)!);
        g += s - p;
        h += p * (1 - p);
      }
      const step = g / h;
      theta.set(i, ti + step);
      delta = Math.max(delta, Math.abs(step));
    }
    if (delta < tol) break;
  }
  const sd = new Map<number, number>();
  for (const i of ids) {
    let h = prec;
    for (const { o } of adj.get(i)!) {
      const p = pWin(theta.get(i)!, theta.get(o)!);
      h += p * (1 - p);
    }
    sd.set(i, 1 / Math.sqrt(h));
  }
  return { theta, sd, games };
}

export const toRating = (t: number) => Math.round(BASE + t * SCALE);
export const toUncertainty = (sd: number) => Math.round(1.96 * sd * SCALE);

/**
 * Pick the most informative next pair: the one whose outcome we're least sure of (p near ½),
 * weighted by how uncertain both items still are. Pairs you've just compared or skipped are
 * held back so the same question doesn't come straight back.
 */
export function pickPair(
  candidates: number[],
  f: Fit,
  history: Match[],
  opts: { recent?: number; exclude?: Set<string>; maxPool?: number } = {},
): [number, number] | null {
  const ids = [...new Set(candidates)];
  if (ids.length < 2) return null;
  const key = (a: number, b: number) => (a < b ? `${a}-${b}` : `${b}-${a}`);
  const recentN = opts.recent ?? Math.min(20, Math.max(1, Math.floor(ids.length / 2)));
  const recent = new Set(history.slice(-recentN).map((m) => key(m.left, m.right)));
  const skipped = new Set(history.slice(-200).filter((m) => m.result === "skip").map((m) => key(m.left, m.right)));
  const times = new Map<string, number>();
  for (const m of history) if (m.result !== "skip") times.set(key(m.left, m.right), (times.get(key(m.left, m.right)) ?? 0) + 1);
  const th = (i: number) => f.theta.get(i) ?? 0;
  const sd = (i: number) => f.sd.get(i) ?? PRIOR_SD;
  // Large pools: consider the most uncertain items, each paired with its closest rivals.
  const maxPool = opts.maxPool ?? 120;
  let pool = ids;
  if (ids.length > maxPool) pool = [...ids].sort((a, b) => sd(b) - sd(a) || (f.games.get(a) ?? 0) - (f.games.get(b) ?? 0) || a - b).slice(0, maxPool);
  const byTheta = [...ids].sort((a, b) => th(a) - th(b));
  const pos = new Map(byTheta.map((id, i) => [id, i]));
  let best: [number, number] | null = null;
  let bestScore = -1;
  const consider = (a: number, b: number) => {
    if (a === b) return;
    const k = key(a, b);
    if (opts.exclude?.has(k) || skipped.has(k)) return;
    const p = pWin(th(a), th(b));
    let s = (sd(a) ** 2 + sd(b) ** 2) * p * (1 - p);
    if (recent.has(k)) s *= 0.01;
    s /= 1 + (times.get(k) ?? 0);
    // Stable tie-break so the same state always gives the same pair.
    s += 1e-9 * (((a * 7919 + b * 104729) % 1000) / 1000);
    if (s > bestScore) {
      bestScore = s;
      best = a < b ? [a, b] : [b, a];
    }
  };
  if (pool.length === ids.length) {
    for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) consider(ids[i], ids[j]);
  } else {
    for (const a of pool) {
      const p = pos.get(a)!;
      for (let d = -12; d <= 12; d++) if (d && byTheta[p + d] != null) consider(a, byTheta[p + d]);
    }
  }
  if (!best) {
    // Everything was held back: fall back to the least-compared pair, ignoring recency.
    const sorted = [...ids].sort((a, b) => (f.games.get(a) ?? 0) - (f.games.get(b) ?? 0) || a - b);
    for (let i = 0; i < sorted.length && !best; i++) for (let j = i + 1; j < sorted.length && !best; j++) if (!opts.exclude?.has(key(sorted[i], sorted[j]))) best = [sorted[i], sorted[j]];
  }
  if (!best) return null;
  // Alternate sides by history length so the same item isn't always on the left.
  const [a, b] = best as [number, number];
  return history.length % 2 ? [b, a] : [a, b];
}

/** Tiers from rank percentile among compared items: S 10%, A 20%, B 30%, C 20%, D 15%, F 5%. */
export const TIER_CUTS: [string, number][] = [["S", 0.1], ["A", 0.3], ["B", 0.6], ["C", 0.8], ["D", 0.95], ["F", 1]];
export function tierFor(rank: number, count: number): string {
  // Share of items ranked above this one, so #1 is always S however small the pool.
  const q = (rank - 1) / count;
  for (const [t, cut] of TIER_CUTS) if (q < cut - 1e-9) return t;
  return "F";
}
