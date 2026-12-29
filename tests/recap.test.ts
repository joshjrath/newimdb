import { beforeEach, describe, expect, it } from "vitest";
import { freshDb } from "./helpers";
import { createMedia, getMediaDetail, setAssessment } from "@/lib/repo/media";
import { getRecap, namesLaterSeason } from "@/lib/repo/recap";

beforeEach(() => {
  freshDb();
});

const season = (n: number, count: number, firstAir: string | null, overview = true) => ({
  kind: "season" as const,
  label: `Season ${n}`,
  seasonNumber: n,
  courNumber: null,
  episodeCount: count,
  episodes: Array.from({ length: count }, (_, i) => ({
    number: i + 1,
    title: `S${n} episode ${i + 1}`,
    airDate: firstAir ? new Date(Date.parse(firstAir) + i * 7 * 86_400_000).toISOString().slice(0, 10) : null,
    overview: overview ? `What happens in S${n}E${i + 1}.` : null,
    providerRef: null,
  })),
});

function watchUpTo(id: number, season: number, episode: number) {
  for (const s of getMediaDetail(id)!.segments)
    for (const e of s.episodes) if (s.seasonNumber! < season || (s.seasonNumber === season && e.number <= episode)) setAssessment(id, e.id, { rating: 4 });
}

type Call = { q: string; before: string };
const fakeSearch = (calls: Call[], results: { title: string; publishedAt: string }[]) => async (q: string, before: string) => {
  calls.push({ q, before });
  return { items: results.map((r, i) => ({ id: { videoId: `${q.length}-${i}-${r.title}` }, snippet: { title: r.title, channelTitle: "Recaps", publishedAt: `${r.publishedAt}T10:00:00Z`, thumbnails: {} } })) };
};

describe("catch me up", () => {
  it("Hannibal: stopped partway through season 3, recaps only what you saw, nothing uploaded after the next episode aired", async () => {
    const m = createMedia({ type: "tv", metadata: { title: "Hannibal" }, segments: [season(1, 13, "2013-04-04"), season(2, 13, "2014-02-28"), season(3, 13, "2015-06-04")] });
    watchUpTo(m.id, 3, 2);
    const calls: Call[] = [];
    const r = (await getRecap(m.id, {
      today: "2026-12-29",
      search: fakeSearch(calls, [
        { title: "Hannibal Season 2 Recap", publishedAt: "2015-05-30" },
        { title: "Hannibal Season 3 FULL recap", publishedAt: "2015-05-01" }, // names a later season? no: 3 is the season you're on
        { title: "Hannibal Season 4 news", publishedAt: "2015-06-01" }, // a later season: dropped
        { title: "Hannibal finale explained", publishedAt: "2015-09-01" }, // after S3E3 aired: dropped
      ]),
    }))!;
    expect(r.lastWatched).toMatchObject({ code: "S3E2" });
    expect(r.next).toMatchObject({ code: "S3E3", airDate: "2015-06-18", aired: true });
    // the story is exactly the 28 episodes you watched
    expect(r.story.map((s) => [s.label, s.episodes.length, s.complete])).toEqual([["Season 1", 13, true], ["Season 2", 13, true], ["Season 3", 2, false]]);
    expect(r.withSummary).toBe(28);
    expect(JSON.stringify(r.story)).not.toContain("S3E3");
    // every search was cut at the day S3E3 aired
    expect(calls.length).toBeGreaterThan(0);
    expect(new Set(calls.map((c) => c.before))).toEqual(new Set(["2015-06-18"]));
    expect(calls[0].q).toBe("Hannibal season 3 episode 2 recap");
    expect(calls.map((c) => c.q)).toContain("Hannibal seasons 1-2 recap");
    const titles = r.videos.map((v) => v.title);
    expect(titles).not.toContain("Hannibal Season 4 news");
    expect(titles).not.toContain("Hannibal finale explained");
    expect(titles).toContain("Hannibal Season 2 Recap");
    expect(r.cutoff).toBe("2015-06-18");
  });

  it("a new season you haven't started: recaps the seasons before it, cut at its premiere", async () => {
    const m = createMedia({ type: "anime", metadata: { title: "Frontier Saga" }, segments: [season(1, 3, "2021-01-01", false), season(2, 3, "2022-01-01", false), season(3, 3, "2026-10-01", false)] });
    watchUpTo(m.id, 2, 3);
    const calls: Call[] = [];
    const r = (await getRecap(m.id, { today: "2026-12-29", search: fakeSearch(calls, [{ title: "Frontier Saga season 3 episode 1 reaction", publishedAt: "2026-09-01" }]) }))!;
    expect(r.next).toMatchObject({ code: "S3E1" });
    expect(calls.every((c) => c.before === "2026-10-01")).toBe(true);
    expect(calls.map((c) => c.q)).toEqual(["Frontier Saga season 2 recap", "Frontier Saga seasons 1-2 recap"]);
    expect(r.videos).toEqual([]); // the one result names season 3
    expect(r.withSummary).toBe(0);
  });

  it("won't search when it can't tell when the next episode came out", async () => {
    const m = createMedia({ type: "tv", metadata: { title: "Undated" }, segments: [season(1, 2, null)] });
    watchUpTo(m.id, 1, 1);
    const calls: Call[] = [];
    const r = (await getRecap(m.id, { today: "2026-12-29", search: fakeSearch(calls, []) }))!;
    expect(r.videoStatus).toBe("no-date");
    expect(calls).toEqual([]);
  });

  it("caught up, next season only announced: today is the line", async () => {
    const m = createMedia({ type: "tv", metadata: { title: "Tires" }, segments: [season(1, 2, "2024-05-01"), { ...season(2, 1, null), episodes: [{ number: 1, title: "Episode #2.1", airDate: "TBA", overview: null, providerRef: null }] }] });
    watchUpTo(m.id, 1, 2);
    const calls: Call[] = [];
    await getRecap(m.id, { today: "2026-12-29", search: fakeSearch(calls, []) });
    expect(calls.every((c) => c.before === "2026-12-29")).toBe(true);
  });

  it("nothing watched, nothing to recap; no key, no videos", async () => {
    const m = createMedia({ type: "tv", metadata: { title: "Fresh" }, segments: [season(1, 2, "2024-05-01")] });
    expect((await getRecap(m.id))!.videoStatus).toBe("nothing-watched");
    watchUpTo(m.id, 1, 1);
    delete process.env.YOUTUBE_API_KEY;
    expect((await getRecap(m.id))!.videoStatus).toBe("no-key");
  });

  it("spots titles about later seasons", () => {
    expect(namesLaterSeason("Attack Season 4 Part 2 explained", 3)).toBe(true);
    expect(namesLaterSeason("S4E1 reaction", 3)).toBe(true);
    expect(namesLaterSeason("The fourth season trailer", 3)).toBe(true);
    expect(namesLaterSeason("Season 1-3 recap", 3)).toBe(false);
    expect(namesLaterSeason("Seasons 1-4 recap", 3)).toBe(true);
    expect(namesLaterSeason("Seasons 1 to 3 recap", 3)).toBe(false);
    expect(namesLaterSeason("Everything before season 4", 3)).toBe(true); // safer to drop
  });
});
