import type { MediaType } from "../domain/types";
import { addDays, inRange, type DayRange } from "./time";
import type { LedgerEntry } from "./ledger";

/**
 * Summaries over the ledger. One definition of every number, shared by all pages.
 *
 *  - Period figures only include entries whose (local) day is inside the range. Undated entries
 *    count towards lifetime only, and the period says how many undated entries exist.
 *  - Counts stay in their own units: films, episodes, chapters, issues, volumes, games, books.
 *    They are never added together. Time is split into recorded and estimated.
 */

const ZERO_TYPES = (): Record<MediaType, number> => ({ movie: 0, tv: 0, anime: 0, game: 0, book: 0, manga: 0, comic: 0 });

export interface Facts {
  range: DayRange | null;
  films: number;
  /** Films you watched in a cinema (first watches and rewatches). */
  cinema: number;
  rewatches: number;
  /** Rewatches of films only (the others are in `rewatches`). */
  filmRewatches: number;
  episodes: Record<"tv" | "anime", number>;
  chapters: number;
  issues: number;
  volumes: number;
  pages: number;
  gamesFinished: number;
  booksFinished: number;
  abandoned: number;
  sessions: number;
  time: {
    recordedMin: number;
    estimatedMin: number;
    byType: Record<MediaType, { recordedMin: number; estimatedMin: number }>;
    /** Entries whose length isn't known (e.g. a rewatch of a whole series): counted, not timed. */
    untimed: number;
    /** Records with no knowable length at all (see timeSplit's "unknown"). */
    unknown: number;
  };
  activeDays: number;
  /** Lifetime only: entries with no valid date. For a period: how many exist outside any range. */
  undated: number;
  /** Stored dates that aren't real calendar dates (shown so they can be corrected). */
  invalidDates: { key: string; title: string; value: string }[];
  titles: number;
}

const FINISHED = new Set(["finished", "main_story", "full"]);

export function summarize(entries: LedgerEntry[], range: DayRange | null = null): Facts {
  const byType: Facts["time"]["byType"] = Object.fromEntries(Object.keys(ZERO_TYPES()).map((k) => [k, { recordedMin: 0, estimatedMin: 0 }])) as Facts["time"]["byType"];
  const f: Facts = {
    range, films: 0, cinema: 0, rewatches: 0, filmRewatches: 0, episodes: { tv: 0, anime: 0 }, chapters: 0, issues: 0, volumes: 0, pages: 0,
    gamesFinished: 0, booksFinished: 0, abandoned: 0, sessions: 0, time: { recordedMin: 0, estimatedMin: 0, byType, untimed: 0, unknown: 0 },
    activeDays: 0, undated: 0, invalidDates: [], titles: 0,
  };
  const days = new Set<string>();
  const titles = new Set<number>();
  for (const e of entries) {
    if (e.invalidDate) f.invalidDates.push({ key: e.key, title: e.title, value: e.invalidDate });
    if (e.day == null) {
      f.undated++;
      if (range) continue;
    } else if (!inRange(e.day, range)) continue;
    if (e.day) days.add(e.day);
    titles.add(e.mediaId);
    switch (e.source) {
      case "film": f.films++; if (e.theater) f.cinema++; break;
      case "rewatch": f.rewatches++; if (e.type === "movie") { f.filmRewatches++; if (e.theater) f.cinema++; } break;
      case "episode": if (e.type === "tv" || e.type === "anime") f.episodes[e.type]++; break;
      case "unit":
        if (e.unitKind === "issue") f.issues++;
        else if (e.unitKind === "volume" || e.unitKind === "collected") f.volumes++;
        else f.chapters++;
        break;
      case "session": f.sessions++; f.pages += e.pages ?? 0; break;
      case "finish":
        if (e.outcome === "abandoned") f.abandoned++;
        else if (FINISHED.has(e.outcome ?? "")) { if (e.type === "game") f.gamesFinished++; else if (e.type === "book") f.booksFinished++; }
        break;
    }
    if (e.lengthUnknown) f.time.untimed++;
    f.time.recordedMin += e.recordedMin;
    f.time.estimatedMin += e.estimatedMin;
    byType[e.type].recordedMin += e.recordedMin;
    byType[e.type].estimatedMin += e.estimatedMin;
  }
  f.activeDays = days.size;
  f.titles = titles.size;
  // Totals come from the one definition of time, so every page agrees to the minute.
  const split = timeSplit(entries, range);
  f.time.recordedMin = split.recordedMin;
  f.time.estimatedMin = split.estimatedMin;
  f.time.unknown = split.unknown;
  return f;
}

/** Entries per local day (heatmaps, streaks). Undated entries are left out. */
export function byDay(entries: LedgerEntry[], range: DayRange | null = null) {
  const m = new Map<string, { entries: number; minutes: number; byType: Record<MediaType, number> }>();
  for (const e of entries) {
    if (!e.day || !inRange(e.day, range)) continue;
    const d = m.get(e.day) ?? { entries: 0, minutes: 0, byType: ZERO_TYPES() };
    d.entries++;
    d.minutes += e.recordedMin + e.estimatedMin;
    d.byType[e.type]++;
    m.set(e.day, d);
  }
  return m;
}

