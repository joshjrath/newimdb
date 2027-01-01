import { getDb, type DB } from "../../db";
import { mediaHref } from "../../domain/links";
import { TYPE_LABEL, type MediaType } from "../../domain/types";
import { ledger, timeZoneOf, type LedgerEntry } from "../../analytics/ledger";
import { summarize, type Facts } from "../../analytics/facts";
import { addDays, localDay, todayIn } from "../../analytics/time";
import { loadLibrary, featureId, type LibItem } from "../../intel/dna/library";
import { buildModel, loadAdjustments } from "../../intel/dna/model";
import { memoByData } from "./memo";
import { timelineEntries, type Range, type TimelineEntry } from "./timeline";

/**
 * The historical profile: what a period looked like, built from recorded dates only.
 *
 * Two kinds of rating appear and are never mixed up:
 *   - ratings RECORDED in the period (history_event rating changes, Rating Lab history, the rating
 *     you gave at a rewatch) — what you actually thought then;
 *   - CURRENT ratings of titles you were active on in the period — labelled "rating as of now",
 *     because your opinion may have changed since and earlier values weren't kept.
 * Taste measures reuse the Entertainment DNA model (same shrinkage, same corrections).
 */

export interface TitleInPeriod {
  id: number;
  title: string;
  type: MediaType;
  posterUrl: string | null;
  href: string;
  activity: number;
  firstDay: string;
  lastDay: string;
  /** Your rating today ("rating as of now"). */
  currentRating: number | null;
  /** Ratings you actually recorded during the period, oldest first. */
  recordedRatings: { day: string; rating: number; source: string }[];
  completed: boolean;
}

export interface RecordedRating {
  mediaId: number;
  day: string;
  at: string;
  rating: number;
  before: number | null;
  source: "history" | "rating-lab" | "rewatch";
}

