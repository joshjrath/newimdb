import { getDb } from "../../db";
import { RepoError } from "../../errors";
import { audit } from "../audit";
import { all, now, one } from "./util";

/**
 * The Diary: one history across every kind, built from the records themselves (nothing is
 * copied, so nothing can be counted twice). Each entry says where it came from:
 *   film      review.watched_on (first watch)          rewatch   watch_log
 *   episode   episode_assessment.watched_at             session   activity_session
 *   unit      reading_mark.read_at                      finish    run.finished_on
 *   milestone milestone.done_at
 * Shared (Together) marks are shown as a label on the personal entry, never as a second entry.
 * Entries without a recorded date don't appear: dates are never made up.
 *
 * Corrections write to activity_edit with the original value, so every edit can be reverted.
 */
export type DiarySource = "film" | "rewatch" | "episode" | "session" | "unit" | "finish" | "milestone";
export interface DiaryEntry {
  key: string;
  source: DiarySource;
  sourceId: number;
  at: string;
  day: string;
  mediaId: number;
  title: string;
  type: string;
  posterUrl: string | null;
  line: string;
  rating: number | null;
  minutes: number | null;
  together: boolean;
  corrected: boolean;
}
type Raw = Omit<DiaryEntry, "key" | "day" | "together" | "corrected"> & { together: number | null };

export function diary(opts: { from: string; to: string; types?: string[]; q?: string; limit?: number }, db = getDb()): DiaryEntry[] {
  const f = opts.from;
  const t = `${opts.to}\uffff`;
  const sql = `
    SELECT 'film' AS source, m.id AS sourceId, r.watched_on AS at, m.id AS mediaId, m.title, m.type, m.poster_url AS posterUrl,
           CASE WHEN r.watched_in = 'theater' THEN 'Watched in a cinema' ELSE 'Watched' END AS line, r.rating, m.runtime_min AS minutes, NULL AS together
      FROM review r JOIN media m ON m.id = r.media_id WHERE m.type = 'movie' AND r.watched_on BETWEEN ? AND ?
    UNION ALL
    SELECT 'rewatch', w.id, w.watched_on, m.id, m.title, m.type, m.poster_url, 'Rewatched', w.rating, m.runtime_min, NULL
      FROM watch_log w JOIN media m ON m.id = w.media_id WHERE w.watched_on BETWEEN ? AND ?
    UNION ALL
    SELECT 'episode', e.id, a.watched_at, m.id, m.title, m.type, m.poster_url, s.label || ' · ' || COALESCE(e.title, 'Episode ' || e.number), a.rating, NULL,
           (SELECT COUNT(*) FROM shared_episode se WHERE se.episode_id = e.id)
      FROM episode_assessment a JOIN episode e ON e.id = a.episode_id JOIN segment s ON s.id = e.segment_id JOIN media m ON m.id = s.media_id
      WHERE a.state = 'watched' AND a.watched_at BETWEEN ? AND ?
    UNION ALL
    SELECT 'session', x.id, COALESCE(x.started_at, x.created_at), m.id, m.title, m.type, m.poster_url,
           CASE x.kind WHEN 'play' THEN 'Played' WHEN 'listen' THEN 'Listened' ELSE 'Read' END ||
           CASE WHEN x.to_pos IS NOT NULL THEN ' to ' || x.unit || ' ' || CAST(x.to_pos AS INTEGER) ELSE '' END, NULL, x.duration_min, x.space_id IS NOT NULL
      FROM activity_session x JOIN media m ON m.id = x.media_id WHERE (x.ended_at IS NOT NULL OR x.source <> 'timer') AND COALESCE(x.started_at, x.created_at) BETWEEN ? AND ?
    UNION ALL
    SELECT 'unit', u.id, k.read_at, m.id, m.title, m.type, m.poster_url, upper(substr(u.kind, 1, 1)) || substr(u.kind, 2) || ' ' || u.number || COALESCE(' · ' || u.title, ''), k.rating, NULL,
           (SELECT COUNT(*) FROM shared_unit su WHERE su.unit_id = u.id)
      FROM reading_mark k JOIN reading_unit u ON u.id = k.unit_id JOIN media m ON m.id = u.media_id WHERE k.state = 'read' AND k.read_at BETWEEN ? AND ?
    UNION ALL
    SELECT 'finish', r.id, r.finished_on, m.id, m.title, m.type, m.poster_url,
           CASE r.outcome WHEN 'full' THEN 'Completed 100%' WHEN 'main_story' THEN 'Finished the main story' WHEN 'abandoned' THEN 'Abandoned' ELSE 'Finished' END || CASE WHEN r.number > 1 THEN ' (#' || r.number || ')' ELSE '' END,
           NULL, NULL, NULL
      FROM run r JOIN media m ON m.id = r.media_id WHERE r.finished_on BETWEEN ? AND ? AND r.outcome NOT IN ('active', 'paused')
    UNION ALL
    SELECT 'milestone', ms.id, ms.done_at, m.id, m.title, m.type, m.poster_url, CASE ms.kind WHEN 'dlc' THEN 'DLC: ' WHEN 'achievement' THEN 'Achievement: ' ELSE '' END || ms.title, NULL, NULL, NULL
      FROM milestone ms JOIN media m ON m.id = ms.media_id WHERE ms.done_at BETWEEN ? AND ? AND ms.spoiler = 0
    ORDER BY at DESC LIMIT ?`;
  const args = Array.from({ length: 7 }, () => [f, t]).flat();
  const rows = all<Raw>(db, sql, ...args, Math.min(opts.limit ?? 500, 5000));
  const edited = new Set(all<{ k: string }>(db, `SELECT source || ':' || source_id AS k FROM activity_edit WHERE reverted_at IS NULL`).map((r) => r.k));
  return rows
    .filter((r) => (!opts.types?.length || opts.types.includes(r.type)) && (!opts.q || r.title.toLowerCase().includes(opts.q.toLowerCase())))
    .map((r) => ({ ...r, key: `${r.source}:${r.sourceId}`, day: String(r.at).slice(0, 10), together: Boolean(r.together), corrected: edited.has(`${r.source}:${r.sourceId}`) }));
}

