/**
 * Pure time-slot logic for the week planner (shared by the UI, the server action and tests).
 * Times are local wall-clock minutes from midnight; plan dates are local days, never shifted.
 */

export const SNAP = 15;
/** Plans without a length are drawn an hour long, and say so. */
export const DEFAULT_LEN = 60;
export const DAY_MIN = 24 * 60;

export interface SlotItem {
  id: number;
  startsOn: string;
  startTime: string | null;
  durationMin: number | null;
  mediaId: number | null;
  title: string;
}

export const toMin = (t: string) => {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(t);
  if (!m) throw new Error(`Bad time: ${t}`);
  return Number(m[1]) * 60 + Number(m[2]);
};
export const toHHMM = (min: number) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
export const snap = (min: number, step = SNAP) => Math.max(0, Math.min(DAY_MIN - step, Math.round(min / step) * step));
export const lengthOf = (p: Pick<SlotItem, "durationMin">) => p.durationMin ?? DEFAULT_LEN;

/** [start, end) in minutes; a plan that runs past midnight is clipped to the day (it's drawn to the bottom). */
export function span(p: Pick<SlotItem, "startTime" | "durationMin">): [number, number] | null {
  if (!p.startTime) return null;
  const s = toMin(p.startTime);
  return [s, Math.min(DAY_MIN, s + lengthOf(p))];
}

export const overlap = (a: [number, number], b: [number, number]) => a[0] < b[1] && b[0] < a[1];

/**
 * Side-by-side layout for overlapping timed plans on one day: each plan gets a lane and the number
 * of lanes in its cluster, so nothing is drawn on top of anything else.
 */
export function layoutDay<T extends Pick<SlotItem, "id" | "startTime" | "durationMin">>(items: T[]): { item: T; start: number; end: number; lane: number; lanes: number }[] {
  const timed = items
    .map((item) => ({ item, s: span(item) }))
    .filter((x): x is { item: T; s: [number, number] } => x.s != null)
    .sort((a, b) => a.s[0] - b.s[0] || b.s[1] - a.s[1] || a.item.id - b.item.id);
  const out: { item: T; start: number; end: number; lane: number; lanes: number }[] = [];
  let cluster: typeof out = [];
  let clusterEnd = -1;
  const flush = () => {
    const lanes = Math.max(1, ...cluster.map((c) => c.lane + 1));
    for (const c of cluster) c.lanes = lanes;
    out.push(...cluster);
    cluster = [];
  };
  for (const { item, s } of timed) {
    if (cluster.length && s[0] >= clusterEnd) flush();
    const used = new Set(cluster.filter((c) => c.end > s[0]).map((c) => c.lane));
    let lane = 0;
    while (used.has(lane)) lane++;
    cluster.push({ item, start: s[0], end: s[1], lane, lanes: 1 });
    clusterEnd = Math.max(clusterEnd, s[1]);
  }
  if (cluster.length) flush();
  return out;
}

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
const sameThing = (a: Pick<SlotItem, "mediaId" | "title">, b: Pick<SlotItem, "mediaId" | "title">) =>
  a.mediaId != null || b.mediaId != null ? a.mediaId === b.mediaId : norm(a.title) === norm(b.title);

/** Other plans on the same day whose time overlaps the candidate (shown as a warning, allowed). */
export function conflicts<T extends SlotItem>(plans: T[], cand: Omit<SlotItem, "id"> & { id?: number }): T[] {
  const s = span(cand);
  if (!s) return [];
  return plans.filter((p) => p.id !== cand.id && p.startsOn === cand.startsOn && span(p) && overlap(span(p)!, s));
}

/**
 * The same title already planned that day at an overlapping (or unset) time: scheduling it again is
 * almost always a slip, so it needs an explicit "schedule anyway".
 */
export function duplicateOf<T extends SlotItem>(plans: T[], cand: Omit<SlotItem, "id"> & { id?: number }): T | null {
  const s = span(cand);
  return (
    plans.find((p) => {
      if (p.id === cand.id || p.startsOn !== cand.startsOn || !sameThing(p, cand)) return false;
      const ps = span(p);
      return !s || !ps || overlap(s, ps);
    }) ?? null
  );
}

/**
 * Keyboard moves for a focused plan: ↑/↓ 15 minutes, Shift+↑/↓ an hour, ←/→ a day.
 * Returns null when the key isn't a move. An untimed plan gets a time (evening, 20:00) on its first ↑/↓.
 */
export function nudge(p: Pick<SlotItem, "startsOn" | "startTime" | "durationMin">, key: string, shift: boolean, addDays: (d: string, n: number) => string): { startsOn: string; startTime: string | null } | null {
  const len = lengthOf(p);
  const clamp = (m: number) => Math.max(0, Math.min(DAY_MIN - Math.min(len, DAY_MIN - SNAP), m));
  const cur = p.startTime ? toMin(p.startTime) : null;
  const step = shift ? 60 : SNAP;
  switch (key) {
    case "ArrowUp": return { startsOn: p.startsOn, startTime: toHHMM(cur == null ? 20 * 60 : clamp(cur - step)) };
    case "ArrowDown": return { startsOn: p.startsOn, startTime: toHHMM(cur == null ? 20 * 60 : clamp(cur + step)) };
    case "ArrowLeft": return { startsOn: addDays(p.startsOn, -1), startTime: p.startTime };
    case "ArrowRight": return { startsOn: addDays(p.startsOn, 1), startTime: p.startTime };
    default: return null;
  }
}

/** The visible hour range for a week: 08:00–24:00, widened to include any earlier plan. */
export function visibleHours(plans: Pick<SlotItem, "startTime" | "durationMin">[]): [number, number] {
  let first = 8;
  for (const p of plans) if (p.startTime) first = Math.min(first, Math.floor(toMin(p.startTime) / 60));
  return [first, 24];
}
