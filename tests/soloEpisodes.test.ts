import { beforeEach, describe, expect, it } from "vitest";
import { freshDb } from "./helpers";
import { getDb } from "@/lib/db";
import { bulkAssess, createMedia, getMediaDetail, setAssessment, setWatchDefault } from "@/lib/repo/media";
import { exportAll, restoreBackup } from "@/lib/repo/backup";
import { resolveAssessment, UNASSESSED } from "@/lib/domain/assessment";

beforeEach(() => {
  freshDb();
});

const show = () =>
  createMedia({
    type: "tv",
    metadata: { title: "Hunting Brothers", year: 2005 },
    segments: [{ kind: "season", label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: 6 }],
  }).id;
const only = (id: number) => getMediaDetail(id)!.segments[0].episodes.map((e) => e.company ?? "-").join(" ");

describe("watching with someone, or on your own", () => {
  it("is its own mark: watching, rating or clearing an episode keeps it", () => {
    let a = resolveAssessment(UNASSESSED, { company: "alone" });
    expect(a).toMatchObject({ state: "unwatched", company: "alone" });
    a = resolveAssessment(a, { rating: 3 });
    expect(a).toMatchObject({ state: "watched", rating: 3, company: "alone" });
    a = resolveAssessment(a, { state: "unwatched" });
    expect(a.company).toBe("alone");
    expect(resolveAssessment(a, { company: null }).company).toBeNull();
  });

  it("marks either way, one or many; the show's default leaves marks alone", () => {
    const id = show();
    const eps = getMediaDetail(id)!.segments[0].episodes;
    expect(getMediaDetail(id)!.watchDefault).toBeNull(); // together, until you say otherwise
    expect(setAssessment(id, eps[0].id, { company: "alone" }).company).toBe("alone");
    bulkAssess(id, [eps[2].id, eps[3].id], "company_together", undefined);
    setAssessment(id, eps[2].id, { state: "watched" });
    expect(only(id)).toBe("alone - together together - -");
    bulkAssess(id, [eps[3].id], "company_default", undefined);
    setWatchDefault(id, "alone");
    expect(getMediaDetail(id)!.watchDefault).toBe("alone");
    expect(only(id)).toBe("alone - together - - -");
  });

  it("survives a backup, and reads older backups", async () => {
    const id = show();
    const eps = getMediaDetail(id)!.segments[0].episodes;
    setAssessment(id, eps[1].id, { company: "together" });
    setAssessment(id, eps[4].id, { company: "alone" });
    setWatchDefault(id, "alone");
    const backup = exportAll() as ReturnType<typeof exportAll>;
    // an older backup: { solo: true } meant "okay on your own"
    const old = JSON.parse(JSON.stringify(backup));
    const oldEp = old.media[0].segments[0].episodes;
    delete oldEp[4].company;
    oldEp[4].solo = true;

    for (const b of [backup, old]) {
      freshDb();
      await restoreBackup(b, "replace");
      const mid = (getDb().prepare(`SELECT id FROM media`).get() as { id: number }).id;
      expect(only(mid)).toBe("- together - - alone -");
      expect(getMediaDetail(mid)!.watchDefault).toBe("alone");
    }
  });
});
