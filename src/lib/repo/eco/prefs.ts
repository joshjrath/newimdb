import { getDb } from "../../db";
import { RepoError } from "../../errors";
import { all, now, one } from "./util";
import { ledger, type LedgerEntry } from "../../analytics/ledger";
import { summarize } from "../../analytics/facts";
import { inRange, isTimeZone } from "../../analytics/time";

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
/**
 * Goal progress from the shared ledger: local days, recorded activity only, nothing estimated.
 * A title counts as finished in a period when its finishing record falls in it: a film's watch
 * date, a finished run, or the last episode/chapter of a completed title. Titles marked completed
 * without any dated record are not placed in a period (their date isn't known).
 */
export function measure(metric: GoalMetric, from: string, to: string, entries: LedgerEntry[], completed: Set<number>): number {
  const r = { from, to };
  const inR = entries.filter((e) => e.day != null && inRange(e.day, r));
  const f = summarize(entries, r);
  switch (metric) {
    case "books": return f.booksFinished;
    case "games": return f.gamesFinished;
    case "episodes": return f.episodes.tv + f.episodes.anime;
    case "chapters": return f.chapters + f.issues;
    case "pages": return Math.round(f.pages);
    case "minutes_read": return Math.round(inR.filter((e) => e.source === "session" && (e.sessionKind === "read" || e.sessionKind === "listen")).reduce((a, e) => a + e.recordedMin, 0));
    case "minutes_played": return Math.round(inR.filter((e) => e.source === "session" && e.sessionKind === "play").reduce((a, e) => a + e.recordedMin, 0));
    case "titles": {
      const done = new Set<number>();
      for (const e of inR) if (e.source === "film" || (e.source === "finish" && e.outcome !== "abandoned")) done.add(e.mediaId);
      const last = new Map<number, string>();
      for (const e of entries) if ((e.source === "episode" || e.source === "unit") && e.day && completed.has(e.mediaId) && (last.get(e.mediaId) ?? "") < e.day) last.set(e.mediaId, e.day);
      for (const [id, d] of last) if (d >= from && d <= to) done.add(id);
      return done.size;
    }
  }
}
const lastDay = (ym: string) => `${ym}-${String(new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).getUTCDate()).padStart(2, "0")}`;
const span = (period: "year" | "month", key: string): [string, string] => (period === "year" ? [`${key}-01-01`, `${key}-12-31`] : [`${key}-01`, lastDay(key)]);
/** Period goals (the original kind). Challenges (Sprint 04) live in the same table with another `kind`. */
export function listGoals(db = getDb()): Goal[] {
  const entries = ledger(db);
  const completed = new Set(all<{ id: number }>(db, `SELECT media_id AS id FROM review WHERE status = 'completed'`).map((x) => x.id));
  return all<{ id: number; metric: GoalMetric; period: "year" | "month"; period_key: string; target: number }>(db, `SELECT * FROM goal WHERE kind = 'metric' ORDER BY period_key DESC, metric`).map((g) => ({ id: g.id, metric: g.metric, period: g.period, periodKey: g.period_key, target: g.target, current: measure(g.metric, ...span(g.period, g.period_key), entries, completed) }));
}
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
  /** IANA zone used to place timestamps on local days (analytics, streaks, briefings). Empty = server zone. */
  timeZone: string;
}
const DEFAULTS: AppSettings = { spoilerShield: true, blurSynopses: false, region: "", weekStart: "mon", reducedMotion: false, timeZone: "" };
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
    if (k === "timeZone" && v !== "" && !isTimeZone(v)) throw new RepoError("invalid", "That isn't a time zone (use a name like Europe/London).");
    up.run(k, JSON.stringify(v), now());
  }
  return getSettings(db);
}
