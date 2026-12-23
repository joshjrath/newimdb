import { beforeEach, describe, expect, it } from "vitest";
import { freshDb } from "./helpers";
import { createMedia, updateMedia, getMediaDetail } from "@/lib/repo/media";
import { createPerson } from "@/lib/repo/people";
import { anticipationStats, getTimeline, listAnticipated, removeAnticipation, setAnticipation, skipAnticipation, type ReleaseSource } from "@/lib/repo/calendar";
import { exportAll, restoreBackup } from "@/lib/repo/backup";
import { hypeScore, relativeDay, weekOf } from "@/lib/domain/releases";
import type { TmdbRelease } from "@/lib/providers/tmdb";

beforeEach(() => {
  freshDb();
});

const rel = (id: number, title: string, popularity = 50): TmdbRelease => ({
  id,
  title,
  originalTitle: null,
  primaryDate: "2026-12-01",
  posterUrl: `https://image.tmdb.org/t/p/w342/${id}.jpg`,
  backdropUrl: null,
  overview: null,
  genreIds: [28],
  language: "en",
  popularity,
  voteAverage: 0,
  voteCount: 0,
});

function source(calls: string[]): ReleaseSource {
  return {
    discover: async ({ types, page }) => {
      calls.push(`discover ${types} ${page}`);
      if (page > 1) return { results: [], totalPages: 1 };
      return types === "4" ? { results: [rel(3, "Old Hit")], totalPages: 1 } : { results: [rel(1, "Big One"), rel(2, "Festival Darling", 10)], totalPages: 1 };
    },
    dates: async (id) => {
      calls.push(`dates ${id}`);
      if (id === 1) return { theater: "2027-01-09", limited: false, digital: "2027-02-20", physical: null, premiere: null, certification: "PG-13", imdbId: "tt0000001", tmdbVotes: 0, popularity: 250 };
      if (id === 2) return { theater: "2027-01-02", limited: true, digital: null, physical: null, premiere: "2026-09-01", certification: null };
      return { theater: "2026-11-01", limited: false, digital: "2027-01-05", physical: null, premiere: null, certification: null };
    },
    genres: async () => ({ 28: "Action" }),
    imdb: async (ids) => {
      calls.push(`imdb ${[...ids].join(",")}`);
      return new Map([["tt0000001", { rating: 8.1, votes: 1200 }]]);
    },
  };
}