/** Days with activity and how much, per kind (for the heat strip). Each record counts once. */
export function diaryDays(from: string, to: string, db = getDb()) {
  const by = new Map<string, Record<string, number>>();
  for (const e of diary({ from, to, limit: 5000 }, db)) {
    const d = by.get(e.day) ?? {};
    d[e.type] = (d[e.type] ?? 0) + 1;
    by.set(e.day, d);
  }
  return [...by].map(([day, kinds]) => ({ day, kinds, total: Object.values(kinds).reduce((a, b) => a + b, 0) }));
}

// ---- corrections ---------------------------------------------------------------------------

const EDITABLE: Record<DiarySource, { table: string; col: string; key: string; kind: "date" | "time" } | null> = {
  film: { table: "review", col: "watched_on", key: "media_id", kind: "date" },
  rewatch: { table: "watch_log", col: "watched_on", key: "id", kind: "date" },
  episode: { table: "episode_assessment", col: "watched_at", key: "episode_id", kind: "time" },
  session: { table: "activity_session", col: "started_at", key: "id", kind: "time" },
  unit: { table: "reading_mark", col: "read_at", key: "unit_id", kind: "time" },
  finish: { table: "run", col: "finished_on", key: "id", kind: "date" },
  milestone: { table: "milestone", col: "done_at", key: "id", kind: "time" },
};

/** Change when something happened. The original is kept in activity_edit; revert with revertCorrection. */
export function correctDate(source: DiarySource, sourceId: number, value: string, db = getDb()) {
  const e = EDITABLE[source];
  if (!e) throw new RepoError("invalid", "That entry can't be edited.");
  const ok = e.kind === "date" ? /^\d{4}-\d{2}-\d{2}$/.test(value) : !Number.isNaN(Date.parse(value));
  if (!ok) throw new RepoError("invalid", e.kind === "date" ? "Use YYYY-MM-DD." : "That isn't a valid time.");
  const v = e.kind === "date" ? value : new Date(value).toISOString();
  const cur = one<{ v: string | null }>(db, `SELECT ${e.col} AS v FROM ${e.table} WHERE ${e.key} = ?`, sourceId);
  if (!cur) throw new RepoError("not_found", "That entry no longer exists.");
  db.transaction(() => {
    db.prepare(`INSERT INTO activity_edit (at, source, source_id, field, before, after) VALUES (?,?,?,?,?,?)`).run(now(), source, String(sourceId), e.col, JSON.stringify(cur.v), JSON.stringify(v));
    db.prepare(`UPDATE ${e.table} SET ${e.col} = ? WHERE ${e.key} = ?`).run(v, sourceId);
    audit(db, "correct_date", source, sourceId, { from: cur.v, to: v });
  })();
}
export const correctionsFor = (source: DiarySource, sourceId: number, db = getDb()) =>
  all<{ id: number; at: string; field: string; before: string | null; after: string | null; reverted_at: string | null }>(db, `SELECT id, at, field, before, after, reverted_at FROM activity_edit WHERE source = ? AND source_id = ? ORDER BY id DESC`, source, String(sourceId));

/** Undo a correction: the value goes back exactly, if nobody changed it since. */
export function revertCorrection(editId: number, db = getDb()) {
  const ed = one<{ source: DiarySource; source_id: string; field: string; before: string | null; after: string | null; reverted_at: string | null }>(db, `SELECT * FROM activity_edit WHERE id = ?`, editId);
  if (!ed) throw new RepoError("not_found", "That correction no longer exists.");
  if (ed.reverted_at) return;
  const e = EDITABLE[ed.source];
  if (!e || e.col !== ed.field) throw new RepoError("invalid", "That correction can't be reverted here.");
  const cur = one<{ v: string | null }>(db, `SELECT ${e.col} AS v FROM ${e.table} WHERE ${e.key} = ?`, Number(ed.source_id));
  if (!cur) throw new RepoError("not_found", "That entry no longer exists.");
  if (JSON.stringify(cur.v) !== ed.after) throw new RepoError("conflict", "It was changed again since; revert the later change first.");
  db.transaction(() => {
    db.prepare(`UPDATE ${e.table} SET ${e.col} = ? WHERE ${e.key} = ?`).run(JSON.parse(ed.before ?? "null"), Number(ed.source_id));
    db.prepare(`UPDATE activity_edit SET reverted_at = ? WHERE id = ?`).run(now(), editId);
  })();
}
