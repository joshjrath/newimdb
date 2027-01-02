import { beforeEach, describe, expect, it } from "vitest";
import { freshDb } from "./helpers";
import { getDb } from "@/lib/db";
import { createMedia } from "@/lib/repo/media";
import { crawlCatalog, getCatalog, upsertCatalog } from "@/lib/repo/catalog";
import { anilistYouHave, discoverBrowse, discoverHome, discoverTitle } from "@/lib/repo/discover";
import { learn, featuresOf } from "@/lib/domain/animeTaste";
import type { CatalogEntry } from "@/lib/providers/anilistCatalog";

beforeEach(() => {
  freshDb();
  process.env.ANILIST_PAUSE_MS = "0";
});

let nextId = 1;
const anime = (title: string, o: Partial<CatalogEntry> & { tagList?: [string, number][] } = {}): CatalogEntry => {
  const { tagList, ...rest } = o;
  return {
    anilistId: nextId++,
    malId: null,
    title,
    romaji: title,
    native: null,
    format: "TV",
    status: "FINISHED",
    season: null,
    year: 2018,
    episodes: 12,
    duration: 24,
    source: "MANGA",
    score: 75,
    popularity: 50_000,
    genres: [],
    tags: (tagList ?? []).map(([name, rank]) => ({ name, rank, spoiler: false, category: null })),
    studios: ["Studio A"],
    relations: [],
    recs: [],
    cover: null,
    banner: null,
    color: null,
    description: null,
    adult: false,
    ...rest,
  };
};

const PSYCH: [string, number][] = [["Psychological", 90], ["Tragedy", 70], ["Anti-Hero", 60]];
const HAREM: [string, number][] = [["Harem", 90], ["Ecchi", 80], ["School", 60]];
const ISEKAI: [string, number][] = [["Isekai", 95], ["Overpowered Main Character", 80]];

function world() {
  nextId = 1;
  const monster = anime("Monster", { genres: ["Mystery", "Drama"], tagList: PSYCH, score: 88 });
  const deathParade = anime("Death Parade", { genres: ["Drama", "Mystery"], tagList: PSYCH });
  const harem1 = anime("Harem Days", { genres: ["Comedy", "Romance"], tagList: HAREM });
  const isekaiSeen = anime("Reborn Again", { genres: ["Fantasy", "Action"], tagList: ISEKAI });
  const fromS1 = anime("Long Road", { genres: ["Drama"], tagList: PSYCH });
  // the candidates
  const psychPick = anime("Mind Game Zero", { genres: ["Mystery", "Drama"], tagList: PSYCH, popularity: 20_000, score: 80 });
  const haremPick = anime("Harem Nights", { genres: ["Comedy", "Romance"], tagList: HAREM, popularity: 200_000, score: 78 });
  const isekaiPick = anime("Reborn Yet Again", { genres: ["Fantasy", "Action"], tagList: ISEKAI, popularity: 300_000, score: 77 });
  const s2 = anime("Long Road Season 2", { genres: ["Drama"], tagList: PSYCH, relations: [{ type: "PREQUEL", id: fromS1.anilistId, format: "TV" }] });
  fromS1.relations = [{ type: "SEQUEL", id: s2.anilistId, format: "TV" }];
  const unseenS2 = anime("Other Show Season 2", { genres: ["Mystery"], tagList: PSYCH, relations: [{ type: "PREQUEL", id: 999, format: "TV" }] });
  const dismissed = anime("Mind Game One", { genres: ["Mystery", "Drama"], tagList: PSYCH });
  // fans of Monster point to Mind Game Zero
  monster.recs = [{ id: psychPick.anilistId, votes: 120 }];
  const all = { monster, deathParade, harem1, isekaiSeen, fromS1, psychPick, haremPick, isekaiPick, s2, unseenS2, dismissed };
  upsertCatalog(Object.values(all));
  const add = (e: CatalogEntry, rating: number | null, status: string) => createMedia({ type: "anime", metadata: { title: e.title, anilistId: e.anilistId, year: e.year }, review: { status: status as "completed", rating } });
  add(monster, 5, "completed");
  add(deathParade, 4.5, "completed");
  add(harem1, 1.5, "completed");
  add(isekaiSeen, null, "dropped"); // dropped, never rated: still counts against
  add(fromS1, 4, "completed");
  getDb().prepare(`INSERT INTO recommendation_dismissed (key, title, dismissed_at) VALUES (?, ?, ?)`).run(`anilist:${dismissed.anilistId}`, dismissed.title, new Date().toISOString());
  return all;
}

