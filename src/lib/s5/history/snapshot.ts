import { getDb, nowIso, type DB } from "../../db";
import { timeZoneOf } from "../../analytics/ledger";
import { todayIn } from "../../analytics/time";
import { dataFreezeActive } from "../../freeze";
import { tasteProfile } from "../../intel/dna";

/**
 * Taste snapshots: a record of what was true WHEN IT WAS TAKEN (top-rated titles, favourite
 * characters, top ranks, strongest genres). One per calendar month at most, taken only when you
 * open the Time Machine (or by an explicit bounded call) — never backfilled, never invented for a
 * month that has passed. Blocked when BACKGROUND_JOBS=off; with the data freeze on, it still only
 * ADDS a snapshot row (it never rewrites personal records), but callers may pass `respectFreeze`
 * to skip it entirely.
 */

export interface TasteSnapshotData {
  version: 1;
  takenOn: string;
  topTitles: { id: number; title: string; type: string; rating: number }[];
  favouriteCharacters: { id: number; name: string; rating: number | null }[];
  topRanks: { kind: string; ids: number[] }[];
  genres: { genre: string; enjoyment: number; n: number }[];
  counts: { rated: number; experienced: number };
}

export interface Snapshot {
  periodKey: string;
  takenAt: string;
  data: TasteSnapshotData;
}

const jobsOff = () => (process.env.BACKGROUND_JOBS ?? "").trim().toLowerCase() === "off";

/** Build (but don't save) a snapshot of the current state. */
export function buildSnapshot(db: DB = getDb()): TasteSnapshotData {
  const today = todayIn(timeZoneOf(db));
  const topTitles = db.prepare(`SELECT m.id, m.title, m.type, r.rating FROM review r JOIN media m ON m.id = r.media_id WHERE r.rating IS NOT NULL ORDER BY r.rating DESC, r.updated_at DESC LIMIT 15`).all() as TasteSnapshotData["topTitles"];
  const favouriteCharacters = db.prepare(`SELECT id, name, rating FROM character WHERE favorite = 1 OR rating >= 4.5 ORDER BY rating DESC, name LIMIT 15`).all() as TasteSnapshotData["favouriteCharacters"];
  const ranks = db.prepare(`SELECT kind, media_id AS id FROM ranking_item WHERE position <= 10 ORDER BY kind, position`).all() as { kind: string; id: number }[];
  const topRanks: TasteSnapshotData["topRanks"] = [];
  for (const r of ranks) {
    const k = topRanks.find((x) => x.kind === r.kind) ?? (topRanks.push({ kind: r.kind, ids: [] }), topRanks[topRanks.length - 1]);
    k.ids.push(r.id);
  }
  let genres: TasteSnapshotData["genres"] = [];
  let counts = { rated: 0, experienced: 0 };
  try {
    const dna = tasteProfile(db);
    genres = dna.facets.filter((f) => f.dimension === "genre" && f.enjoyment != null && f.n > 0).sort((a, b) => b.enjoyment! - a.enjoyment!).slice(0, 8).map((f) => ({ genre: f.value, enjoyment: Math.round(f.enjoyment! * 100) / 100, n: f.n }));
    counts = { rated: (db.prepare(`SELECT COUNT(*) n FROM review WHERE rating IS NOT NULL`).get() as { n: number }).n, experienced: (db.prepare(`SELECT COUNT(*) n FROM review WHERE rating IS NOT NULL OR (status IS NOT NULL AND status <> 'plan')`).get() as { n: number }).n };
  } catch {
    counts.rated = (db.prepare(`SELECT COUNT(*) n FROM review WHERE rating IS NOT NULL`).get() as { n: number }).n;
  }
  return { version: 1, takenOn: today, topTitles, favouriteCharacters, topRanks, genres, counts };
}

/**
 * Take this month's snapshot if it hasn't been taken. Returns what happened. Bounded: one INSERT,
 * only for the CURRENT month (period_key = YYYY-MM of today), never for a past month.
 */
export function maybeTakeMonthlySnapshot(db: DB = getDb(), opts: { respectFreeze?: boolean; now?: Date } = {}): { taken: boolean; reason: string; periodKey: string } {
  const today = todayIn(timeZoneOf(db), opts.now ?? new Date());
  const periodKey = today.slice(0, 7);
  try {
    if (jobsOff()) return { taken: false, reason: "BACKGROUND_JOBS=off", periodKey };
    if (opts.respectFreeze && dataFreezeActive()) return { taken: false, reason: "data freeze", periodKey };
    if (db.prepare(`SELECT 1 FROM taste_snapshot WHERE period_key = ?`).get(periodKey)) return { taken: false, reason: "already taken this month", periodKey };
    const data = buildSnapshot(db);
    const r = db.prepare(`INSERT OR IGNORE INTO taste_snapshot (period_key, taken_at, data) VALUES (?, ?, ?)`).run(periodKey, nowIso(), JSON.stringify(data));
    return { taken: r.changes > 0, reason: r.changes ? "taken" : "already taken this month", periodKey };
  } catch (e) {
    return { taken: false, reason: `unavailable: ${(e as Error).message.slice(0, 80)}`, periodKey };
  }
}

export function listSnapshots(db: DB = getDb()): Snapshot[] {
  try {
    return (db.prepare(`SELECT period_key, taken_at, data FROM taste_snapshot ORDER BY period_key DESC LIMIT 240`).all() as { period_key: string; taken_at: string; data: string }[]).flatMap((r) => {
      try {
        return [{ periodKey: r.period_key, takenAt: r.taken_at, data: JSON.parse(r.data) as TasteSnapshotData }];
      } catch {
        return [];
      }
    });
  } catch {
    return [];
  }
}