describe("release calendar", () => {
  it("uses regional dates, keeps releases in range and caches the lot", async () => {
    const calls: string[] = [];
    const t = await getTimeline("US", 31, { today: "2027-01-01", src: source(calls) });
    expect(t.from).toBe("2027-01-01");
    expect(t.to).toBe("2027-01-31");
    const byId = Object.fromEntries(t.movies.map((m) => [m.tmdbId, m]));
    expect(byId[1].theater).toBe("2027-01-09");
    expect(byId[1].genres).toEqual(["Action"]);
    expect(byId[1].certification).toBe("PG-13");
    expect(byId[2].limited).toBe(true);
    // hype: the tentpole beats the festival film, and IMDb votes are kept for the sheet
    expect(byId[1].hype).toBeGreaterThan(9);
    expect(byId[2].hype).toBeLessThan(byId[1].hype);
    expect(byId[1].imdbVotes).toBe(1200);
    expect(byId[3].digital).toBe("2027-01-05"); // in cinemas earlier, digital in range
    const n = calls.length;
    await getTimeline("US", 31, { today: "2027-01-01", src: source(calls) });
    expect(calls.length).toBe(n); // cached
  });

  it("tracks wanted movies, who with, and how they turned out", async () => {
    const amy = createPerson("Amy");
    const a = createMedia({ type: "movie", metadata: { title: "Big One", year: 2027, tmdbId: 1, releaseDate: "2027-01-09" }, review: { status: "plan" } });
    const b = createMedia({ type: "movie", metadata: { title: "Missed It", year: 2026, tmdbId: 9, releaseDate: "2026-12-01" }, review: { status: "plan" } });
    const c = createMedia({ type: "movie", metadata: { title: "Seen It", year: 2026, tmdbId: 10, releaseDate: "2026-11-01" }, review: { status: "plan" } });
    setAnticipation(a.id, { plannedIn: "theater", people: [amy.id], priority: 2, note: "IMAX" });
    setAnticipation(b.id, { plannedIn: "streaming" });
    setAnticipation(c.id, { plannedIn: "theater", people: [amy.id] });
    updateMedia(c.id, { version: getMediaDetail(c.id)!.version, review: { watchedOn: "2026-11-03", watchedIn: "theater", rating: 4 } });

    const list = listAnticipated("2026-12-20");
    expect(list.map((x) => [x.title, x.state])).toEqual([
      ["Seen It", "watched"],
      ["Missed It", "out"],
      ["Big One", "upcoming"],
    ]);
    expect(list[0].daysAfter).toBe(2);
    expect(list[2].people.map((p) => p.name)).toEqual(["Amy"]);

    const s = anticipationStats("2026-12-20");
    expect(s.hitRate).toBe(50); // 1 of 2 released
    expect(s.theaterPlanned).toBe(1);
    expect(s.theaterKept).toBe(1);
    expect(s.openingWeekend).toBe(1);
    expect(s.byPerson).toEqual([{ id: amy.id, name: "Amy", wanted: 2, watched: 1 }]);

    skipAnticipation(b.id, true);
    expect(anticipationStats("2026-12-20").skipped).toBe(1);

    // the calendar shows what you've got
    const t = await getTimeline("US", 31, { today: "2027-01-01", src: source([]) });
    expect(t.mine[1]).toMatchObject({ mediaId: a.id, wanted: true, plannedIn: "theater", priority: 2 });

    // backups keep it
    const backup = exportAll();
    expect(backup.anticipation).toHaveLength(3);
    removeAnticipation(a.id);
    expect(listAnticipated("2026-12-20")).toHaveLength(2);
    await restoreBackup(backup, "replace");
    expect(listAnticipated("2026-12-20")).toHaveLength(3);
  });

  it("scores hype from 0 to 10 on a log scale", () => {
    expect(hypeScore(0)).toBe(0);
    expect(hypeScore(1)).toBeLessThan(2);
    expect(hypeScore(20)).toBeGreaterThan(4.5);
    expect(hypeScore(20)).toBeLessThan(6);
    expect(hypeScore(400)).toBe(10);
    expect(hypeScore(20, 50_000)).toBeGreaterThan(hypeScore(20));
    expect(hypeScore(1000, 1_000_000)).toBe(10);
  });

  it("formats days", () => {
    expect(relativeDay("2027-01-02", "2027-01-01")).toBe("Tomorrow");
    expect(relativeDay("2027-01-11", "2027-01-01")).toBe("in 10 days");
    expect(weekOf("2027-01-03")).toBe("2026-12-28"); // a Sunday belongs to the Monday before
  });
});

describe("statistics: cinema trips", () => {
  it("counts cinema rewatches on the timeline and splits monthly time by kind", async () => {
    const { getStats } = await import("@/lib/repo/stats");
    const { addRewatch } = await import("@/lib/repo/rewatches");
    const heat = createMedia({ type: "movie", metadata: { title: "Heat", year: 1995 }, review: { status: "completed", watchedOn: "2026-01-10", watchedIn: "theater" } });
    addRewatch(heat.id, { watchedOn: "2026-06-01", watchedIn: "theater" });
    addRewatch(heat.id, { watchedOn: "2026-07-01", watchedIn: "streaming" });
    const s = getStats();
    expect(s.theater.map((v) => [v.date, Boolean(v.rewatch)])).toEqual([
      ["2026-01-10", false],
      ["2026-06-01", true],
    ]);
    expect(s.months.every((m) => m.byType.movie + m.byType.tv + m.byType.anime === m.minutes)).toBe(true);
  });
});
