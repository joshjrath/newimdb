/**
 * Pure bracket maths (no database). Seeds are 1-based; seed 1 is the favourite.
 *
 * Single elimination: the bracket is the next power of two ≥ the number of entrants; missing
 * places are byes, given to the top seeds in the standard order (1 v 16, 8 v 9, …) so two byes
 * never meet and the top seeds can only meet late.
 */

export const nextPow2 = (n: number) => {
  let s = 2;
  while (s < n) s *= 2;
  return s;
};

/** Standard seeding order for a bracket of `size` (a power of two): [1, size, size/2+1, size/2, …]. */
export function seedOrder(size: number): number[] {
  if (size < 2 || (size & (size - 1)) !== 0) throw new Error("Bracket size must be a power of two ≥ 2.");
  let order = [1, 2];
  while (order.length < size) {
    const n = order.length * 2;
    order = order.flatMap((s) => [s, n + 1 - s]);
  }
  return order;
}

export interface PlannedMatch {
  round: number; // 1-based
  slot: number; // 0-based within the round
  /** Seed numbers for round 1 (null = bye or not yet known). */
  aSeed: number | null;
  bSeed: number | null;
}

/** Round-1 pairings plus empty later rounds. Byes appear as a null seed on side b. */
export function planBracket(entrants: number): { size: number; rounds: number; matches: PlannedMatch[] } {
  if (entrants < 2) throw new Error("A bracket needs at least two entrants.");
  const size = nextPow2(entrants);
  const rounds = Math.log2(size);
  const order = seedOrder(size);
  const matches: PlannedMatch[] = [];
  for (let i = 0; i < size / 2; i++) {
    const [x, y] = [order[2 * i], order[2 * i + 1]];
    const a = x <= entrants ? x : null;
    const b = y <= entrants ? y : null;
    // The real entrant always sits on side a when the other is a bye.
    matches.push(a == null ? { round: 1, slot: i, aSeed: b, bSeed: null } : { round: 1, slot: i, aSeed: a, bSeed: b });
  }
  for (let r = 2; r <= rounds; r++) for (let s = 0; s < size / 2 ** r; s++) matches.push({ round: r, slot: s, aSeed: null, bSeed: null });
  return { size, rounds, matches };
}

/** Where the winner of (round, slot) goes next. */
export const feeds = (round: number, slot: number) => ({ round: round + 1, slot: Math.floor(slot / 2), side: slot % 2 === 0 ? ("a" as const) : ("b" as const) });

export function roundName(round: number, rounds: number): string {
  const left = rounds - round;
  if (left === 0) return "Final";
  if (left === 1) return "Semifinals";
  if (left === 2) return "Quarterfinals";
  return `Round ${round}`;
}

/** Split seeds into groups snake-wise (1→A, 2→B, …, then back), so each group gets a fair spread. */
export function assignGroups(entrants: number, groups: number): number[][] {
  const g = Math.max(1, Math.min(groups, Math.floor(entrants / 2)));
  const out: number[][] = Array.from({ length: g }, () => []);
  for (let s = 1; s <= entrants; s++) {
    const i = (s - 1) % (2 * g);
    out[i < g ? i : 2 * g - 1 - i].push(s);
  }
  return out;
}

/** Round robin by the circle method: every pair meets once; returns [matchday][pairs of indexes]. */
export function roundRobin(n: number): [number, number][][] {
  const ids = Array.from({ length: n }, (_, i) => i);
  if (n % 2) ids.push(-1); // a rest day
  const m = ids.length;
  const days: [number, number][][] = [];
  for (let d = 0; d < m - 1; d++) {
    const day: [number, number][] = [];
    for (let i = 0; i < m / 2; i++) {
      const a = ids[i], b = ids[m - 1 - i];
      if (a !== -1 && b !== -1) day.push([a, b]);
    }
    days.push(day);
    ids.splice(1, 0, ids.pop()!); // rotate all but the first
  }
  return days;
}

export const GROUP_LETTERS = "ABCDEFGH";

/** Fisher–Yates with an injectable random source (tests pass a seeded one). */
export function shuffle<T>(xs: T[], rnd: () => number = Math.random): T[] {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Whose turn it is for pick number `pickNo` (1-based) with `n` seats. Returns a 0-based seat index. */
export function seatFor(pickNo: number, n: number, mode: "snake" | "linear"): { round: number; seat: number } {
  const round = Math.ceil(pickNo / n);
  const inRound = (pickNo - 1) % n;
  const seat = mode === "snake" && round % 2 === 0 ? n - 1 - inRound : inRound;
  return { round, seat };
}
