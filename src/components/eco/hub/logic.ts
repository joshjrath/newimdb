export const CATALOG_KINDS = ["game", "book", "manga", "comic"] as const;

/** Small pure helpers shared by the hub components (unit-tested in tests/hub.test.ts). */

/** Positions after moving one criterion up or down one place. Only changed rows are returned. */
export function moveCriterion<T extends { key: string; position: number }>(list: T[], key: string, dir: -1 | 1): { key: string; position: number }[] {
  const sorted = [...list].sort((a, b) => a.position - b.position || a.key.localeCompare(b.key));
  const i = sorted.findIndex((c) => c.key === key);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= sorted.length) return [];
  [sorted[i], sorted[j]] = [sorted[j], sorted[i]];
  return sorted.map((c, idx) => ({ key: c.key, position: idx })).filter((c) => list.find((x) => x.key === c.key)!.position !== c.position);
}

/** Ids of units whose reading-order key falls in [from, to], either way round. */
export function idsInRange(units: { id: number; sortKey: number }[], from: number, to: number = from): number[] {
  const lo = Math.min(from, to), hi = Math.max(from, to);
  return units.filter((u) => u.sortKey >= lo && u.sortKey <= hi).map((u) => u.id);
}

/** Ids between two units (inclusive) in display order, for shift-click selection. */
export function idsBetween(order: number[], a: number, b: number): number[] {
  const [i, j] = [order.indexOf(a), order.indexOf(b)].sort((x, y) => x - y);
  return i < 0 ? [b] : order.slice(i, j + 1);
}

/** h:mm:ss (or m:ss under an hour) for a running timer. */
export function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const hh = Math.floor(s / 3600), mm = Math.floor((s % 3600) / 60), ss = s % 60;
  return hh ? `${hh}:${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}` : `${mm}:${String(ss).padStart(2, "0")}`;
}

/** Share of an edition you've reached, one decimal; null when the edition length is unknown. */
export function editionPercent(position: number, length: number | null | undefined): number | null {
  if (!length || length <= 0) return null;
  return Math.round(Math.min(1, Math.max(0, position / length)) * 1000) / 10;
}
