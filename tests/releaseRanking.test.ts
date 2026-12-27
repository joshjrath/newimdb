import { beforeEach, describe, expect, it } from "vitest";
import { freshDb } from "./helpers";
import { getDb } from "@/lib/db";
import { createMedia } from "@/lib/repo/media";
import { getReleaseRanking, releaseYears, setReleaseOrder } from "@/lib/repo/releaseRanking";

beforeEach(() => {
  freshDb();
});

const movie = (title: string, releaseDate: string | null, rating: number | null, year = releaseDate ? Number(releaseDate.slice(0, 4)) : 2026) => {
  const id = createMedia({ type: "movie", metadata: { title, year, releaseDate }, review: { status: "completed", rating } }).id;
  return id;
};

describe("release-year rankings", () => {
  it("ranks the year's releases by rating, whenever you watched them, and keeps your order for ties", () => {
    const doomsday = movie("Avengers: Doomsday", "2026-12-18", 5);
    const dune = movie("Dune: Part Three", "2026-12-18", 5);
    const odyssey = movie("The Odyssey", "2026-07-17", 4.5);
    movie("The Batman", "2022-03-04", 5); // watched this year, released years ago: not in 2026
    const unrated = movie("Seen Not Rated", "2026-03-01", null);
    let r = getReleaseRanking(2026);
    expect(r.ranked.map((i) => i.id)).toEqual([doomsday, dune, odyssey]);
    expect(r.unrated.map((i) => i.id)).toEqual([unrated]);
    expect(r.ranked[2].month).toBe(7);
    expect(releaseYears()).toEqual([{ year: 2026, count: 4 }, { year: 2022, count: 1 }]);

    setReleaseOrder(2026, [dune, doomsday, odyssey]);
    r = getReleaseRanking(2026);
    expect(r.ranked.map((i) => i.id)).toEqual([dune, doomsday, odyssey]);
    // a rating still beats your order: re-rate and it moves
    getDb().prepare(`UPDATE review SET rating = 4 WHERE media_id = ?`).run(dune);
    expect(getReleaseRanking(2026).ranked.map((i) => i.id)).toEqual([doomsday, odyssey, dune]);
  });

  it("uses the entry's year when there's no release date", () => {
    const id = movie("Only A Year", null, 3, 2025);
    expect(getReleaseRanking(2025).ranked.map((i) => [i.id, i.month])).toEqual([[id, null]]);
  });
});
