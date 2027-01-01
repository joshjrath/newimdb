import { getDb, type DB } from "../db";
import { MEDIA_TYPES, type MediaType } from "../domain/types";
import { ledger, timeZoneOf, type LedgerEntry } from "./ledger";
import { byMonth, streaks } from "./facts";
import { addDays, todayIn } from "./time";

/**
 * Data for the interactive Insights charts. Everything is a count of real records from the shared
 * ledger (or your own ratings/criteria), so these agree with Home, Wrapped and the period summary.
 * Time is always split into recorded and estimated; the charts never add the two together.
 */
export interface ExploreDay { day: string; entries: number; byType: Partial<Record<MediaType, number>>; recordedMin: number; estimatedMin: number }
export interface ExploreMonth { month: string; entries: Record<MediaType, number>; recordedMin: Record<MediaType, number>; estimatedMin: Record<MediaType, number> }
export interface Explore {
  today: string;
  years: number[];
  days: ExploreDay[];
  months: ExploreMonth[];
  streak: { longest: number; current: number; longestEnd: string | null };
  ratings: { rating: number; byType: Partial<Record<MediaType, number>>; total: number }[];
  genres: { name: string; titles: number; rated: number; average: number | null }[];
  completion: { type: MediaType; completed: number; inProgress: number; onHold: number; dropped: number; planned: number }[];
  criteria: { key: string; label: string; scored: number; average: number }[];
  shared: { spaceId: number; name: string; marks: number; titles: number; last: string | null }[];
  milestones: { title: string; mediaTitle: string; mediaId: number; type: MediaType; day: string; kind: string }[];
  weekdays: { weekday: number; entries: number }[];
  kinds: MediaType[];
}

const zero = (): Record<MediaType, number> => Object.fromEntries(MEDIA_TYPES.map((t) => [t, 0])) as Record<MediaType, number>;

