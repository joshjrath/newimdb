import { beforeEach, describe, expect, it } from "vitest";
import { freshDb } from "./helpers";
import { countMedia, createMedia, getMediaDetail, listMedia } from "@/lib/repo/media";
import { addRewatch, countRewatches, deleteRewatch, listRewatches, rewatchDiary, updateRewatch } from "@/lib/repo/rewatches";
import { commitLetterboxd, previewLetterboxd } from "@/lib/repo/imports";
import { exportAll, restoreBackup } from "@/lib/repo/backup";
import type { LetterboxdEntry } from "@/lib/domain/letterboxd";

beforeEach(() => {
  freshDb();
});

const entry = (id: string, date: string, rewatch: boolean, rating: number | null = 4): LetterboxdEntry => ({
  externalId: id,
  kind: "watch",
  filmTitle: "Heat",
  filmYear: 1995,
  rating,
  watchedDate: date,
  rewatch,
  reviewText: "",
  spoiler: false,
  link: `https://letterboxd.com/me/film/heat/${id}`,
  tmdbId: 949,
  posterUrl: null,
  tags: [],
  contentHash: id,
});

describe("rewatches", () => {
  it("logs rewatches on one entry without changing your movie count", () => {
    const heat = createMedia({ type: "movie", metadata: { title: "Heat", year: 1995 }, review: { rating: 4, watchedOn: "2020-01-01", status: "completed" } });
    addRewatch(heat.id, { watchedOn: "2023-05-02", rating: 5, note: "Even better", watchedIn: "theater" });
    addRewatch(heat.id, { watchedOn: "2021-03-03" });
    expect(countMedia().movie).toBe(1);
    expect(listMedia({ type: "movie" }).items.map((i) => [i.title, i.rewatches])).toEqual([["Heat", 2]]);
    const ws = listRewatches(heat.id);
    expect(ws.map((w) => [w.watchedOn, w.ordinal])).toEqual([["2021-03-03", 2], ["2023-05-02", 3]]);
    // your rating only changes when you ask
    expect(getMediaDetail(heat.id)!.review.rating).toBe(4);
    updateRewatch(ws[1].id, { watchedOn: "2023-05-02", rating: 5, updateRating: true });
    expect(getMediaDetail(heat.id)!.review.rating).toBe(5);
    const d = rewatchDiary("movie");
    expect([d.entries.map((e) => e.ordinal), d.most[0].watches, d.titles]).toEqual([[3, 2], 3, 1]);
    deleteRewatch(ws[0].id);
    expect(countRewatches("movie")).toBe(1);
    expect(() => addRewatch(heat.id, { watchedOn: "not a date" })).toThrow();
  });

  it("sorts by most rewatched and survives a backup", async () => {
    const a = createMedia({ type: "movie", metadata: { title: "A" }, review: { status: "completed" } });
    const b = createMedia({ type: "movie", metadata: { title: "B" }, review: { status: "completed" } });
    addRewatch(b.id, { watchedOn: "2024-01-01" });
    expect(listMedia({ type: "movie", sort: "rewatches" }).items.map((i) => i.title)).toEqual(["B", "A"]);
    const backup = exportAll();
    freshDb();
    await restoreBackup(backup, "replace");
    expect(countRewatches("movie")).toBe(1);
    expect(listMedia({ type: "movie" }).items.find((i) => i.title === "B")!.rewatches).toBe(1);
    void a;
  });

  it("imports Letterboxd rewatches as rewatches, once, with no second entry", () => {
    const go = (es: LetterboxdEntry[]) => commitLetterboxd(previewLetterboxd(es).map((p) => ({ entry: p.entry, action: p.defaultAction, mediaId: p.mediaId })));
    const counts = go([entry("1", "2019-02-02", false), entry("2", "2022-06-06", true, 5), entry("3", "2024-09-09", true)]);
    expect(counts).toMatchObject({ created: 1, rewatches: 2 });
    expect(countMedia().movie).toBe(1);
    const id = listMedia({ type: "movie" }).items[0].id;
    expect(getMediaDetail(id)!.review.watchedOn).toBe("2019-02-02");
    expect(listRewatches(id).map((w) => [w.watchedOn, w.rating])).toEqual([["2022-06-06", 5], ["2024-09-09", 4]]);
    // the same diary again: nothing new
    go([entry("1", "2019-02-02", false), entry("2", "2022-06-06", true, 5), entry("3", "2024-09-09", true)]);
    go([entry("2", "2022-06-06", true, 5)]);
    expect(listRewatches(id)).toHaveLength(2);
    expect(countMedia().movie).toBe(1);
  });
});