/** Every title rating you recorded with a date (never the current value unless it was recorded). */
export function recordedRatings(db: DB = getDb(), tz = timeZoneOf(db)): RecordedRating[] {
  const out: RecordedRating[] = [];
  const seen = new Set<string>();
  try {
    for (const h of db.prepare(`SELECT media_id AS m, occurred_at AS at, before_json AS b, after_json AS a FROM history_event WHERE kind = 'rating_changed' AND subject = 'media' AND media_id IS NOT NULL ORDER BY occurred_at`).all() as { m: number; at: string; b: string | null; a: string | null }[]) {
      const a = safe(h.a)?.rating;
      const day = localDay(h.at, tz);
      if (typeof a !== "number" || !day) continue;
      const b = safe(h.b)?.rating;
      out.push({ mediaId: h.m, day, at: h.at, rating: a, before: typeof b === "number" ? b : null, source: "history" });
      seen.add(`${h.m}:${a}:${h.at.slice(0, 16)}`);
    }
  } catch {
    /* no history table yet */
  }
  for (const r of db.prepare(`SELECT subject_id AS m, recorded_at AS at, score FROM rating_history WHERE subject = 'media' AND criterion IS NULL AND score IS NOT NULL ORDER BY recorded_at`).all() as { m: number; at: string; score: number }[]) {
    const day = localDay(r.at, tz);
    if (!day || seen.has(`${r.m}:${r.score}:${r.at.slice(0, 16)}`)) continue;
    out.push({ mediaId: r.m, day, at: r.at, rating: r.score, before: null, source: "rating-lab" });
  }
  for (const w of db.prepare(`SELECT media_id AS m, watched_on AS d, rating FROM watch_log WHERE rating IS NOT NULL`).all() as { m: number; d: string; rating: number }[]) {
    const day = localDay(w.d, tz);
    if (!day) continue;
    out.push({ mediaId: w.m, day, at: `${day}T12:00:00.000Z`, rating: w.rating, before: null, source: "rewatch" });
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}
function safe(s: string | null): Record<string, unknown> | null {
  try {
    const v = s == null ? null : JSON.parse(s);
    return v && typeof v === "object" ? v : null;
  } catch {
    return null;
  }
}

const inR = (d: string | null, r: Range | null) => !!d && (!r || (d >= r.from && d <= r.to));
const ACTIVITY = new Set(["film", "rewatch", "episode", "unit", "session", "finish"]);

export interface PeriodProfile {
  range: Range;
  facts: Facts;
  titles: TitleInPeriod[];
  /** Titles that defined the period: most activity, then your rating as of now. */
  defining: TitleInPeriod[];
  byType: { type: MediaType; label: string; titles: number; activity: number }[];
  franchises: { id: number; name: string; titles: number; activity: number; avgCurrent: number | null }[];
  genres: { genre: string; titles: number; share: number; enjoyment: number | null; rated: number }[];
  /** Anime by format/subtype (TV, film, OVA…) where the format is recorded. */
  animeFormats: { format: string; titles: number; avgCurrent: number | null }[];
  recorded: { ratings: RecordedRating[]; avg: number | null };
  current: { avg: number | null; rated: number };
  milestones: TimelineEntry[];
  memories: TimelineEntry[];
  empty: boolean;
  notRecordedBefore: string | null;
}

function libById(db: DB) {
  return memoByData(db, "libById", () => new Map(loadLibrary(db).map((t) => [t.id, t])));
}

function entriesIn(led: LedgerEntry[], r: Range) {
  return led.filter((e) => ACTIVITY.has(e.source) && inR(e.day, r));
}

/** What a period of your entertainment looked like. */
export function periodProfile(range: Range, db: DB = getDb(), cache: { lib?: Map<number, LibItem>; rated?: RecordedRating[] } = {}): PeriodProfile {
  const tz = timeZoneOf(db);
  const led = ledger(db, tz);
  const lib = cache.lib ?? libById(db);
  const inPeriod = entriesIn(led, range);
  const facts = summarize(led, range);
  const rated = (cache.rated ?? recordedRatings(db, tz)).filter((x) => inR(x.day, range));
  const per = new Map<number, { n: number; first: string; last: string; finished: boolean }>();
  for (const e of inPeriod) {
    const p = per.get(e.mediaId) ?? { n: 0, first: e.day!, last: e.day!, finished: false };
    p.n++;
    if (e.day! < p.first) p.first = e.day!;
    if (e.day! > p.last) p.last = e.day!;
    if (e.source === "finish" || e.source === "film") p.finished = true;
    per.set(e.mediaId, p);
  }
  const titles: TitleInPeriod[] = [];
  for (const [id, p] of per) {
    const t = lib.get(id);
    if (!t) continue;
    titles.push({
      id, title: t.title, type: t.type, posterUrl: t.posterUrl, href: mediaHref(t), activity: p.n, firstDay: p.first, lastDay: p.last,
      currentRating: t.rating, recordedRatings: rated.filter((x) => x.mediaId === id).map((x) => ({ day: x.day, rating: x.rating, source: x.source })), completed: p.finished,
    });
  }
  titles.sort((a, b) => b.activity - a.activity || (b.currentRating ?? 0) - (a.currentRating ?? 0) || a.title.localeCompare(b.title));
  // Defining: a blend of how much you did and how you rate it now (both shown; neither invented).
  const maxAct = Math.max(1, ...titles.map((t) => Math.log1p(t.activity)));
  const defining = [...titles]
    .map((t) => ({ t, s: Math.log1p(t.activity) / maxAct + ((t.recordedRatings.at(-1)?.rating ?? t.currentRating ?? 2.5) - 2.5) / 2.5 }))
    .sort((a, b) => b.s - a.s || a.t.title.localeCompare(b.t.title))
    .slice(0, 6)
    .map((x) => x.t);
  const byTypeM = new Map<MediaType, { titles: number; activity: number }>();
  for (const t of titles) {
    const b = byTypeM.get(t.type) ?? { titles: 0, activity: 0 };
    b.titles++;
    b.activity += t.activity;
    byTypeM.set(t.type, b);
  }
  const byType = [...byTypeM].map(([type, b]) => ({ type, label: TYPE_LABEL[type], ...b })).sort((a, b) => b.activity - a.activity);
  // Franchises and genres of the titles you were active on.
  const fr = new Map<string, { id: number; name: string; titles: number; activity: number; ratings: number[] }>();
  const subset: LibItem[] = [];
  for (const t of titles) {
    const li = lib.get(t.id)!;
    subset.push(li);
    for (const f of li.features.filter((f) => f.dimension === "franchise")) {
      const b = fr.get(f.key) ?? { id: Number(f.key), name: f.label, titles: 0, activity: 0, ratings: [] };
      b.titles++;
      b.activity += t.activity;
      if (t.currentRating != null) b.ratings.push(t.currentRating);
      fr.set(f.key, b);
    }
  }
  const franchises = [...fr.values()]
    .map((b) => ({ id: b.id, name: b.name, titles: b.titles, activity: b.activity, avgCurrent: b.ratings.length ? round2(b.ratings.reduce((a, x) => a + x, 0) / b.ratings.length) : null }))
    .sort((a, b) => b.activity - a.activity)
    .slice(0, 8);
  const model = buildModel(subset, loadAdjustments(db));
  const gcount = new Map<string, { label: string; n: number }>();
  for (const li of subset) for (const f of li.features.filter((f) => f.dimension === "genre")) gcount.set(f.key, { label: f.label, n: (gcount.get(f.key)?.n ?? 0) + 1 });
  const genres = [...gcount]
    .map(([k, g]) => {
      const st = model.stats.get(featureId({ dimension: "genre", key: k }));
      return { genre: g.label, titles: g.n, share: subset.length ? round2(g.n / subset.length) : 0, enjoyment: st && st.rated ? round2(st.raw) : null, rated: st?.rated ?? 0 };
    })
    .sort((a, b) => b.titles - a.titles)
    .slice(0, 12);
  const animeIds = titles.filter((t) => t.type === "anime").map((t) => t.id);
  const animeFormats: PeriodProfile["animeFormats"] = [];
  if (animeIds.length) {
    const fm = new Map<string, number[]>();
    const rows = db.prepare(`SELECT m.id, COALESCE(NULLIF(d.subtype, ''), c.format) AS f FROM media m LEFT JOIN media_detail d ON d.media_id = m.id LEFT JOIN anime_catalog c ON c.anilist_id = m.anilist_id WHERE m.id IN (${animeIds.map(() => "?").join(",")})`).all(...animeIds) as { id: number; f: string | null }[];
    for (const r of rows) {
      const k = r.f ? r.f.replace(/_/g, " ") : "format not recorded";
      { const arr = fm.get(k); if (arr) arr.push(r.id); else fm.set(k, [r.id]); }
    }
    for (const [format, ids] of fm) {
      const rs = ids.map((id) => lib.get(id)?.rating).filter((x): x is number => x != null);
      animeFormats.push({ format, titles: ids.length, avgCurrent: rs.length ? round2(rs.reduce((a, x) => a + x, 0) / rs.length) : null });
    }
    animeFormats.sort((a, b) => b.titles - a.titles);
  }
  const curRated = titles.filter((t) => t.currentRating != null);
  const milestones = timelineEntries({ range, cats: ["completed", "season", "franchise", "achievement", "challenge", "award", "tournament"], tz, limit: 12 }, db);
  const memories = timelineEntries({ range, cats: ["memory", "moment", "journal"], tz, limit: 12 }, db);
  const first = led.reduce<string | null>((m, e) => (e.day && (!m || e.day < m) ? e.day : m), null);
  return {
    range, facts, titles: titles.slice(0, 60), defining, byType, franchises, genres, animeFormats,
    recorded: { ratings: rated, avg: rated.length ? round2(rated.reduce((a, x) => a + x.rating, 0) / rated.length) : null },
    current: { avg: curRated.length ? round2(curRated.reduce((a, t) => a + t.currentRating!, 0) / curRated.length) : null, rated: curRated.length },
    milestones, memories,
    empty: titles.length === 0 && milestones.length === 0 && memories.length === 0,
    notRecordedBefore: first && range.from < first ? first : null,
  };
}

const round2 = (x: number) => Math.round(x * 100) / 100;

// ---- "this time last year" -------------------------------------------------------------------

export interface OnThisDay {
  yearsAgo: number;
  range: Range;
  entries: TimelineEntry[];
  titles: TitleInPeriod[];
}

/** What you were doing around today's date 1, 2, 3… years ago (a week either side). */
export function thisTimeInPastYears(db: DB = getDb(), opts: { today?: string; years?: number; window?: number } = {}): OnThisDay[] {
  const tz = timeZoneOf(db);
  const today = opts.today ?? todayIn(tz);
  const w = opts.window ?? 7;
  const out: OnThisDay[] = [];
  const lib = libById(db);
  const rated = recordedRatings(db, tz);
  const first = ledger(db, tz).reduce<string | null>((m, e) => (e.day && (!m || e.day < m) ? e.day : m), null);
  for (let y = 1; y <= (opts.years ?? 5); y++) {
    const center = `${Number(today.slice(0, 4)) - y}${today.slice(4)}`.replace(/-02-29$/, "-02-28");
    const range = { from: addDays(center, -w), to: addDays(center, w), label: `${y === 1 ? "A year" : `${y} years`} ago` };
    if (first && range.to < first) break;
    const entries = timelineEntries({ range, tz, limit: 20 }, db);
    if (!entries.length) continue;
    const p = periodProfile(range, db, { lib, rated });
    out.push({ yearsAgo: y, range, entries, titles: p.titles.slice(0, 8) });
  }
  return out;
}

// ---- taste evolution -----------------------------------------------------------------------

export interface YearRow {
  year: string;
  titles: number;
  activity: number;
  activeDays: number;
  byType: Partial<Record<MediaType, number>>;
  /** Average of ratings recorded that year (what you thought then), with the count. */
  recordedAvg: number | null;
  recordedN: number;
  /** Average CURRENT rating of titles finished that year ("rating as of now"). */
  currentAvgFinished: number | null;
  currentN: number;
  topGenres: { genre: string; share: number }[];
}

export interface Evolution {
  years: YearRow[];
  rising: { genre: string; then: number; now: number; n: number }[];
  falling: { genre: string; then: number; now: number; n: number }[];
  emergingFranchises: { id: number; name: string; firstDay: string; recent: number; before: number }[];
  busiestMonths: { month: string; activity: number }[];
  quietestMonths: { month: string; activity: number }[];
  habits: string[];
  generosity: { basis: "recorded" | "current"; note: string; points: { year: string; avg: number; n: number }[] };
  coverageNote: string;
}

/** How your taste and habits moved over the years. Only years with records appear. */
export function tasteEvolution(db: DB = getDb(), opts: { today?: string } = {}): Evolution {
  const tz = timeZoneOf(db);
  const today = opts.today ?? todayIn(tz);
  const led = ledger(db, tz).filter((e) => e.day && ACTIVITY.has(e.source));
  const lib = libById(db);
  const rated = recordedRatings(db, tz);
  const byYear = new Map<string, LedgerEntry[]>();
  const byMonth = new Map<string, number>();
  for (const e of led) {
    const y = e.day!.slice(0, 4);
    const arr = byYear.get(y);
    if (arr) arr.push(e);
    else byYear.set(y, [e]);
    byMonth.set(e.day!.slice(0, 7), (byMonth.get(e.day!.slice(0, 7)) ?? 0) + 1);
  }
  const years: YearRow[] = [];
  for (const [year, es] of [...byYear].sort((a, b) => a[0].localeCompare(b[0]))) {
    const ids = new Set(es.map((e) => e.mediaId));
    const bt: YearRow["byType"] = {};
    for (const id of ids) {
      const t = lib.get(id);
      if (t) bt[t.type] = (bt[t.type] ?? 0) + 1;
    }
    const rec = rated.filter((r) => r.day.startsWith(year));
    const finished = new Set(es.filter((e) => e.source === "finish" || e.source === "film").map((e) => e.mediaId));
    const cur = [...finished].map((id) => lib.get(id)?.rating).filter((x): x is number => x != null);
    const g = new Map<string, number>();
    for (const id of ids) for (const f of lib.get(id)?.features.filter((f) => f.dimension === "genre") ?? []) g.set(f.label, (g.get(f.label) ?? 0) + 1);
    years.push({
      year, titles: ids.size, activity: es.length, activeDays: new Set(es.map((e) => e.day)).size, byType: bt,
      recordedAvg: rec.length ? round2(rec.reduce((a, x) => a + x.rating, 0) / rec.length) : null, recordedN: rec.length,
      currentAvgFinished: cur.length ? round2(cur.reduce((a, x) => a + x, 0) / cur.length) : null, currentN: cur.length,
      topGenres: [...g].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([genre, n]) => ({ genre, share: round2(n / Math.max(1, ids.size)) })),
    });
  }
  // Rising / falling genres: last 12 months vs the 12 before, by share of titles you were active on.
  const a = { from: addDays(today, -364), to: today, label: "last 12 months" };
  const b = { from: addDays(today, -729), to: addDays(today, -365), label: "the 12 months before" };
  const shares = (r: Range) => {
    const ids = new Set(led.filter((e) => inR(e.day, r)).map((e) => e.mediaId));
    const m = new Map<string, number>();
    for (const id of ids) for (const f of lib.get(id)?.features.filter((f) => f.dimension === "genre") ?? []) m.set(f.label, (m.get(f.label) ?? 0) + 1);
    return { n: ids.size, m };
  };
  const now = shares(a), then = shares(b);
  const deltas = now.n >= 5 && then.n >= 5
    ? [...new Set([...now.m.keys(), ...then.m.keys()])]
        .map((g) => ({ genre: g, then: round2((then.m.get(g) ?? 0) / then.n), now: round2((now.m.get(g) ?? 0) / now.n), n: (then.m.get(g) ?? 0) + (now.m.get(g) ?? 0) }))
        .filter((x) => x.n >= 3)
    : [];
  const rising = deltas.filter((x) => x.now - x.then >= 0.05).sort((x, y) => y.now - y.then - (x.now - x.then)).slice(0, 5);
  const falling = deltas.filter((x) => x.then - x.now >= 0.05).sort((x, y) => y.then - y.now - (x.then - x.now)).slice(0, 5);
  // Emerging franchises: first activity within the last two years and more activity recently.
  const firstBy = new Map<number, string>();
  for (const e of led) if (!firstBy.has(e.mediaId) || e.day! < firstBy.get(e.mediaId)!) firstBy.set(e.mediaId, e.day!);
  const members = db.prepare(`SELECT fm.franchise_id AS f, fm.media_id AS m, fr.name FROM franchise_member fm JOIN franchise fr ON fr.id = fm.franchise_id`).all() as { f: number; m: number; name: string }[];
  const fAgg = new Map<number, { name: string; first: string | null; recent: number; before: number }>();
  const mediaActivity = new Map<number, { recent: number; before: number }>();
  for (const e of led) {
    const x = mediaActivity.get(e.mediaId) ?? { recent: 0, before: 0 };
    if (inR(e.day, a)) x.recent++;
    else if (inR(e.day, b)) x.before++;
    mediaActivity.set(e.mediaId, x);
  }
  for (const m of members) {
    const f = fAgg.get(m.f) ?? { name: m.name, first: null, recent: 0, before: 0 };
    const fd = firstBy.get(m.m);
    if (fd && (!f.first || fd < f.first)) f.first = fd;
    f.recent += mediaActivity.get(m.m)?.recent ?? 0;
    f.before += mediaActivity.get(m.m)?.before ?? 0;
    fAgg.set(m.f, f);
  }
  const emergingFranchises = [...fAgg]
    .filter(([, f]) => f.first && f.first >= b.from && f.recent > f.before && f.recent >= 3)
    .map(([id, f]) => ({ id, name: f.name, firstDay: f.first!, recent: f.recent, before: f.before }))
    .sort((x, y) => y.recent - x.recent)
    .slice(0, 6);
  const months = [...byMonth].map(([month, activity]) => ({ month, activity })).sort((x, y) => y.activity - x.activity);
  const habits: string[] = [];
  const recentYears = years.slice(-2);
  if (recentYears.length === 2) {
    const [p, c] = recentYears;
    const types = new Set([...Object.keys(p.byType), ...Object.keys(c.byType)]) as Set<MediaType>;
    for (const t of types) {
      const x = p.byType[t] ?? 0, y = c.byType[t] ?? 0;
      if (Math.max(x, y) >= 3 && (y >= x * 1.5 || y <= x / 1.5)) habits.push(`${TYPE_LABEL[t]}: ${x} titles in ${p.year} → ${y} in ${c.year}${c.year === today.slice(0, 4) ? " (so far)" : ""}`);
    }
    if (p.activeDays >= 10 && c.activeDays >= 10 && Math.abs(c.activeDays - p.activeDays) / p.activeDays >= 0.3) habits.push(`Active days: ${p.activeDays} in ${p.year} → ${c.activeDays} in ${c.year}${c.year === today.slice(0, 4) ? " (so far)" : ""}`);
  }
  const recPts = years.filter((y) => y.recordedN >= 3).map((y) => ({ year: y.year, avg: y.recordedAvg!, n: y.recordedN }));
  const generosity = recPts.length >= 2
    ? { basis: "recorded" as const, note: "Average of ratings you actually recorded each year (rating changes, Rating Lab snapshots, ratings given at rewatches).", points: recPts }
    : { basis: "current" as const, note: "Not enough ratings were recorded over time, so this uses your CURRENT ratings of titles grouped by the year you finished them (rating as of now — earlier values weren't kept).", points: years.filter((y) => y.currentN >= 3).map((y) => ({ year: y.year, avg: y.currentAvgFinished!, n: y.currentN })) };
  const first = years[0]?.year;
  return {
    years, rising, falling, emergingFranchises, busiestMonths: months.slice(0, 3), quietestMonths: months.length > 6 ? months.slice(-3).reverse() : [], habits, generosity,
    coverageNote: first ? `Your dated records start in ${first}. Nothing earlier was recorded, so nothing earlier is shown.` : "No dated records yet.",
  };
}

