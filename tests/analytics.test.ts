import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase, setDbForTests, type DB } from "@/lib/db";
import { createMedia } from "@/lib/repo/media";
import { ledger } from "@/lib/analytics/ledger";
import { summarize, streaks, byMonth } from "@/lib/analytics/facts";
import { isCalendarDate, localDay } from "@/lib/analytics/time";
import { periodSummary } from "@/lib/repo/periods";
import { getStats } from "@/lib/repo/stats";
import { correctDate, revertCorrection } from "@/lib/repo/eco/diary";
import { setSettings, setGoal } from "@/lib/repo/eco/prefs";
import { createSpace, markSharedEpisodes } from "@/lib/repo/eco/spaces";

let db: DB;
beforeEach(() => {
  db = openDatabase(":memory:");
  setDbForTests(db);
});

const NOW = "2026-06-01T10:00:00.000Z";
function film(title: string, watchedOn: string | null, runtime: number | null = 100, extra: Record<string, unknown> = {}) {
  const m = createMedia({ type: "movie", metadata: { title, runtimeMin: runtime }, review: { status: "completed", watchedOn, ...extra } as never });
  return m.id;
}
function show(type: "tv" | "anime", title: string, n: number, runtime: number | null = null) {
  const m = createMedia({
    type,
    metadata: { title, runtimeMin: runtime },
    segments: [{ kind: "season", label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: n, episodes: Array.from({ length: n }, (_, i) => ({ number: i + 1, title: null, airDate: null, overview: null, providerRef: null })) }],
  });
  const eps = (db.prepare(`SELECT e.id FROM episode e JOIN segment s ON s.id = e.segment_id WHERE s.media_id = ? ORDER BY e.number`).all(m.id) as { id: number }[]).map((e) => e.id);
  return { id: m.id, eps };
}
const watch = (episodeId: number, at: string) =>
  db.prepare(`INSERT INTO episode_assessment (episode_id, state, watched_at, updated_at) VALUES (?, 'watched', ?, ?) ON CONFLICT(episode_id) DO UPDATE SET state = 'watched', watched_at = excluded.watched_at`).run(episodeId, at, NOW);
const rewatch = (mediaId: number, on: string, theater = false) =>
  db.prepare(`INSERT INTO watch_log (media_id, watched_on, watched_in, created_at) VALUES (?,?,?,?)`).run(mediaId, on, theater ? "theater" : null, NOW);

describe("dates and time zones", () => {
  it("validates real calendar dates", () => {
    expect(isCalendarDate("2024-02-29")).toBe(true);
    expect(isCalendarDate("2025-02-29")).toBe(false);
    expect(isCalendarDate("2026-04-31")).toBe(false);
    expect(isCalendarDate("2026-13-01")).toBe(false);
    expect(isCalendarDate("someday")).toBe(false);
  });
  it("keeps typed dates as-is and converts timestamps to the local day", () => {
    expect(localDay("2026-03-10", "Pacific/Auckland")).toBe("2026-03-10");
    expect(localDay("2026-03-10T23:30:00.000Z", "UTC")).toBe("2026-03-10");
    expect(localDay("2026-03-10T23:30:00.000Z", "Europe/Berlin")).toBe("2026-03-11");
    expect(localDay("2026-03-10T03:30:00.000Z", "America/Los_Angeles")).toBe("2026-03-09");
    expect(localDay("2026-02-30T10:00:00Z", "UTC")).toBeNull();
  });
  it("matches Intl exactly across DST changes and half-/quarter-hour zones", () => {
    const zones = ["Europe/London", "America/New_York", "Asia/Kolkata", "Asia/Kathmandu", "Australia/Lord_Howe", "Pacific/Chatham", "America/St_Johns"];
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    for (const tz of zones) {
      const ref = new Intl.DateTimeFormat("en-CA", { timeZone: tz });
      for (let i = 0; i < 3000; i++) {
        const t = Date.UTC(2024, 0, 1) + Math.floor(rnd() * 3 * 365 * 86_400_000);
        const iso = new Date(t).toISOString();
        expect([tz, iso, localDay(iso, tz)]).toEqual([tz, iso, ref.format(new Date(t))]);
      }
    }
  });
  it("the configured zone decides which day (and period) a late-night episode falls in", () => {
    const s = show("tv", "Late", 1, 45);
    watch(s.eps[0], "2025-12-31T23:30:00.000Z");
    expect(periodSummary("year", db, "2026-06-01").episodes).toBe(0);
    setSettings({ timeZone: "Europe/Berlin" });
    expect(periodSummary("year", db, "2026-06-01").episodes).toBe(1);
    expect(periodSummary("last-year", db, "2026-06-01").episodes).toBe(0);
  });
  it("rejects a time zone that doesn't exist", () => {
    expect(() => setSettings({ timeZone: "Mars/Olympus" })).toThrow(/time zone/);
  });
});