describe("anime taste", () => {
  it("learns from ratings and drops", () => {
    const w = world();
    const m = learn([
      { entry: w.monster, rating: 5 },
      { entry: w.deathParade, rating: 4.5 },
      { entry: w.harem1, rating: 1.5 },
      { entry: w.isekaiSeen, rating: 2, weight: 0.7 },
    ]);
    expect(m.affinity.get("tag:Psychological")!.value).toBeGreaterThan(0.3);
    expect(m.affinity.get("tag:Ecchi")!.value).toBeLessThan(-0.3);
    expect(m.affinity.get("tag:Isekai")!.value).toBeLessThan(0);
    expect(featuresOf(w.monster).get("tag:Psychological")).toBeCloseTo(0.9);
  });

  it("Recommended rows: your kind of show first, sequels only after their first part, nothing you have or dismissed", () => {
    const w = world();
    const home = discoverHome();
    const top = home.rows.find((r) => r.key === "top")!.cards.map((c) => c.title);
    expect(top[0]).toBe("Mind Game Zero");
    expect(top.indexOf("Mind Game Zero")).toBeLessThan(top.indexOf("Harem Nights"));
    expect(top.indexOf("Mind Game Zero")).toBeLessThan(top.indexOf("Reborn Yet Again"));
    for (const t of ["Monster", "Death Parade", "Long Road", "Long Road Season 2", "Other Show Season 2", "Mind Game One"]) expect(top).not.toContain(t);
    const pick = home.rows.find((r) => r.key === "top")!.cards[0];
    expect(pick.why).toContain("Psychological");
    expect(pick.fans).toContain("Monster");
    expect(pick.predicted).toBeGreaterThan(home.rows.find((r) => r.key === "top")!.cards.find((c) => c.title === "Harem Nights")!.predicted);
    const cont = home.rows.find((r) => r.key === "continue")!.cards;
    expect(cont.map((c) => [c.title, c.follows?.title])).toEqual([["Long Road Season 2", "Long Road"]]);
    expect(home.taste.loves).toContain("Psychological");
    expect(home.taste.examples).toBe(5);
    void w;
  });

  it("a title page: why it fits, its sequel, and similar shows outside its own franchise", () => {
    const w = world();
    const p = discoverTitle(w.fromS1.anilistId)!;
    expect(p.card.mine?.status).toBe("completed");
    expect(p.related.map((r) => [r.type, r.card?.title])).toEqual([["SEQUEL", "Long Road Season 2"]]);
    const sim = p.similar.map((c) => c.title);
    expect(sim).not.toContain("Long Road Season 2");
    expect(sim[0]).toBe("Mind Game Zero");
    expect(sim).not.toContain("Monster"); // already yours
    expect(sim).not.toContain("Harem Nights");
    expect(p.similar[0].shared).toContain("Psychological");
    const q = discoverTitle(w.haremPick.anilistId)!;
    expect(q.reasons.some((r) => r.value < 0)).toBe(true);
  });

  it("browses the directory with filters", () => {
    world();
    expect(discoverBrowse({ tag: "Isekai" }).cards.map((c) => c.title).sort()).toEqual(["Reborn Again", "Reborn Yet Again"]);
    expect(discoverBrowse({ tag: "Isekai", hideMine: true }).cards.map((c) => c.title)).toEqual(["Reborn Yet Again"]);
    expect(discoverBrowse({ q: "long road", firstParts: true }).cards.map((c) => c.title)).toEqual(["Long Road"]);
    expect(discoverBrowse({ sort: "popular" }).cards[0].title).toBe("Reborn Yet Again");
    expect(discoverBrowse({}).cards.map((c) => c.title)).not.toContain("Mind Game One");
  });
});