// ---- comparing two periods -------------------------------------------------------------------

export interface PeriodCompare {
  a: PeriodProfile;
  b: PeriodProfile;
  genreShifts: { genre: string; a: number; b: number; delta: number }[];
  typeShifts: { type: MediaType; label: string; a: number; b: number }[];
  shared: TitleInPeriod[];
  onlyA: TitleInPeriod[];
  onlyB: TitleInPeriod[];
  notes: string[];
}

/** Two periods side by side (each built with the same rules; current vs recorded ratings labelled). */
export function comparePeriods(ra: Range, rb: Range, db: DB = getDb()): PeriodCompare {
  const lib = libById(db);
  const rated = recordedRatings(db);
  const a = periodProfile(ra, db, { lib, rated });
  const b = periodProfile(rb, db, { lib, rated });
  const ga = new Map(a.genres.map((g) => [g.genre, g.share]));
  const gb = new Map(b.genres.map((g) => [g.genre, g.share]));
  const genreShifts = [...new Set([...ga.keys(), ...gb.keys()])]
    .map((g) => ({ genre: g, a: ga.get(g) ?? 0, b: gb.get(g) ?? 0, delta: round2((gb.get(g) ?? 0) - (ga.get(g) ?? 0)) }))
    .sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta))
    .slice(0, 8);
  const ta = new Map(a.byType.map((t) => [t.type, t.titles]));
  const tb = new Map(b.byType.map((t) => [t.type, t.titles]));
  const typeShifts = [...new Set([...ta.keys(), ...tb.keys()])].map((t) => ({ type: t, label: TYPE_LABEL[t], a: ta.get(t) ?? 0, b: tb.get(t) ?? 0 }));
  const ida = new Set(a.titles.map((t) => t.id));
  const idb = new Set(b.titles.map((t) => t.id));
  const notes: string[] = [];
  if (a.notRecordedBefore) notes.push(`${ra.label}: nothing was recorded before ${a.notRecordedBefore}, so the start of that period is empty.`);
  if (b.notRecordedBefore) notes.push(`${rb.label}: nothing was recorded before ${b.notRecordedBefore}.`);
  if (a.titles.length < 5 || b.titles.length < 5) notes.push("At least one period has fewer than 5 titles: differences are hints, not trends.");
  notes.push("Genre shares are the share of titles you were active on; \"rating as of now\" is today's rating, recorded ratings are what you recorded then.");
  return { a, b, genreShifts, typeShifts, shared: a.titles.filter((t) => idb.has(t.id)), onlyA: a.titles.filter((t) => !idb.has(t.id)).slice(0, 12), onlyB: b.titles.filter((t) => !ida.has(t.id)).slice(0, 12), notes };
}

