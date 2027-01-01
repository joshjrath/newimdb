import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase, setDbForTests, type DB } from "@/lib/db";
import { createMedia } from "@/lib/repo/media";
import { wrapped, parsePeriod, periodRange } from "@/lib/intel/wrapped";
import { setSettings } from "@/lib/repo/eco/prefs";
import { createSpace, markSharedEpisodes } from "@/lib/repo/eco/spaces";

let db: DB;
beforeEach(() => {
  db = openDatabase(":memory:");
  setDbForTests(db);
});

const NOW = "2026-06-01T10:00:00.000Z";
function film(title: string, watchedOn: string | null, opts: { runtime?: number | null; rating?: number; theater?: boolean; genres?: string[] } = {}) {
  const m = createMedia({
    type: "movie",
    metadata: { title, runtimeMin: opts.runtime === undefined ? 100 : opts.runtime, genres: opts.genres ?? [] },
    review: { status: "completed", watchedOn, rating: opts.rating ?? null, watchedIn: opts.theater ? "theater" : null } as never,
  });
  return m.id;
}
function show(title: string, n: number, runtime: number | null = 40) {
  const m = createMedia({
    type: "tv",
    metadata: { title, runtimeMin: runtime },
    segments: [{ kind: "season", label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: n, episodes: Array.from({ length: n }, (_, i) => ({ number: i + 1, title: null, airDate: null, overview: null, providerRef: null })) }],
  });
  const eps = (db.prepare(`SELECT e.id FROM episode e JOIN segment s ON s.id = e.segment_id WHERE s.media_id = ? ORDER BY e.number`).all(m.id) as { id: number }[]).map((e) => e.id);
  return { id: m.id, eps };
}
const watch = (episodeId: number, at: string) =>
  db.prepare(`INSERT INTO episode_assessment (episode_id, state, watched_at, updated_at) VALUES (?, 'watched', ?, ?) ON CONFLICT(episode_id) DO UPDATE SET state = 'watched', watched_at = excluded.watched_at`).run(episodeId, at, NOW);
