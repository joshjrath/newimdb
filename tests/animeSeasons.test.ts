import { beforeEach, describe, expect, it } from "vitest";
import { freshDb } from "./helpers";
import { getDb } from "@/lib/db";
import { createMedia } from "@/lib/repo/media";
import { addSeasonAnime, getAnimeSeason, type SeasonSource } from "@/lib/repo/animeSeasons";
import { baseTitle, courLabelOf, seasonFor, shiftSeason } from "@/lib/domain/animeSeasons";
import type { AniRelation, SeasonAnime } from "@/lib/providers/anime";

beforeEach(() => {
  freshDb();
});

const show = (id: number, idMal: number, title: string, relations: AniRelation[] = [], extra: Partial<SeasonAnime> = {}): SeasonAnime => ({
  id,
  idMal,
  title,
  romaji: null,
  native: null,
  coverUrl: null,
  color: null,
  bannerUrl: null,
  format: "TV",
  episodes: 12,
  duration: 24,
  status: "RELEASING",
  startDate: "2027-01-08",
  endDate: null,
  averageScore: 80,
  popularity: 1000 - id,
  favourites: 0,
  genres: ["Action"],
  studios: ["MAPPA"],
  source: "MANGA",
  description: null,
  nextEpisode: null,
  relations,
  siteUrl: null,
  ...extra,
});
const pre = (id: number, idMal: number | null, title = ""): AniRelation => ({ type: "PREQUEL", id, idMal, format: "TV", title });

function source(calls: string[] = []): SeasonSource {
  return {
    season: async () => {
      calls.push("season");
      return [
        show(1, 101, "Brand New Show"),
        // S3 of a show you have as one entry (its first season is MAL 201, AniList 21)
        show(2, 203, "Sorcery Fight Season 3", [pre(22, 202, "Sorcery Fight Season 2")]),
        show(3, 301, "Still Airing"), // you're watching this exact entry
        show(4, 402, "Dropped Thing Part 2", [pre(41, 401)]),
        show(5, 501, "Cour In Series"), // already a cour inside a series you have
      ];
    },
    relations: async (ids) => {
      calls.push(`relations ${ids.join(",")}`);
      return new Map(ids.map((id) => [id, id === 22 ? { idMal: 202, relations: [pre(21, 201)] } : { idMal: null, relations: [] }]));
    },
    malScores: async () => new Map([[101, { score: 8.12, members: 50_000, scoredBy: 10_000 }]]),
  };
}

