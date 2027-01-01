import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase, setDbForTests, getDb } from "@/lib/db";
import { createMedia, getMediaDetail, setAssessment } from "@/lib/repo/media";
import { periodRange, periodSummary } from "@/lib/repo/periods";

describe("Insights periods", () => {
  beforeEach(() => {
    setDbForTests(openDatabase(":memory:"));
    createMedia({ type: "movie", metadata: { title: "Recent Film", runtimeMin: 100 }, review: { rating: 4, watchedOn: "2026-12-20", status: "completed", watchedIn: "theater" } });
    createMedia({ type: "movie", metadata: { title: "Old Film" }, review: { rating: 5, watchedOn: "2025-03-01", status: "completed" } });
    const show = createMedia({
      type: "tv",
      metadata: { title: "A Show", runtimeMin: 30 },
      segments: [{ kind: "season", label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: 2, episodes: [1, 2].map((n) => ({ number: n, title: null, airDate: "2020-01-01", overview: null, providerRef: null })) }],
    });
    const eps = getMediaDetail(show.id)!.segments[0].episodes;
    setAssessment(show.id, eps[0].id, { state: "watched" });
    setAssessment(show.id, eps[1].id, { state: "watched" });
    getDb().prepare(`UPDATE episode_assessment SET watched_at = '2026-12-28T20:00:00.000Z'`).run();
  });

  it("ranges are inclusive calendar periods", () => {
    expect(periodRange("30d", "2027-01-01")).toMatchObject({ from: "2026-12-03", to: "2027-01-01" });
    expect(periodRange("last-year", "2027-01-01")).toMatchObject({ from: "2026-01-01", to: "2026-12-31" });
  });

  it("counts only what happened in the period, from real dates", () => {
    const s = periodSummary("30d", getDb(), "2027-01-01");
    expect(s).toMatchObject({ movies: 1, theater: 1, episodes: 2, titles: 2, activeDays: 2 });
    expect(s.minutes).toBe(100 + 2 * 30);
    expect(s.topShow?.title).toBe("A Show");
    expect(s.busiestDay).toEqual({ date: "2026-12-28", episodes: 2 });
    const all = periodSummary("all", getDb(), "2027-01-01");
    expect(all.movies).toBe(2);
    expect(all.best[0].title).toBe("Old Film");
    expect(periodSummary("year", getDb(), "2027-01-01").movies).toBe(0);
  });
});
