import { beforeEach, describe, expect, it } from "vitest";
import { freshDb } from "./helpers";
import { getDb } from "@/lib/db";
import { createMedia, getMediaDetail, setAssessment } from "@/lib/repo/media";
import { createList, getList } from "@/lib/repo/lists";
import { setTierList, setTopList } from "@/lib/repo/rankings";
import { addArc, listArcs } from "@/lib/repo/arcs";
import { addRewatch, listRewatches } from "@/lib/repo/rewatches";
import { createPerson } from "@/lib/repo/people";
import { listMergeLog, mergeEntries, previewMerge, resolveConflict } from "@/lib/repo/safeMerge";
import { groupAnimeFranchises } from "@/lib/repo/franchise";

beforeEach(() => freshDb());

const e = (n: number) => ({ number: n, title: null, airDate: `2020-01-0${n}`, overview: null, providerRef: null });
const seasons = (...counts: number[]) =>
  counts.map((c, i) => ({ kind: "season" as const, label: `Season ${i + 1}`, seasonNumber: i + 1, courNumber: null, episodeCount: c, episodes: Array.from({ length: c }, (_, j) => e(j + 1)) }));
const ep = (mediaId: number, season: number, n: number) => getMediaDetail(mediaId)!.segments.find((s) => s.seasonNumber === season)!.episodes.find((x) => x.number === n)!;

function pair() {
  const sam = createPerson("Sam");
  const keep = createMedia({ type: "tv", metadata: { title: "Twin Show", year: 2020, imdbId: "tt1000001" }, segments: seasons(3), review: { rating: 4, body: "Kept review", status: "completed" }, tags: ["Mine"] });
  const other = createMedia({ type: "tv", metadata: { title: "Twin Show", year: 2020, imdbId: "tt1000001", overview: "Filled from the other copy" }, segments: seasons(3, 2), review: { rating: 3.5, body: "Other review", watchedOn: "2021-05-01", status: "completed" }, tags: ["Imported"], people: [sam.id] });
  // Season 1: ep1 rated on both (clash), ep2 only on the other, ep3 favourite on kept + filler on other.
  setAssessment(keep.id, ep(keep.id, 1, 1).id, { state: "watched", rating: 5 });
  setAssessment(other.id, ep(other.id, 1, 1).id, { state: "watched", rating: 2 });
  setAssessment(other.id, ep(other.id, 1, 2).id, { state: "watched", rating: 4.5 });
  setAssessment(keep.id, ep(keep.id, 1, 3).id, { favorite: true });
  setAssessment(other.id, ep(other.id, 1, 3).id, { filler: true });
  // Season 2 exists only on the other copy.
  setAssessment(other.id, ep(other.id, 2, 1).id, { state: "watched", rating: 3 });
  getDb().prepare(`UPDATE review SET status = 'completed', status_manual_at = '2022-01-01' WHERE media_id IN (?, ?)`).run(keep.id, other.id);
  const list = createList({ name: "Shows", mediaIds: [other.id] });
  setTopList("tv", [keep.id, other.id]);
  setTierList("tv", { S: [other.id] });
  addArc(other.id, { name: "First arc", firstEp: 1, lastEp: 2 });
  addRewatch(other.id, { watchedOn: "2022-02-02", rating: 4 });
  return { keep, other, list };
}