/** Monthly series (YYYY-MM), every month in the range present even when empty. */
export function byMonth(entries: LedgerEntry[], range: DayRange) {
  const out = new Map<string, { month: string; recordedMin: number; estimatedMin: number; films: number; episodes: number; units: number; byType: Record<MediaType, number> }>();
  for (let k = range.from.slice(0, 7); k <= range.to.slice(0, 7); ) {
    out.set(k, { month: k, recordedMin: 0, estimatedMin: 0, films: 0, episodes: 0, units: 0, byType: ZERO_TYPES() });
    const [y, mo] = k.split("-").map(Number);
    k = mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, "0")}`;
  }
  for (const e of entries) {
    if (!e.day || !inRange(e.day, range)) continue;
    const b = out.get(e.day.slice(0, 7));
    if (!b) continue;
    b.recordedMin += e.recordedMin;
    b.estimatedMin += e.estimatedMin;
    b.byType[e.type] += e.recordedMin + e.estimatedMin;
    if (e.source === "film" || (e.source === "rewatch" && e.type === "movie")) b.films++;
    else if (e.source === "episode") b.episodes++;
    else if (e.source === "unit") b.units++;
  }
  return [...out.values()];
}

/** Longest and current streak of consecutive active days (local days). */
export function streaks(entries: LedgerEntry[], today: string) {
  const days = [...new Set(entries.map((e) => e.day).filter((d): d is string => !!d && d <= today))].sort();
  let longest = 0, longestEnd: string | null = null, run = 0, prev: string | null = null;
  for (const d of days) {
    run = prev && addDays(prev, 1) === d ? run + 1 : 1;
    if (run > longest) [longest, longestEnd] = [run, d];
    prev = d;
  }
  const set = new Set(days);
  let current = 0;
  let d = set.has(today) ? today : addDays(today, -1);
  while (set.has(d)) {
    current++;
    d = addDays(d, -1);
  }
  return { longest, longestEnd, current };
}

/** "12 h 30 m (estimated)" style helper for honest labels. */
export function timeLabel(t: { recordedMin: number; estimatedMin: number }) {
  return { recorded: t.recordedMin, estimated: t.estimatedMin, hasBoth: t.recordedMin > 0 && t.estimatedMin > 0 };
}

// ---- one definition of "time" (Sprint 04) --------------------------------------------------

/**
 * The four kinds of time, defined once and used by Home, Insights, DNA, Wrapped and the Assistant:
 *
 *   recorded  minutes you timed or entered (sessions). Exact.
 *   estimated screen runtime for films/episodes you watched without a session (title runtime,
 *             else a typical length). Never for games, books, manga or comics.
 *   planned   minutes on your calendar still to come (plan_event not done, day ≥ today, in range).
 *             Future intent, never added to what you did.
 *   unknown   how many records have no knowable length (reading/play without a session, a
 *             whole-series rewatch, a finish): counted, never turned into minutes.
 *
 * The four are never summed into one "total". `doneMin` is recorded + estimated for places that
 * need a single measure of past activity (e.g. ranking years), and is always labelled as such.
 */
export interface TimeSplit {
  recordedMin: number;
  estimatedMin: number;
  plannedMin: number;
  /** Plans still to come that have no duration. */
  plannedUntimed: number;
  unknown: number;
  /** recorded + estimated (past activity only; label it "recorded + estimated"). */
  doneMin: number;
}

/** Does this record have a knowable length? (No minutes recorded or estimated.) */
export const lengthUnknown = (e: LedgerEntry) => e.recordedMin === 0 && e.estimatedMin === 0 && e.source !== "finish";

export function timeSplit(entries: LedgerEntry[], range: DayRange | null = null, plans?: { today: string; rows: { startsOn: string; durationMin: number | null; done: boolean }[] }): TimeSplit {
  let rec = 0, est = 0, unknown = 0;
  for (const e of entries) {
    if (range && (e.day == null || !inRange(e.day, range))) continue;
    rec += e.recordedMin;
    est += e.estimatedMin;
    if (lengthUnknown(e)) unknown++;
  }
  let plannedMin = 0, plannedUntimed = 0;
  for (const p of plans?.rows ?? []) {
    if (p.done || p.startsOn < plans!.today || (range && !inRange(p.startsOn, range))) continue;
    if (p.durationMin && p.durationMin > 0) plannedMin += p.durationMin;
    else plannedUntimed++;
  }
  const recordedMin = Math.round(rec), estimatedMin = Math.round(est);
  return { recordedMin, estimatedMin, plannedMin, plannedUntimed, unknown, doneMin: recordedMin + estimatedMin };
}