describe("period vs lifetime", () => {
  it("period figures only count records inside the range; lifetime counts everything incl. undated", () => {
    film("In", "2026-01-01");
    film("Edge", "2026-05-31");
    film("Out", "2025-12-31");
    film("Undated", null);
    const p = periodSummary("year", db, "2026-05-31");
    expect(p.movies).toBe(2);
    expect(p.undated).toBe(1);
    expect(getStats(db).moviesWatched).toBe(4);
  });
  it("boundaries are inclusive on both ends, in local days", () => {
    const s = show("anime", "B", 3, 24);
    watch(s.eps[0], "2026-01-01T00:00:00.000Z");
    watch(s.eps[1], "2026-12-31T23:59:59.000Z");
    watch(s.eps[2], "2027-01-01T00:00:00.000Z");
    const f = summarize(ledger(db, "UTC"), { from: "2026-01-01", to: "2026-12-31" });
    expect(f.episodes.anime).toBe(2);
  });
});

describe("no double counting, rewatches included", () => {
  it("rewatches add their runtime; first watch and rewatch are separate entries", () => {
    const id = film("Twice", "2026-02-01", 120);
    rewatch(id, "2026-03-01", true);
    const f = summarize(ledger(db, "UTC"), { from: "2026-01-01", to: "2026-12-31" });
    expect(f.films).toBe(1);
    expect(f.rewatches).toBe(1);
    expect(f.cinema).toBe(1);
    expect(f.time.estimatedMin).toBe(240);
    expect(getStats(db).minutesWatched.movie).toBe(240);
  });
  it("a whole-series rewatch is counted but never given an invented length", () => {
    const s = show("tv", "Series", 2, 40);
    rewatch(s.id, "2026-03-01");
    const f = summarize(ledger(db, "UTC"), null);
    expect(f.rewatches).toBe(1);
    expect(f.time.estimatedMin).toBe(0);
    expect(f.time.untimed).toBe(1);
  });
  it("shared marks don't add entries; a mark applied to your own progress counts once", () => {
    const s = show("tv", "Together", 2, 40);
    const sp = createSpace({ name: "Couch" });
    markSharedEpisodes(sp.id, s.eps, true, { alsoPersonal: false });
    expect(summarize(ledger(db, "UTC")).episodes.tv).toBe(0);
    markSharedEpisodes(sp.id, [s.eps[0]], true, { alsoPersonal: true });
    const l = ledger(db, "UTC");
    expect(summarize(l).episodes.tv).toBe(1);
    expect(l.find((e) => e.source === "episode")!.shared).toBe(true);
  });
  it("a logged watch session replaces the runtime estimate for that title and day", () => {
    const s = show("tv", "Timed", 2, 40);
    watch(s.eps[0], "2026-04-02T20:00:00.000Z");
    watch(s.eps[1], "2026-04-02T20:45:00.000Z");
    db.prepare(`INSERT INTO activity_session (uid, media_id, kind, started_at, ended_at, duration_min, created_at, updated_at) VALUES ('u1', ?, 'watch', '2026-04-02T20:00:00.000Z', '2026-04-02T21:30:00.000Z', 90, ?, ?)`).run(s.id, NOW, NOW);
    const f = summarize(ledger(db, "UTC"));
    expect(f.episodes.tv).toBe(2);
    expect(f.time.recordedMin).toBe(90);
    expect(f.time.estimatedMin).toBe(0);
  });
  it("a running timer and shared-only sessions aren't personal time", () => {
    const g = createMedia({ type: "game", metadata: { title: "G" } });
    db.prepare(`INSERT INTO activity_session (uid, media_id, kind, started_at, duration_min, source, created_at, updated_at) VALUES ('t', ?, 'play', ?, NULL, 'timer', ?, ?)`).run(g.id, NOW, NOW, NOW);
    db.prepare(`INSERT INTO activity_session (uid, media_id, kind, started_at, duration_min, also_personal, created_at, updated_at) VALUES ('s', ?, 'play', ?, 60, 0, ?, ?)`).run(g.id, NOW, NOW, NOW);
    expect(summarize(ledger(db, "UTC")).time.recordedMin).toBe(0);
  });
  it("games and books never get estimated time", () => {
    const g = createMedia({ type: "game", metadata: { title: "G", runtimeMin: 600 } });
    db.prepare(`INSERT INTO run (uid, media_id, number, finished_on, outcome, created_at, updated_at) VALUES ('r', ?, 1, '2026-01-05', 'finished', ?, ?)`).run(g.id, NOW, NOW);
    const f = summarize(ledger(db, "UTC"));
    expect(f.gamesFinished).toBe(1);
    expect(f.time.estimatedMin).toBe(0);
  });
});

