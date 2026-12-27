import { beforeEach, describe, expect, it } from "vitest";
import { freshDb } from "./helpers";
import { bulkAssess, createMedia, getMediaDetail, setAssessment } from "@/lib/repo/media";
import { exportAll, restoreBackup } from "@/lib/repo/backup";
import { resolveAssessment, UNASSESSED } from "@/lib/domain/assessment";

beforeEach(() => {
  freshDb();
});

describe("episodes okay to watch without the person you watch with", () => {
  it("is its own flag: watching, rating or clearing an episode keeps it", () => {
    let a = resolveAssessment(UNASSESSED, { solo: true });
    expect(a).toMatchObject({ state: "unwatched", solo: true });
    a = resolveAssessment(a, { rating: 3 });
    expect(a).toMatchObject({ state: "watched", rating: 3, solo: true });
    a = resolveAssessment(a, { state: "unwatched" });
    expect(a).toMatchObject({ state: "unwatched", solo: true });
    expect(resolveAssessment(a, { solo: false }).solo).toBe(false);
  });

  it("saves one episode or many, and survives a backup", async () => {
    const id = createMedia({
      type: "tv",
      metadata: { title: "Hunting Brothers", year: 2005 },
      segments: [{ kind: "season", label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: 6 }],
    }).id;
    const eps = getMediaDetail(id)!.segments[0].episodes;
    expect(setAssessment(id, eps[0].id, { solo: true }).solo).toBe(true);
    bulkAssess(id, [eps[2].id, eps[3].id], "solo_on", undefined);
    setAssessment(id, eps[2].id, { state: "watched" });
    const solo = () => getMediaDetail(id)!.segments[0].episodes.filter((e) => e.solo).map((e) => e.number);
    expect(solo()).toEqual([1, 3, 4]);
    bulkAssess(id, [eps[3].id], "solo_off", undefined);
    expect(solo()).toEqual([1, 3]);

    const backup = exportAll();
    freshDb();
    await restoreBackup(backup, "replace");
    const [m] = (getMediaDetailAll());
    expect(m.segments[0].episodes.filter((e) => e.solo).map((e) => e.number)).toEqual([1, 3]);
    expect(m.segments[0].episodes.find((e) => e.number === 3)!.state).toBe("watched");
  });
});

function getMediaDetailAll() {
  // after a restore ids may change: find the show again
  for (let i = 1; i < 50; i++) {
    const d = getMediaDetail(i);
    if (d) return [d];
  }
  return [];
}
