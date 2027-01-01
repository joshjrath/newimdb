import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase, setDbForTests, type DB } from "@/lib/db";
import { createMedia, getMedia } from "@/lib/repo/media";
import { createFranchise } from "@/lib/repo/eco/franchises";
import { addCharacter, updateCharacter } from "@/lib/repo/eco/ratings";
import { setScores } from "@/lib/repo/eco/ratings";
import { addRewatch } from "@/lib/repo/rewatches";
import { recommend } from "@/lib/intel/recs";
import { ratingIntel, criteriaAssociation, MIN_CORR } from "@/lib/s5/intel/ratings";
import { audienceFor, audienceScores, audienceView, setExternalRating } from "@/lib/s5/intel/audience";
import { likelyNext, predictEnjoyment, predictMany, FORECAST_LABEL } from "@/lib/s5/intel/predict";
import { franchiseInsights, franchisesToExplore } from "@/lib/s5/intel/franchise";
import { addReflection, deleteReflection, listReflections, nostalgia, restoreReflection, updateReflection } from "@/lib/s5/intel/nostalgia";
import { recordHistory } from "@/lib/s5/history/record";
import { ACTIONS_S5_HISTORY } from "@/lib/intel/actions/s5-history";

/** Fictional library only. */
let db: DB;
beforeEach(() => {
  db = openDatabase(":memory:");
  setDbForTests(db);
});

const t = (type: "movie" | "anime" | "game", title: string, o: { rating?: number | null; genres?: string[]; status?: string; watchedOn?: string | null; year?: number } = {}) =>
  createMedia({ type, metadata: { title, year: o.year ?? 2020, runtimeMin: type === "movie" ? 100 : 24, genres: o.genres ?? [] } as never, review: { status: o.status ?? (o.rating != null ? "completed" : "plan"), rating: o.rating ?? null, watchedOn: o.watchedOn ?? null } as never }).id;

function library() {
  const ids: Record<string, number> = {};
  ids.a = t("anime", "Star Drift", { rating: 5, genres: ["Sci-Fi", "Drama"] });
  ids.b = t("anime", "Comet Song", { rating: 4.5, genres: ["Sci-Fi", "Music"] });
  ids.c = t("anime", "Orbit Kids", { rating: 4.5, genres: ["Sci-Fi", "Comedy"] });
  ids.d = t("movie", "Slow Rain", { rating: 2, genres: ["Romance"] });
  ids.e = t("movie", "Grey Letters", { rating: 2.5, genres: ["Romance", "Drama"] });
  ids.f = t("movie", "Night Bus", { rating: 3, genres: ["Thriller"] });
  ids.g = t("anime", "Nebula Road", { genres: ["Sci-Fi", "Drama"] }); // unexperienced
  ids.h = t("movie", "Love Again", { genres: ["Romance"] }); // unexperienced
  return ids;
}
const reviewSnapshot = () => JSON.stringify(db.prepare(`SELECT media_id, rating, status, updated_at FROM review ORDER BY media_id`).all());