describe("catalogue crawl", () => {
  it("stores your library first, the popular pages, then what your titles point at", async () => {
    nextId = 100;
    const mine = anime("Mine", { recs: [{ id: 500, votes: 10 }] });
    createMedia({ type: "anime", metadata: { title: "Mine", anilistId: mine.anilistId }, review: { status: "completed", rating: 4 } });
    const pages = [[anime("Pop 1"), anime("Pop 2")], [anime("Pop 3")]];
    const byIdsCalls: number[][] = [];
    const n = await crawlCatalog({
      pages: 5,
      fetchers: {
        page: async (p) => ({ entries: pages[p - 1] ?? [], hasNext: p < pages.length }),
        byIds: async (ids) => {
          byIdsCalls.push(ids);
          return ids.map((id) => (id === mine.anilistId ? mine : { ...anime(`Linked ${id}`), anilistId: id }));
        },
        byMal: async () => [],
      },
    });
    expect(n).toBe(5);
    expect(byIdsCalls).toEqual([[mine.anilistId], [500]]);
    expect(getCatalog(500)?.title).toBe("Linked 500");
  });
});

describe("seasons of a show you added from TMDB (one title, all seasons, no AniList ids)", () => {
  it("are yours once you've watched into them; the next one you haven't started is still suggested", async () => {
    const { getMediaDetail, setAssessment } = await import("@/lib/repo/media");
    nextId = 100;
    const s1 = anime("Blade Saga", { year: 2018, episodes: 12, tagList: PSYCH });
    const s2 = anime("Blade Saga Part 2", { year: 2019, episodes: 12, tagList: PSYCH });
    const film = anime("Blade Saga the Movie: Side Road", { year: 2019, format: "MOVIE", episodes: 1, tagList: PSYCH });
    const s3 = anime("Blade Saga Season 2", { year: 2021, episodes: 12, tagList: PSYCH });
    const s4 = anime("Blade Saga Season 3", { year: 2023, episodes: 12, tagList: PSYCH });
    const endFilm = anime("Blade Saga: Final Film", { year: 2024, format: "MOVIE", episodes: 1, tagList: PSYCH });
    const link = (a: CatalogEntry, b: CatalogEntry) => {
      a.relations.push({ type: "SEQUEL", id: b.anilistId, format: b.format });
      b.relations.push({ type: "PREQUEL", id: a.anilistId, format: a.format });
    };
    link(s1, s2); link(s1, film); link(s2, s3); link(s3, s4); link(s4, endFilm);
    upsertCatalog([s1, s2, film, s3, s4, endFilm]);
    // TMDB has two seasons: 24 + 12 episodes (AniList splits the first into two parts)
    const ep = (n: number) => ({ number: n, title: null, airDate: null, overview: null, providerRef: null });
    const show = createMedia({
      type: "anime",
      metadata: { title: "Blade Saga", year: 2018 },
      review: { status: "watching", rating: 4.5 },
      segments: [
        { kind: "season", label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: 24, episodes: Array.from({ length: 24 }, (_, i) => ep(i + 1)) },
        { kind: "season", label: "Season 2", seasonNumber: 2, courNumber: null, episodeCount: 12, episodes: Array.from({ length: 12 }, (_, i) => ep(i + 1)) },
      ],
    });
    // watched all of TMDB season 1 (AniList parts 1 and 2), none of season 2
    for (const e of getMediaDetail(show.id)!.segments[0].episodes) setAssessment(show.id, e.id, { state: "watched" });

    const home = discoverHome();
    const cont = home.rows.find((r) => r.key === "continue")?.cards ?? [];
    expect(cont.map((c) => c.title)).toEqual(["Blade Saga Season 2"]); // the next part, not the parts you've seen
    expect(cont[0].follows?.mediaId).toBe(show.id);
    const all = discoverBrowse({});
    const mineOf = (e: CatalogEntry) => all.cards.find((c) => c.id === e.anilistId)?.mine?.mediaId ?? null;
    expect([mineOf(s1), mineOf(s2)]).toEqual([show.id, show.id]); // both parts of TMDB season 1 are yours
    expect([mineOf(film), mineOf(s3), mineOf(s4)]).toEqual([null, null, null]); // never marked seen
    // the film branching off after part 1 is behind you (you watched past it): not offered as "next"
    expect(cont.map((c) => c.id)).not.toContain(film.anilistId);

    // watch season 2 too: then the story continues with AniList's "Season 3" (not in your library yet)
    for (const e of getMediaDetail(show.id)!.segments[1].episodes) setAssessment(show.id, e.id, { state: "watched" });
    const cont2 = discoverHome().rows.find((r) => r.key === "continue")?.cards ?? [];
    expect(cont2.map((c) => c.title)).toEqual(["Blade Saga Season 3"]);
  });
});