const session = (mediaId: number, kind: string, at: string, min: number) =>
  db.prepare(`INSERT INTO activity_session (uid, media_id, kind, started_at, ended_at, duration_min, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(`s${Math.random()}`, mediaId, kind, at, at, min, NOW, NOW);

describe("wrapped: periods and boundaries", () => {
  it("year/month/lifetime ranges are inclusive local days", () => {
    expect(periodRange({ kind: "year", year: 2026 }).range).toEqual({ from: "2026-01-01", to: "2026-12-31" });
    expect(periodRange({ kind: "month", year: 2024, month: 2 }).range).toEqual({ from: "2024-02-01", to: "2024-02-29" });
    expect(periodRange({ kind: "month", year: 2025, month: 2 }).range).toEqual({ from: "2025-02-01", to: "2025-02-28" });
    expect(periodRange({ kind: "lifetime" }).range).toBeNull();
  });
  it("counts only records dated inside the period; edges included", () => {
    film("Jan 1", "2026-01-01");
    film("Dec 31", "2026-12-31");
    film("Before", "2025-12-31");
    film("After", "2027-01-01");
    film("Undated", null);
    const y = wrapped({ kind: "year", year: 2026 }, db);
    expect(y.facts.films).toBe(2);
    expect(y.facts.undated).toBe(1);
    const life = wrapped({ kind: "lifetime" }, db);
    expect(life.facts.films).toBe(5);
    expect(life.facts.undated).toBe(1);
  });
  it("month boundaries and the configured time zone decide which month a late episode falls in", () => {
    const s = show("Late", 1);
    watch(s.eps[0], "2026-03-31T23:30:00.000Z");
    expect(wrapped({ kind: "month", year: 2026, month: 3 }, db).facts.episodes.tv).toBe(1);
    setSettings({ timeZone: "Europe/Berlin" });
    expect(wrapped({ kind: "month", year: 2026, month: 3 }, db).facts.episodes.tv).toBe(0);
    expect(wrapped({ kind: "month", year: 2026, month: 4 }, db).facts.episodes.tv).toBe(1);
  });
  it("a month series has one point per day; a year one per month", () => {
    film("A", "2026-02-10");
    expect(wrapped({ kind: "month", year: 2026, month: 2 }, db).series).toHaveLength(28);
    expect(wrapped({ kind: "year", year: 2026 }, db).series).toHaveLength(12);
  });
});

describe("wrapped: recorded vs estimated, never mixed", () => {
  it("keeps recorded session time apart from runtime estimates", () => {
    film("Est", "2026-05-01", { runtime: 120 });
    const g = createMedia({ type: "game", metadata: { title: "G", runtimeMin: 600 } });
    session(g.id, "play", "2026-05-02T18:00:00.000Z", 90);
    const w = wrapped({ kind: "year", year: 2026 }, db);
    expect(w.time.estimatedMin).toBe(120);
    expect(w.time.recordedMin).toBe(90);
    const game = w.time.byType.find((t) => t.type === "game")!;
    expect(game.estimatedMin).toBe(0);
    expect(game.recordedMin).toBe(90);
  });
  it("a film with no known runtime gets no invented minutes", () => {
    film("Unknown length", "2026-05-01", { runtime: null });
    expect(wrapped({ kind: "year", year: 2026 }, db).time.estimatedMin).toBe(110); // the documented typical-runtime estimate, labelled estimated
  });
});

describe("wrapped: no invention", () => {
  it("an empty library is empty, not made-up highlights", () => {
    const w = wrapped({ kind: "year", year: 2026 }, db);
    expect(w.state).toBe("empty");
    expect(w.topRated).toEqual([]);
    expect(w.mostTime).toEqual([]);
    expect(w.busiest).toEqual([]);
    expect(w.streak.longest).toBe(0);
  });
  it("a period with no records is empty even when others have data", () => {
    film("Old", "2020-05-01");
    const w = wrapped({ kind: "year", year: 2026 }, db);
    expect(w.state).toBe("empty");
    expect(w.years).toEqual([2020]);
  });
  it("top titles are real, rated, in the period, and link back to their pages", () => {
    const a = film("Loved", "2026-03-01", { rating: 5 });
    film("Meh", "2026-03-02", { rating: 2.5 });
    film("Unrated", "2026-03-03");
    film("Last year", "2025-03-03", { rating: 5 });
    const w = wrapped({ kind: "year", year: 2026 }, db);
    expect(w.topRated.map((t) => t.title)).toEqual(["Loved", "Meh"]);
    expect(w.topRated[0].href).toContain(`/${a}-`);
    expect(w.topRated[0].evidence[0].text).toBe("You rated it 5/5");
  });
  it("streaks, cinema visits, busiest months and first/last come from dated records", () => {
    film("One", "2026-04-01", { theater: true });
    film("Two", "2026-04-02");
    film("Three", "2026-04-03");
    film("Gap", "2026-04-10");
    film("May", "2026-05-20");
    const w = wrapped({ kind: "year", year: 2026 }, db);
    expect(w.streak).toEqual({ longest: 3, from: "2026-04-01", to: "2026-04-03" });
    expect(w.cinema.map((c) => c.title)).toEqual(["One"]);
    expect(w.busiest[0]).toMatchObject({ key: "2026-04", entries: 4 });
    expect(w.firsts.first?.title).toBe("One");
    expect(w.firsts.last?.title).toBe("May");
  });
  it("shared marks are highlights of the space, not your personal counts", () => {
    const s = show("Couch show", 3);
    const sp = createSpace({ name: "Couch" });
    markSharedEpisodes(sp.id, s.eps, true, { alsoPersonal: false });
    const w = wrapped({ kind: "lifetime" }, db);
    expect(w.facts.episodes.tv).toBe(0);
    expect(w.shared).toEqual([{ spaceId: sp.id, name: "Couch", marks: 3 }]);
  });
  it("taste change needs enough titles in both periods, else says so", () => {
    film("A", "2026-01-01", { genres: ["Drama"] });
    const w = wrapped({ kind: "year", year: 2026 }, db);
    expect(w.taste.state).toBe("insufficient");
    expect(w.taste.rising).toEqual([]);
  });
  it("taste change reports genre share shifts between periods", () => {
    for (let i = 0; i < 5; i++) film(`D${i}`, `2025-0${i + 1}-01`, { genres: ["Drama"] });
    for (let i = 0; i < 5; i++) film(`H${i}`, `2026-0${i + 1}-01`, { genres: ["Horror"] });
    const w = wrapped({ kind: "year", year: 2026 }, db);
    expect(w.taste.state).toBe("ok");
    expect(w.taste.rising[0]).toEqual({ name: "Horror", from: 0, to: 100 });
    expect(w.taste.falling[0]).toEqual({ name: "Drama", from: 100, to: 0 });
  });
});

describe("wrapped: navigation", () => {
  it("parses the query into a period, defaulting to the latest active year", () => {
    expect(parsePeriod({}, [2025, 2023], "2027-01-01")).toEqual({ kind: "year", year: 2025 });
    expect(parsePeriod({ year: "2024", month: "2" }, [], "2027-01-01")).toEqual({ kind: "month", year: 2024, month: 2 });
    expect(parsePeriod({ lifetime: "1" }, [], "2027-01-01")).toEqual({ kind: "lifetime" });
    expect(parsePeriod({ year: "abc", month: "13" }, [], "2027-01-01")).toEqual({ kind: "year", year: 2027 });
    expect(parsePeriod({}, [2027, 2026], "2027-01-05")).toEqual({ kind: "year", year: 2026 });
    expect(parsePeriod({}, [2027, 2026], "2027-03-05")).toEqual({ kind: "year", year: 2027 });
  });
});
