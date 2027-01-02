import { beforeEach, describe, expect, it } from "vitest";
import { freshDb } from "./helpers";
import { getDb } from "@/lib/db";
import { bulkUpdate, createMedia, deleteMedia, getMediaDetail, setAssessment } from "@/lib/repo/media";
import { listRecentlyDeleted, restoreRecentlyDeleted } from "@/lib/repo/eco/recovery";

const dump = () => {
  const db = getDb();
  const t = (sql: string) => JSON.stringify(db.prepare(sql).all());
  return [
    t(`SELECT * FROM media ORDER BY id`),
    t(`SELECT * FROM review ORDER BY media_id`),
    t(`SELECT * FROM segment ORDER BY id`),
    t(`SELECT * FROM episode ORDER BY id`),
    t(`SELECT * FROM episode_assessment ORDER BY episode_id`),
  ].join("\n");
};
const ep = (n: number) => ({ number: n, title: `Ep ${n}`, airDate: "2024-01-0" + n, overview: null, providerRef: null });
const show = (title: string) => {
  const m = createMedia({
    type: "tv",
    metadata: { title, year: 2024 },
    review: { status: "on_hold", rating: 4, body: "Fictional notes." },
    segments: [{ kind: "season", label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: 3, episodes: [ep(1), ep(2), ep(3)] }],
  });
  const eps = getMediaDetail(m.id)!.segments[0].episodes;
  setAssessment(m.id, eps[0].id, { state: "watched", rating: 4.5 });
  setAssessment(m.id, eps[1].id, { state: "watched" });
  return m.id;
};

beforeEach(() => freshDb());

describe("deleting a title is recoverable", () => {
  it("a deleted title is listed in Recently deleted and restores exactly", () => {
    const keep = show("Harbor Lights (fictional)");
    const gone = show("Paper Comets (fictional)");
    const before = dump();
    expect(deleteMedia([gone])).toBe(1);
    expect(getMediaDetail(gone)).toBeNull();
    expect(getMediaDetail(keep)).not.toBeNull();
    const list = listRecentlyDeleted();
    const entry = list.items.find((i) => i.entity === "media" && i.entityId === gone)!;
    expect(entry).toBeTruthy();
    expect(entry.name).toBe("Paper Comets (fictional)");
    expect(entry.contents.find((c) => c.table === "episode")?.count).toBe(3);
    restoreRecentlyDeleted(entry.token);
    expect(dump()).toBe(before); // same ids, ratings, progress and timestamps
  });
  it("a bulk delete is one restorable entry for all the titles", () => {
    const a = show("North Pier (fictional)");
    const b = show("South Pier (fictional)");
    const before = dump();
    expect(bulkUpdate([a, b], "delete", {})).toBe(2);
    const entry = listRecentlyDeleted().items.find((i) => i.label === "2 titles")!;
    expect(entry.contents.find((c) => c.table === "media")?.count).toBe(2);
    restoreRecentlyDeleted(entry.token);
    expect(dump()).toBe(before);
  });
});
