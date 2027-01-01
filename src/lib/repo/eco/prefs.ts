import { getDb } from "../../db";
import { RepoError } from "../../errors";
import { all, now, one } from "./util";

// ---- saved filters ----------------------------------------------------------------------

export interface SavedFilter {
  id: number;
  name: string;
  scope: string;
  query: string;
  position: number;
}
export const listSavedFilters = (scope?: string, db = getDb()): SavedFilter[] =>
  all<SavedFilter>(db, `SELECT id, name, scope, query, position FROM saved_filter ${scope ? "WHERE scope = ?" : ""} ORDER BY position, id`, ...(scope ? [scope] : []));
export function saveFilter(f: { id?: number; name: string; scope?: string; query: string }, db = getDb()): SavedFilter[] {
  const name = f.name.trim().slice(0, 60);
  if (!name) throw new RepoError("invalid", "Give the filter a name.");
  if (f.query.length > 2000) throw new RepoError("invalid", "That filter is too long.");
  if (f.id) db.prepare(`UPDATE saved_filter SET name = ?, query = ? WHERE id = ?`).run(name, f.query, f.id);
  else db.prepare(`INSERT INTO saved_filter (name, scope, query, position, created_at) VALUES (?,?,?,(SELECT COALESCE(MAX(position), -1) + 1 FROM saved_filter),?)`).run(name, f.scope ?? "library", f.query, now());
  return listSavedFilters(f.scope, db);
}
export const deleteSavedFilter = (id: number, db = getDb()) => void db.prepare(`DELETE FROM saved_filter WHERE id = ?`).run(id);

// ---- goals --------------------------------------------------------------------------------

export const GOAL_METRICS = ["books", "pages", "games", "titles", "episodes", "chapters", "minutes_read", "minutes_played"] as const;
export type GoalMetric = (typeof GOAL_METRICS)[number];
export const GOAL_LABEL: Record<GoalMetric, string> = { books: "Books finished", pages: "Pages read", games: "Games finished", titles: "Titles finished", episodes: "Episodes watched", chapters: "Chapters read", minutes_read: "Minutes read (recorded)", minutes_played: "Minutes played (recorded)" };
export interface Goal {
  id: number;
  metric: GoalMetric;
  period: "year" | "month";
  periodKey: string;
  target: number;
  /** Progress from recorded activity only; nothing estimated. */
  current: number;
}
function measure(metric: GoalMetric, from: string, to: string, db = getDb()): number {
  const q = (sql: string, ...a: unknown[]) => Number((one<{ n: number }>(db, sql, ...a)?.n) ?? 0);
  const fin = (types: string) => q(`SELECT COUNT(*) n FROM run r JOIN media m ON m.id = r.media_id WHERE m.type IN (${types}) AND r.outcome IN ('finished','main_story','full') AND r.finished_on BETWEEN ? AND ?`, from, to);
  switch (metric) {
    case "books": return fin(`'book'`);
    case "games": return fin(`'game'`);
    case "titles": return q(`SELECT COUNT(*) n FROM review WHERE status = 'completed' AND COALESCE(watched_on, substr(updated_at, 1, 10)) BETWEEN ? AND ?`, from, to);
    case "episodes": return q(`SELECT COUNT(*) n FROM episode_assessment WHERE state = 'watched' AND substr(watched_at, 1, 10) BETWEEN ? AND ?`, from, to);
    case "chapters": return q(`SELECT COUNT(*) n FROM reading_mark WHERE state = 'read' AND substr(read_at, 1, 10) BETWEEN ? AND ?`, from, to);
    case "pages": return q(`SELECT COALESCE(SUM(MAX(0, to_pos - COALESCE(from_pos, 0))), 0) n FROM activity_session WHERE unit = 'page' AND to_pos IS NOT NULL AND substr(COALESCE(started_at, created_at), 1, 10) BETWEEN ? AND ?`, from, to);
    case "minutes_read": return q(`SELECT COALESCE(SUM(duration_min), 0) n FROM activity_session WHERE kind IN ('read','listen') AND substr(COALESCE(started_at, created_at), 1, 10) BETWEEN ? AND ?`, from, to);
    case "minutes_played": return q(`SELECT COALESCE(SUM(duration_min), 0) n FROM activity_session WHERE kind = 'play' AND substr(COALESCE(started_at, created_at), 1, 10) BETWEEN ? AND ?`, from, to);
  }
}
const span = (period: "year" | "month", key: string): [string, string] => (period === "year" ? [`${key}-01-01`, `${key}-12-31`] : [`${key}-01`, `${key}-31`]);
export const listGoals = (db = getDb()): Goal[] =>
  all<{ id: number; metric: GoalMetric; period: "year" | "month"; period_key: string; target: number }>(db, `SELECT * FROM goal ORDER BY period_key DESC, metric`).map((g) => ({ id: g.id, metric: g.metric, period: g.period, periodKey: g.period_key, target: g.target, current: measure(g.metric, ...span(g.period, g.period_key), db) }));
export function setGoal(g: { metric: GoalMetric; period: "year" | "month"; periodKey: string; target: number | null }, db = getDb()): Goal[] {
  if (!GOAL_METRICS.includes(g.metric)) throw new RepoError("invalid", "Unknown goal.");
  if (!(g.period === "year" ? /^\d{4}$/ : /^\d{4}-(0[1-9]|1[0-2])$/).test(g.periodKey)) throw new RepoError("invalid", "Bad period.");
  if (g.target == null) db.prepare(`DELETE FROM goal WHERE metric = ? AND period = ? AND period_key = ?`).run(g.metric, g.period, g.periodKey);
  else {
    if (!(g.target > 0 && g.target < 1e7)) throw new RepoError("invalid", "Pick a target above zero.");
    db.prepare(`INSERT INTO goal (metric, period, period_key, target, created_at) VALUES (?,?,?,?,?) ON CONFLICT(metric, period, period_key) DO UPDATE SET target = excluded.target`).run(g.metric, g.period, g.periodKey, g.target, now());
  }
  return listGoals(db);
}

// ---- settings (spoilers, defaults) -------------------------------------------------------

export interface AppSettings {
  /** Hide details beyond where you've got to (episode titles, characters, milestones, arcs). */
  spoilerShield: boolean;
  /** Blur unwatched/unread synopses. */
  blurSynopses: boolean;
  /** Default region for availability. */
  region: string;
  weekStart: "mon" | "sun";
  reducedMotion: boolean;
}
const DEFAULTS: AppSettings = { spoilerShield: true, blurSynopses: false, region: "", weekStart: "mon", reducedMotion: false };
export function getSettings(db = getDb()): AppSettings {
  const out = { ...DEFAULTS } as Record<string, unknown>;
  for (const r of all<{ key: string; value: string }>(db, `SELECT key, value FROM app_setting`)) {
    if (r.key in DEFAULTS)
      try {
        out[r.key] = JSON.parse(r.value);
      } catch {}
  }
  return out as unknown as AppSettings;
}
export function setSettings(patch: Partial<AppSettings>, db = getDb()): AppSettings {
  const up = db.prepare(`INSERT INTO app_setting (key, value, updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`);
  for (const [k, v] of Object.entries(patch)) {
    if (!(k in DEFAULTS) || typeof v !== typeof (DEFAULTS as unknown as Record<string, unknown>)[k]) throw new RepoError("invalid", `Bad setting: ${k}.`);
    up.run(k, JSON.stringify(v), now());
  }
  return getSettings(db);
}