describe("anime seasons", () => {
  it("names seasons and reads cour labels", () => {
    expect(seasonFor(new Date("2026-12-27T00:00:00Z"))).toEqual({ season: "FALL", year: 2026 });
    expect(shiftSeason({ season: "FALL", year: 2026 }, 1)).toEqual({ season: "WINTER", year: 2027 });
    expect(shiftSeason({ season: "WINTER", year: 2027 }, -1)).toEqual({ season: "FALL", year: 2026 });
    expect(courLabelOf("Sorcery Fight 2nd Season")).toBe("Season 2");
    expect(courLabelOf("Dropped Thing Part 2")).toBe("Part 2");
    expect(baseTitle("Sorcery Fight Season 3")).toBe("sorcery fight");
  });

  it("matches each cour to your list: continue, new cour, dropped, seen, new", async () => {
    const db = getDb();
    createMedia({ type: "anime", metadata: { title: "Sorcery Fight", year: 2020, malId: 201 }, review: { status: "completed" } });
    createMedia({ type: "anime", metadata: { title: "Still Airing", year: 2027, malId: 301 }, review: { status: "watching" } });
    createMedia({ type: "anime", metadata: { title: "Dropped Thing", year: 2025, malId: 401 }, review: { status: "dropped" } });
    const host = createMedia({
      type: "anime",
      metadata: { title: "Big Series", year: 2020 },
      review: { status: "watching" },
      segments: [{ kind: "season", label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: 2, provider: "jikan", providerRef: "501" }],
    }).id;
    const ep = db.prepare(`SELECT e.id FROM episode e JOIN segment s ON s.id = e.segment_id WHERE s.media_id = ? ORDER BY e.number`).all(host) as { id: number }[];
    db.prepare(`INSERT INTO episode_assessment (episode_id, state, updated_at) VALUES (?, 'watched', '2027-01-01'), (?, 'watched', '2027-01-01')`).run(ep[0].id, ep[1].id);

    const calls: string[] = [];
    const v = await getAnimeSeason({ season: "WINTER", year: 2027 }, { src: source(calls), now: new Date("2027-01-15T00:00:00Z") });
    const by = Object.fromEntries(v.entries.map((e) => [e.id, e]));
    expect(by[1].state).toBe("new");
    expect(by[1].malScore).toBe(8.12);
    expect(by[2].state).toBe("sequel");
    expect(by[2].mine?.title).toBe("Sorcery Fight");
    expect(by[2].courLabel).toBe("Season 3");
    expect(by[3].state).toBe("continue");
    expect(by[4].state).toBe("sequel_dropped");
    expect(by[5].state).toBe("seen"); // both episodes of that cour watched
    expect(by[5].mine?.segmentLabel).toBe("Season 1");

    // cached: a second look doesn't hit AniList again
    await getAnimeSeason({ season: "WINTER", year: 2027 }, { src: source(calls), now: new Date("2027-01-15T00:00:00Z") });
    expect(calls.filter((c) => c === "season")).toHaveLength(1);
  });

  it("adds a pick, or folds a new cour into your series", async () => {
    const db = getDb();
    const host = createMedia({
      type: "anime",
      metadata: { title: "Sorcery Fight", year: 2020, malId: 201 },
      review: { status: "completed" },
      segments: [{ kind: "season", label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: 2, provider: "jikan", providerRef: "201" }],
    }).id;
    const offline = async () => {
      throw new Error("offline");
    };
    const a = await addSeasonAnime({ anilistId: 1, malId: 101, title: "Brand New Show", episodes: 12, format: "TV" }, { details: offline });
    expect(a.folded).toBe(false);
    expect((db.prepare(`SELECT status FROM review WHERE media_id = ?`).get(a.mediaId) as { status: string }).status).toBe("plan");

    const b = await addSeasonAnime({ anilistId: 2, malId: 203, title: "Sorcery Fight Season 3", episodes: 12, format: "TV", intoMediaId: host }, { details: offline });
    expect(b).toMatchObject({ mediaId: host, folded: true });
    const segs = db.prepare(`SELECT label, provider_ref FROM segment WHERE media_id = ? ORDER BY position`).all(host) as { label: string; provider_ref: string }[];
    expect(segs.map((s) => s.label)).toEqual(["Season 1", "Season 3"]); // numbered from its title
    expect((db.prepare(`SELECT COUNT(*) n FROM media WHERE type = 'anime'`).get() as { n: number }).n).toBe(2);

    // the season view now sees that cour inside the series
    const v = await getAnimeSeason({ season: "WINTER", year: 2027 }, { src: source(), now: new Date("2027-01-15T00:00:00Z") });
    const s3 = v.entries.find((e) => e.id === 2)!;
    expect(s3.mine?.mediaId).toBe(host);
    expect(s3.mine?.segmentLabel).toBe("Season 3");
    expect(s3.state).toBe("sequel"); // in the series, nothing watched yet
  });
});

describe("anime seasons: the show's own first cour", () => {
  it("is 'watching' when you're watching it but haven't ticked episodes", async () => {
    createMedia({
      type: "anime",
      metadata: { title: "Still Airing", year: 2027 },
      review: { status: "watching" },
      segments: [{ kind: "season", label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: 12, provider: "jikan", providerRef: "301" }],
    });
    const v = await getAnimeSeason({ season: "WINTER", year: 2027 }, { src: source(), now: new Date("2027-01-15T00:00:00Z") });
    expect(v.entries.find((e) => e.id === 3)!.state).toBe("continue");
  });
});

describe("anime seasons: seasons the automatic episode check already added", () => {
  it("recognises them (no duplicate add) and knows which shows update themselves", async () => {
    const db = getDb();
    const id = createMedia({
      type: "anime",
      metadata: { title: "Sorcery Fight", year: 2020, malId: 201, imdbId: "tt1234567" },
      review: { status: "completed" },
      segments: [
        { kind: "season", label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: 2, provider: "tvmaze", providerRef: "1" },
        { kind: "season", label: "Season 3", seasonNumber: 3, courNumber: null, episodeCount: 2, provider: "tvmaze", providerRef: "1" },
      ],
    }).id;
    const s3 = db.prepare(`SELECT id FROM segment WHERE media_id = ? AND season_number = 3`).get(id) as { id: number };
    db.prepare(`UPDATE episode SET air_date = '2027-01-09' WHERE segment_id = ?`).run(s3.id);
    createMedia({ type: "anime", metadata: { title: "Dropped Thing", year: 2025, malId: 401, imdbId: "tt7654321" }, review: { status: "dropped" } });

    const v = await getAnimeSeason({ season: "WINTER", year: 2027 }, { src: source(), now: new Date("2027-01-15T00:00:00Z") });
    const by = Object.fromEntries(v.entries.map((e) => [e.id, e]));
    expect(by[2].mine?.segmentLabel).toBe("Season 3"); // matched by its start date
    expect(by[2].state).toBe("sequel"); // still unwatched, but nothing to add
    expect(by[4].state).toBe("sequel_dropped");
    expect(by[4].mine?.autoSync).toBe(true); // linked to IMDb: new seasons arrive by themselves
  });
});