describe("non-destructive merge", () => {
  it("moves every relationship, merges episodes one by one and records clashes instead of dropping them", () => {
    const { keep, other, list } = pair();
    const otherEp2 = ep(other.id, 1, 2);
    const r = mergeEntries(getDb(), keep.id, other.id, "duplicate");
    const d = getMediaDetail(keep.id)!;
    expect(getMediaDetail(other.id)).toBeNull();
    // Seasons: S1 merged, S2 moved across.
    expect(d.segments.filter((s) => s.kind === "season").map((s) => s.episodes.length)).toEqual([3, 2]);
    expect(ep(keep.id, 1, 1)).toMatchObject({ state: "watched", rating: 5 }); // kept value stays…
    expect(r.conflicts).toContainEqual(expect.objectContaining({ kind: "episode", field: "rating", kept: 5, other: 2 })); // …other is on record
    expect(ep(keep.id, 1, 2)).toMatchObject({ state: "watched", rating: 4.5, watchedAt: otherEp2.watchedAt });
    expect(ep(keep.id, 1, 3)).toMatchObject({ favorite: true, filler: true });
    expect(ep(keep.id, 2, 1)).toMatchObject({ state: "watched", rating: 3 });
    // Review: kept values stay, gaps filled, clashes recorded.
    expect(d.review).toMatchObject({ rating: 4, body: "Kept review", watchedOn: "2021-05-01" });
    expect(r.conflicts).toContainEqual(expect.objectContaining({ kind: "review", field: "rating", kept: 4, other: 3.5 }));
    expect(r.conflicts).toContainEqual(expect.objectContaining({ kind: "review", field: "body", other: "Other review" }));
    expect(d.overview).toBe("Filled from the other copy");
    // Relationships.
    expect(getList(list)!.items.map((i) => i.mediaId)).toEqual([keep.id]);
    const db = getDb();
    expect(db.prepare(`SELECT media_id FROM tier_item`).all()).toEqual([{ media_id: keep.id }]);
    expect(db.prepare(`SELECT media_id, position FROM ranking_item`).all()).toEqual([{ media_id: keep.id, position: 1 }]);
    expect(r.conflicts).toContainEqual(expect.objectContaining({ kind: "ranking", where: "tv" }));
    expect(listArcs(keep.id).map((a) => a.name)).toEqual(["First arc"]);
    expect(listRewatches(keep.id)).toHaveLength(1);
    expect(d.tags.sort()).toEqual(["Imported", "Mine"]);
    expect(d.people.map((p) => p.name)).toEqual(["Sam"]);
    // Full snapshot of the removed copy is kept.
    const log = listMergeLog();
    expect(log).toHaveLength(1);
    const snap = JSON.parse((db.prepare(`SELECT snapshot FROM merge_log`).get() as { snapshot: string }).snapshot);
    expect(snap.review.body).toBe("Other review");
    expect(snap.segments[0].episodes[0].rating).toBe(2);
  });

  it("a conflict can be switched to the other value, and back", () => {
    const { keep, other } = pair();
    mergeEntries(getDb(), keep.id, other.id, "duplicate");
    const [entry] = listMergeLog();
    const i = entry.conflicts.findIndex((c) => c.kind === "episode" && c.field === "rating");
    resolveConflict(entry.id, i, "use_other");
    expect(ep(keep.id, 1, 1).rating).toBe(2);
    const j = entry.conflicts.findIndex((c) => c.kind === "review" && c.field === "rating");
    resolveConflict(entry.id, j, "use_other");
    expect(getMediaDetail(keep.id)!.review.rating).toBe(3.5);
    // The replaced value is now the "other" one: switching again restores it.
    resolveConflict(entry.id, j, "use_other");
    expect(getMediaDetail(keep.id)!.review.rating).toBe(4);
  });

  it("preview reports exactly what would happen and changes nothing", () => {
    const { keep, other } = pair();
    const before = JSON.stringify(getDb().prepare(`SELECT * FROM episode_assessment ORDER BY episode_id`).all());
    const p = previewMerge(keep.id, other.id);
    expect(p.conflicts.length).toBeGreaterThan(0);
    expect(p.moved.segments).toBe(1);
    expect(getMediaDetail(other.id)).not.toBeNull();
    expect(JSON.stringify(getDb().prepare(`SELECT * FROM episode_assessment ORDER BY episode_id`).all())).toBe(before);
    expect(listMergeLog()).toEqual([]);
  });

  it("franchise folding keeps lists, rankings and the film's own rating on record", () => {
    const series = createMedia({ type: "anime", metadata: { title: "Demon Slayer", year: 2019 }, segments: seasons(2) });
    const film = createMedia({ type: "anime", metadata: { title: "Demon Slayer: Mugen Train", year: 2020 }, review: { rating: 4.5, status: "completed" } });
    const list = createList({ name: "Films", mediaIds: [film.id] });
    setTopList("anime", [film.id]);
    const done = groupAnimeFranchises();
    expect(done).toHaveLength(1);
    expect(getMediaDetail(film.id)).toBeNull();
    expect(getList(list)!.items.map((i) => i.mediaId)).toEqual([series.id]);
    expect(getDb().prepare(`SELECT media_id FROM ranking_item`).all()).toEqual([{ media_id: series.id }]);
    const movie = getMediaDetail(series.id)!.segments.find((s) => s.kind === "movie")!;
    expect(movie.episodes[0]).toMatchObject({ state: "watched", rating: 4.5 });
    expect(listMergeLog()[0]).toMatchObject({ kind: "franchise", removedTitle: "Demon Slayer: Mugen Train" });
  });
});
