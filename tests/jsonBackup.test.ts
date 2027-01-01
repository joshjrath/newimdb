import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase, setDbForTests, getDb } from "@/lib/db";
import { createMedia, getMediaDetail, setAssessment } from "@/lib/repo/media";
import { createList } from "@/lib/repo/lists";
import { setTopList } from "@/lib/repo/rankings";
import { addArc } from "@/lib/repo/arcs";
import { addRewatch } from "@/lib/repo/rewatches";
import { createPerson } from "@/lib/repo/people";
import { createBoard, setBoardTop } from "@/lib/repo/boards";
import { exportAll, restoreBackup, backupSchema } from "@/lib/repo/backup";
import { buildInventory, compareInventories } from "@/lib/backup/inventory";

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "watch-json-"));

function library() {
  const db = openDatabase(":memory:");
  setDbForTests(db);
  const sam = createPerson("Sam");
  createPerson("Nobody yet"); // a person with no titles
  const film = createMedia({ type: "movie", metadata: { title: "JSON Film", year: 2021 }, review: { rating: 4.5, body: "Great", status: "completed", watchedOn: "2021-03-04" }, tags: ["Cinema"], people: [sam.id] });
  const show = createMedia({
    type: "anime",
    metadata: { title: "JSON Anime", year: 2020 },
    segments: [{ kind: "season", label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: 3, episodes: [1, 2, 3].map((n) => ({ number: n, title: `Ep ${n}`, airDate: "2020-01-0" + n, overview: null, providerRef: null })) }],
  });
  const eps = getMediaDetail(show.id)!.segments[0].episodes;
  setAssessment(show.id, eps[0].id, { state: "watched", rating: 3.5, favorite: true });
  setAssessment(show.id, eps[1].id, { filler: true, state: "skipped" });
  addArc(show.id, { name: "Opening arc", firstEp: 1, lastEp: 2 });
  createList({ name: "Mixed", mediaIds: [show.id, film.id] });
  setTopList("movie", [film.id]);
  const board = createBoard({ name: "Best of", source: "custom" as never });
  setBoardTop(board, [film.id]);
  addRewatch(film.id, { watchedOn: "2022-05-05", rating: 5, note: "Again" });
  getDb().prepare(`INSERT INTO recommendation_dismissed (key, title, dismissed_at) VALUES ('tmdb:1', 'Nope', '2026-01-01')`).run();
  getDb().prepare(`UPDATE media SET episode_view = 'arcs' WHERE id = ?`).run(show.id);
  return { film, show };
}

const VOLATILE_DIFFS = new Set(["audit_event", "app_flag", "session", "release", "release_cache", "recommendation", "anime_catalog", "artwork_palette"]);

describe("JSON backup v2", () => {
  beforeEach(() => library());

  it("restores into an empty library with every personal record identical", async () => {
    const before = buildInventory(getDb());
    const json = JSON.parse(JSON.stringify(exportAll()));
    expect(backupSchema.parse(json).version).toBe(2);
    const fresh = openDatabase(":memory:");
    setDbForTests(fresh);
    await restoreBackup(backupSchema.parse(json), "replace");
    const after = buildInventory(getDb());
    const d = compareInventories(before, after);
    expect(d.personal).toEqual([]);
    expect(d.titlesChanged).toEqual([]);
    expect(d.titlesMissing).toEqual([]);
  });

  it("merge restore over the same library loses no link (lists, arcs, boards, rewatches, rankings)", async () => {
    const before = buildInventory(getDb());
    await restoreBackup(backupSchema.parse(JSON.parse(JSON.stringify(exportAll()))), "merge");
    const after = buildInventory(getDb());
    const d = compareInventories(before, after);
    expect(d.personal).toEqual([]);
    expect(d.titlesChanged).toEqual([]);
  });

  it("merge restore keeps links made after the backup was taken", async () => {
    const backup = backupSchema.parse(JSON.parse(JSON.stringify(exportAll())));
    const film = getDb().prepare(`SELECT id FROM media WHERE title = 'JSON Film'`).get() as { id: number };
    createList({ name: "Made later", mediaIds: [film.id] });
    addRewatch(film.id, { watchedOn: "2026-06-06", rating: 4, note: "Later" });
    await restoreBackup(backup, "merge");
    const newId = (getDb().prepare(`SELECT id FROM media WHERE title = 'JSON Film'`).get() as { id: number }).id;
    expect(getDb().prepare(`SELECT l.name FROM list_item i JOIN list l ON l.id = i.list_id WHERE i.media_id = ? ORDER BY l.name`).all(newId)).toEqual([{ name: "Made later" }, { name: "Mixed" }]);
    expect((getDb().prepare(`SELECT COUNT(*) n FROM watch_log WHERE media_id = ?`).get(newId) as { n: number }).n).toBe(2);
  });

  it("older v1 backups still restore", async () => {
    const v1 = { ...JSON.parse(JSON.stringify(exportAll())), version: 1 };
    for (const k of ["lists", "boards", "people", "dismissed", "imports", "jobSettings"]) delete v1[k];
    const fresh = openDatabase(":memory:");
    setDbForTests(fresh);
    const r = await restoreBackup(backupSchema.parse(v1), "replace");
    expect(r.created).toBe(2);
  });
});
void VOLATILE_DIFFS;