/** When a franchise became important: first dated activity, busiest month and first 4.5★+ record. */
export function franchiseTimeline(franchiseId: number, db: DB = getDb()) {
  const tz = timeZoneOf(db);
  const ids = new Set((db.prepare(`SELECT media_id AS m FROM franchise_member WHERE franchise_id = ?`).all(franchiseId) as { m: number }[]).map((r) => r.m));
  const es = ledger(db, tz).filter((e) => e.day && ids.has(e.mediaId) && ACTIVITY.has(e.source));
  if (!es.length) return { firstDay: null, busiestMonth: null, byYear: [] as { year: string; activity: number }[], firstHighRating: null as RecordedRating | null };
  const months = new Map<string, number>();
  const years = new Map<string, number>();
  let first = es[0].day!;
  for (const e of es) {
    if (e.day! < first) first = e.day!;
    months.set(e.day!.slice(0, 7), (months.get(e.day!.slice(0, 7)) ?? 0) + 1);
    years.set(e.day!.slice(0, 4), (years.get(e.day!.slice(0, 4)) ?? 0) + 1);
  }
  const high = recordedRatings(db, tz).find((r) => ids.has(r.mediaId) && r.rating >= 4.5) ?? null;
  return { firstDay: first, busiestMonth: [...months].sort((a, b) => b[1] - a[1])[0] ?? null, byYear: [...years].sort().map(([year, activity]) => ({ year, activity })), firstHighRating: high };
}