describe("corrected and invalid dates", () => {
  it("a corrected date moves the entry to its new period, and reverting moves it back", () => {
    const id = film("Moved", "2026-01-10");
    expect(periodSummary("year", db, "2026-06-01").movies).toBe(1);
    correctDate("film", id, "2025-12-20");
    expect(periodSummary("year", db, "2026-06-01").movies).toBe(0);
    expect(periodSummary("last-year", db, "2026-06-01").movies).toBe(1);
    expect(ledger(db).find((e) => e.mediaId === id)!.corrected).toBe(true);
    const edit = db.prepare(`SELECT id FROM activity_edit`).get() as { id: number };
    revertCorrection(edit.id);
    expect(periodSummary("year", db, "2026-06-01").movies).toBe(1);
  });
  it("an impossible stored date is undated (never guessed) and reported for fixing", () => {
    const id = film("Bad", "2026-01-01");
    db.prepare(`UPDATE review SET watched_on = '2026-02-30' WHERE media_id = ?`).run(id);
    const f = summarize(ledger(db, "UTC"), { from: "2026-01-01", to: "2026-12-31" });
    expect(f.films).toBe(0);
    expect(f.invalidDates).toEqual([{ key: `film:${id}`, title: "Bad", value: "2026-02-30" }]);
    expect(summarize(ledger(db, "UTC")).films).toBe(1);
  });
});

describe("streaks, months, goals", () => {
  it("streaks use local days and today/yesterday", () => {
    const s = show("tv", "S", 4, 40);
    ["2026-05-28", "2026-05-29", "2026-05-30", "2026-05-31"].forEach((d, i) => watch(s.eps[i], `${d}T12:00:00.000Z`));
    expect(streaks(ledger(db, "UTC"), "2026-06-01")).toMatchObject({ longest: 4, current: 4 });
    expect(streaks(ledger(db, "UTC"), "2026-06-03").current).toBe(0);
  });
  it("monthly series has every month and separates recorded from estimated", () => {
    film("F", "2026-03-05", 100);
    const m = byMonth(ledger(db, "UTC"), { from: "2026-01-01", to: "2026-04-30" });
    expect(m.map((x) => x.month)).toEqual(["2026-01", "2026-02", "2026-03", "2026-04"]);
    expect(m[2]).toMatchObject({ films: 1, estimatedMin: 100, recordedMin: 0 });
  });
  it("goal 'titles finished' never uses an edit timestamp as a completion date", () => {
    createMedia({ type: "tv", metadata: { title: "No dates" }, review: { status: "completed" } as never });
    const goals = setGoal({ metric: "titles", period: "year", periodKey: "2027", target: 10 });
    expect(goals[0].current).toBe(0);
    const feb = setGoal({ metric: "episodes", period: "month", periodKey: "2026-02", target: 5 });
    expect(feb.find((g) => g.metric === "episodes")!.current).toBe(0);
  });
});