describe("recommendations elsewhere (Home) use the same matching", () => {
  it("a finished show kept as one title covers every season, so none is recommended as new", () => {
    nextId = 500;
    const a1 = anime("Cursed Academy", { year: 2020, episodes: 24 });
    const a2 = anime("CURSED ACADEMY Season 2", { year: 2023, episodes: 23 });
    const a3 = anime("Cursed Academy: Culling", { year: 2026, episodes: 12 });
    const link = (a: CatalogEntry, b: CatalogEntry) => {
      a.relations.push({ type: "SEQUEL", id: b.anilistId, format: b.format });
      b.relations.push({ type: "PREQUEL", id: a.anilistId, format: a.format });
    };
    link(a1, a2); link(a2, a3);
    upsertCatalog([a1, a2, a3]);
    const ep = (n: number) => ({ number: n, title: null, airDate: null, overview: null, providerRef: null });
    createMedia({
      type: "anime",
      metadata: { title: "Cursed Academy", year: 2020 },
      review: { status: "completed", rating: 5 },
      segments: [
        { kind: "season", label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: 24, episodes: Array.from({ length: 24 }, (_, i) => ep(i + 1)) },
        { kind: "season", label: "Season 2", seasonNumber: 2, courNumber: null, episodeCount: 23, episodes: Array.from({ length: 23 }, (_, i) => ep(i + 1)) },
      ],
    });
    const have = anilistYouHave();
    expect(have.has(a1.anilistId)).toBe(true);
    expect(have.has(a2.anilistId)).toBe(true); // finished, so season 2 is yours even with no episode marks
    expect(have.has(a3.anilistId)).toBe(false); // a part beyond your library can still be suggested
  });
});

describe("a show whose only AniList link is one of its films", () => {
  it("still lines up its TV seasons (the film link doesn't stand in for the series)", () => {
    nextId = 700;
    const tv1 = anime("Spirit Hunters", { year: 2020, episodes: 24 });
    const film = anime("SPIRIT HUNTERS 0", { year: 2021, format: "MOVIE", episodes: 1 });
    const tv2 = anime("SPIRIT HUNTERS Season 2", { year: 2023, episodes: 23 });
    film.relations.push({ type: "SEQUEL", id: tv1.anilistId, format: "TV" });
    tv1.relations.push({ type: "PREQUEL", id: film.anilistId, format: "MOVIE" }, { type: "SEQUEL", id: tv2.anilistId, format: "TV" });
    tv2.relations.push({ type: "PREQUEL", id: tv1.anilistId, format: "TV" });
    upsertCatalog([tv1, film, tv2]);
    const ep = (n: number) => ({ number: n, title: null, airDate: null, overview: null, providerRef: null });
    createMedia({
      type: "anime",
      metadata: { title: "Spirit Hunters", year: 2020 },
      review: { status: "completed", rating: 5 },
      segments: [
        { kind: "season", label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: 24, episodes: Array.from({ length: 24 }, (_, i) => ep(i + 1)) },
        { kind: "season", label: "Season 2", seasonNumber: 2, courNumber: null, episodeCount: 23, episodes: Array.from({ length: 23 }, (_, i) => ep(i + 1)) },
        { kind: "movie", label: "SPIRIT HUNTERS 0", seasonNumber: null, courNumber: null, episodeCount: 1, provider: "anilist", providerRef: String(film.anilistId), episodes: [ep(1)] },
      ],
    });
    const have = anilistYouHave();
    expect([have.has(film.anilistId), have.has(tv1.anilistId), have.has(tv2.anilistId)]).toEqual([true, true, true]);
  });
});