describe("predicted enjoyment", () => {
  it("forecasts with a range, confidence and reasons, and never saves anything as a rating", () => {
    const ids = library();
    const before = reviewSnapshot();
    const hist = db.prepare(`SELECT COUNT(*) n FROM history_event`).get();
    const p = predictEnjoyment(ids.g);
    const q = predictEnjoyment(ids.h);
    expect(p.state).toBe("ok");
    expect(p.forecast!.stars).toBeGreaterThan(q.forecast!.stars);
    expect(p.forecast!.low).toBeLessThanOrEqual(p.forecast!.stars);
    expect(p.forecast!.high).toBeGreaterThanOrEqual(p.forecast!.stars);
    expect(["low", "medium", "high"]).toContain(p.forecast!.confidence);
    expect(p.why.some((w) => /Sci-Fi/.test(w.text))).toBe(true);
    expect(p.influences.length).toBeGreaterThan(0);
    expect(q.risks.some((r) => /Romance/.test(r.text))).toBe(true);
    expect(p.label).toBe(FORECAST_LABEL);
    likelyNext(db, { limit: 5 });
    predictMany([ids.g, ids.h]);
    ACTIONS_S5_HISTORY["history.predict"].run({ mediaId: ids.g });
    expect(reviewSnapshot()).toBe(before);
    expect(getMedia(ids.g)!.review.rating).toBeNull();
    expect(db.prepare(`SELECT COUNT(*) n FROM history_event`).get()).toEqual(hist);
  });

  it("says when there isn't enough data", () => {
    const id = t("anime", "Lonely", { genres: ["Drama"] });
    t("anime", "Rated", { rating: 4, genres: ["Drama"] });
    expect(predictEnjoyment(id).state).toBe("insufficient");
    expect(predictEnjoyment(id).forecast).toBeNull();
    expect(likelyNext(db)).toEqual([]);
  });

  it("the existing recommender now attaches a labelled forecast to picks", () => {
    library();
    const r = recommend("backlog");
    const withF = r.items.filter((i) => i.forecast);
    expect(withF.length).toBeGreaterThan(0);
    for (const i of withF) expect(i.forecast!.stars).toBeGreaterThanOrEqual(0.5);
  });
});

describe("audience comparison provenance", () => {
  it("labels provider, scale and provenance; fixture/mock never counted as live; IMDb only with a known date", () => {
    const ids = library();
    setExternalRating({ mediaId: ids.a, provider: "AniList", value: 62, scaleMax: 100, votes: 1200, provenance: "file", retrievedAt: "2026-05-01T00:00:00Z" });
    setExternalRating({ mediaId: ids.b, provider: "AniList", value: 88, scaleMax: 100, votes: 900, provenance: "fixture" });
    setExternalRating({ mediaId: ids.d, provider: "MockDB", value: 9, scaleMax: 10, provenance: "mock" });
    // IMDb on the title without a retrieval date: provenance unknown, so not used.
    db.prepare(`UPDATE media SET imdb_rating = 8.5 WHERE id = ?`).run(ids.e);
    db.prepare(`UPDATE media SET imdb_rating = 8.2, imdb_votes = 50000, imdb_rating_at = '2026-04-01T00:00:00Z' WHERE id = ?`).run(ids.f);
    const live = audienceScores(db);
    expect(live.map((s) => `${s.provider}:${s.mediaId}`).sort()).toEqual([`AniList:${ids.a}`, `IMDb:${ids.f}`].sort());
    expect(live.find((s) => s.provider === "IMDb")).toMatchObject({ provenance: "file", scaleMax: 10, pct: 82, retrievedAt: "2026-04-01T00:00:00Z" });
    const v = audienceView(db);
    expect(v.providers.map((p) => p.provider).sort()).toEqual(["AniList", "IMDb"]);
    expect(v.testData).toBe(2);
    expect(v.normalisation).toMatch(/0–100/);
    // Never mixed: each provider has its own lists.
    expect(v.byProvider.AniList.underratedFavourites.map((p) => p.id)).toEqual([ids.a]);
    expect(v.byProvider.IMDb.acclaimedMisses.map((p) => p.id)).toEqual([ids.f]);
    // A title's own view shows the fixture, labelled.
    expect(audienceFor(ids.b)[0].provenance).toBe("fixture");
    expect(() => setExternalRating({ mediaId: ids.a, provider: "X", value: 11, scaleMax: 10, provenance: "live" })).toThrow();
  });

  it("empty when no provenance-known scores exist", () => {
    library();
    expect(audienceView(db).state).toBe("empty");
  });
});