export function explore(db: DB = getDb(), entries?: LedgerEntry[]): Explore {
  const tz = timeZoneOf(db);
  const today = todayIn(tz);
  const all = entries ?? ledger(db, tz);
  const dated = all.filter((e) => e.day && e.day <= today);

  const dayMap = new Map<string, ExploreDay>();
  for (const e of dated) {
    const d = dayMap.get(e.day!) ?? { day: e.day!, entries: 0, byType: {}, recordedMin: 0, estimatedMin: 0 };
    d.entries++;
    d.byType[e.type] = (d.byType[e.type] ?? 0) + 1;
    d.recordedMin += e.recordedMin;
    d.estimatedMin += e.estimatedMin;
    dayMap.set(e.day!, d);
  }
  const days = [...dayMap.values()].sort((a, b) => a.day.localeCompare(b.day)).map((d) => ({ ...d, recordedMin: Math.round(d.recordedMin), estimatedMin: Math.round(d.estimatedMin) }));
  const years = [...new Set(days.map((d) => Number(d.day.slice(0, 4))))].sort((a, b) => b - a);

  // Last 24 months (or fewer, from the first record), one bucket per month, every month present.
  const first = days[0]?.day;
  const from24 = `${addDays(`${today.slice(0, 7)}-15`, -730).slice(0, 7)}-01`;
  const from = first && first > from24 ? `${first.slice(0, 7)}-01` : from24;
  const monthBase = byMonth([], { from, to: today }).map((m) => m.month);
  const mm = new Map(monthBase.map((m) => [m, { month: m, entries: zero(), recordedMin: zero(), estimatedMin: zero() }]));
  for (const e of dated) {
    const b = mm.get(e.day!.slice(0, 7));
    if (!b) continue;
    b.entries[e.type]++;
    b.recordedMin[e.type] += e.recordedMin;
    b.estimatedMin[e.type] += e.estimatedMin;
  }
  const months = [...mm.values()].map((m) => ({
    ...m,
    recordedMin: Object.fromEntries(Object.entries(m.recordedMin).map(([k, v]) => [k, Math.round(v)])) as Record<MediaType, number>,
    estimatedMin: Object.fromEntries(Object.entries(m.estimatedMin).map(([k, v]) => [k, Math.round(v)])) as Record<MediaType, number>,
  }));
  const kinds = MEDIA_TYPES.filter((t) => months.some((m) => m.entries[t] > 0));

  const wd = Array.from({ length: 7 }, (_, i) => ({ weekday: i, entries: 0 }));
  for (const e of dated) wd[(new Date(`${e.day}T12:00:00Z`).getUTCDay() + 6) % 7].entries++; // Monday = 0

  const ratingRows = db.prepare(`SELECT m.type, r.rating, COUNT(*) n FROM review r JOIN media m ON m.id = r.media_id WHERE r.rating IS NOT NULL GROUP BY m.type, r.rating`).all() as { type: MediaType; rating: number; n: number }[];
  const ratings = Array.from({ length: 10 }, (_, i) => {
    const rating = (i + 1) / 2;
    const byType: Partial<Record<MediaType, number>> = {};
    for (const r of ratingRows) if (r.rating === rating) byType[r.type] = r.n;
    return { rating, byType, total: Object.values(byType).reduce((a, b) => a + (b ?? 0), 0) };
  });

  const g = new Map<string, { titles: number; rated: number; sum: number }>();
  for (const r of db.prepare(`SELECT m.genres, r.rating FROM media m JOIN review r ON r.media_id = m.id WHERE COALESCE(r.status, 'plan') <> 'plan' OR r.rating IS NOT NULL`).all() as { genres: string; rating: number | null }[]) {
    let list: unknown[] = [];
    try { list = JSON.parse(r.genres || "[]"); } catch {}
    for (const name of new Set(list.map((x) => String(x).trim()).filter(Boolean))) {
      const x = g.get(name) ?? { titles: 0, rated: 0, sum: 0 };
      x.titles++;
      if (r.rating != null) { x.rated++; x.sum += r.rating; }
      g.set(name, x);
    }
  }
  const genres = [...g].map(([name, x]) => ({ name, titles: x.titles, rated: x.rated, average: x.rated ? Math.round((x.sum / x.rated) * 100) / 100 : null })).sort((a, b) => b.titles - a.titles || a.name.localeCompare(b.name)).slice(0, 15);

  const comp = db.prepare(`SELECT m.type, COALESCE(r.status, 'plan') status, COUNT(*) n FROM media m LEFT JOIN review r ON r.media_id = m.id GROUP BY m.type, COALESCE(r.status, 'plan')`).all() as { type: MediaType; status: string; n: number }[];
  const completion = MEDIA_TYPES.map((type) => {
    const n = (s: string) => comp.find((c) => c.type === type && c.status === s)?.n ?? 0;
    return { type, completed: n("completed"), inProgress: n("watching"), onHold: n("on_hold"), dropped: n("dropped"), planned: n("plan") };
  }).filter((c) => c.completed + c.inProgress + c.onHold + c.dropped + c.planned > 0);

  let criteria: Explore["criteria"] = [];
  try {
    criteria = (db.prepare(`SELECT c.key, c.label, COUNT(s.media_id) scored, AVG(s.score) average FROM rating_criterion c JOIN criterion_score s ON s.criterion = c.key WHERE c.hidden = 0 GROUP BY c.key ORDER BY c.position, c.label`).all() as { key: string; label: string; scored: number; average: number }[]).map((c) => ({ ...c, average: Math.round(c.average * 100) / 100 }));
  } catch {}

  const shared = (db.prepare(
    `SELECT s.id spaceId, s.name, COUNT(x.at) marks, COUNT(DISTINCT x.mid) titles, MAX(x.at) last FROM space s LEFT JOIN (
       SELECT se.space_id sid, se.marked_at at, sg.media_id mid FROM shared_episode se JOIN episode e ON e.id = se.episode_id JOIN segment sg ON sg.id = e.segment_id
       UNION ALL SELECT su.space_id, su.marked_at, u.media_id FROM shared_unit su JOIN reading_unit u ON u.id = su.unit_id
     ) x ON x.sid = s.id WHERE s.archived = 0 GROUP BY s.id ORDER BY marks DESC, s.name`,
  ).all() as Explore["shared"]).map((s) => ({ ...s, last: s.last ? s.last.slice(0, 10) : null }));

  const milestones = (db.prepare(`SELECT x.title, x.kind, x.done_at, m.id mediaId, m.type, m.title mediaTitle FROM milestone x JOIN media m ON m.id = x.media_id WHERE x.done_at IS NOT NULL AND x.spoiler = 0 ORDER BY x.done_at DESC LIMIT 12`).all() as { title: string; kind: string; done_at: string; mediaId: number; type: MediaType; mediaTitle: string }[]).map((r) => ({ title: r.title, kind: r.kind, day: r.done_at.slice(0, 10), mediaId: r.mediaId, type: r.type, mediaTitle: r.mediaTitle }));

  const st = streaks(dated, today);
  return { today, years, days, months, streak: { longest: st.longest, current: st.current, longestEnd: st.longestEnd }, ratings, genres, completion, criteria, shared, milestones, weekdays: wd, kinds };
}