describe("rating intelligence statistics", () => {
  it("reports sample sizes and 'not enough data' honestly", () => {
    library();
    const ri = ratingIntel(db);
    expect(ri.rated).toBe(6);
    const sci = ri.genres.groups.find((g) => g.label === "Sci-Fi")!;
    expect(sci.n).toBe(3);
    expect(sci.vsMean!).toBeGreaterThan(0);
    expect(ri.genres.thin.some((g) => g.label === "Music" && g.n === 1)).toBe(true);
    expect(ri.overTime).toEqual([]);
    expect(ri.notes.join(" ")).toMatch(/never back-dated/);
  });

  it("criteria correlations are per format and need enough titles", () => {
    const ids = library();
    setScores(ids.a, [{ criterion: "story", score: 5 }], db);
    let c = criteriaAssociation(db).find((x) => x.key === "story")!;
    expect(c.strength).toBe("not enough data");
    expect(c.r).toBeNull();
    const more = Array.from({ length: MIN_CORR }, (_, i) => t("game", `Quest ${i}`, { rating: 1 + (i % 5) }));
    more.forEach((id, i) => setScores(id, [{ criterion: "story", score: 1 + (i % 5) }], db));
    const rows = criteriaAssociation(db).filter((x) => x.key === "story");
    expect(rows.map((r) => r.format).sort()).toEqual(["anime", "game"]); // never mixed across formats
    c = rows.find((r) => r.format === "game")!;
    expect(c.r).toBe(1);
    expect(c.strength).toBe("strong");
  });
});

describe("franchise intelligence is spoiler-safe", () => {
  it("omits characters beyond your progress and forecasts unexplored entries", () => {
    const ids = library();
    const fid = createFranchise({ name: "Drift Saga", mediaIds: [ids.a, ids.b, ids.g] }).id;
    const early = addCharacter({ name: "Captain Vale", mediaId: ids.a, role: "protagonist" });
    updateCharacter(early.id, { rating: 5 });
    // Someone you haven't met (in an entry you haven't started, never rated by you) is never named.
    addCharacter({ name: "Secret Twin", mediaId: ids.g, role: "antagonist" });
    const fi = franchiseInsights(fid);
    expect(JSON.stringify(fi)).not.toContain("Secret Twin");
    expect(fi.characters.map((c) => c.name)).toEqual(["Captain Vale"]);
    expect(fi.unexplored.map((e) => e.id)).toEqual([ids.g]);
    expect(fi.mayEnjoy[0].forecast).not.toBeNull();
    expect(franchisesToExplore(db)[0].id).toBe(fid);
    expect(ACTIONS_S5_HISTORY["history.franchiseInsights"].run({ franchiseId: fid })).toBeTruthy();
  });
});

describe("nostalgia and reflections", () => {
  it("opinion changes need two ratings actually recorded at different times", () => {
    const ids = library();
    expect(nostalgia(db).opinionChanges).toEqual([]);
    addRewatch(ids.d, { watchedOn: "2026-01-10", rating: 3.5 } as never);
    expect(nostalgia(db).opinionChanges).toEqual([]); // one recorded rating is not a change
    recordHistory({ kind: "rating_changed", subject: "media", subjectId: ids.d, mediaId: ids.d, before: { rating: 2 }, after: { rating: 4 }, occurredAt: "2026-03-01T10:00:00Z" });
    const oc = nostalgia(db).opinionChanges;
    expect(oc).toHaveLength(1);
    expect(oc[0]).toMatchObject({ first: 3.5, latest: 4 });
  });

  it("reflections: add, edit, soft delete and restore", () => {
    const ids = library();
    const r = addReflection({ mediaId: ids.a, body: "Better on rewatch.", tags: ["rewatch", "rewatch"] });
    expect(r.tags).toEqual(["rewatch"]);
    expect(updateReflection(r.id, { body: "Much better on rewatch." }).after.body).toBe("Much better on rewatch.");
    deleteReflection(r.id);
    expect(listReflections({ mediaId: ids.a })).toEqual([]);
    expect(db.prepare(`SELECT COUNT(*) n FROM rating_reflection`).get()).toEqual({ n: 1 }); // recoverable
    restoreReflection(r.id);
    expect(listReflections({ mediaId: ids.a })).toHaveLength(1);
    expect(() => addReflection({ mediaId: ids.a, body: "  " })).toThrow();
  });
});
