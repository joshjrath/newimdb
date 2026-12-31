import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDatabase, setDbForTests } from "@/lib/db";
import { createMedia, getMediaDetail, setAssessment } from "@/lib/repo/media";
import { createList } from "@/lib/repo/lists";
import { buildInventory, compareInventories } from "@/lib/backup/inventory";
import { checkDatabase, createFullBackup, extractTar, sha256File } from "@/lib/backup/archive";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "watch-backup-test-"));
let db: ReturnType<typeof openDatabase>;

beforeAll(() => {
  db = openDatabase(path.join(dir, "watch.db"));
  setDbForTests(db);
  const film = createMedia({ type: "movie", metadata: { title: "Kept Film", year: 2020, posterUrl: "/api/uploads/00000000-0000-0000-0000-000000000001.png" }, review: { rating: 4.5, body: "Loved it" }, tags: ["Cinema"] });
  const show = createMedia({
    type: "tv",
    metadata: { title: "Kept Show" },
    segments: [{ kind: "season", label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: 2, episodes: [1, 2].map((n) => ({ number: n, title: null, airDate: "2020-01-0" + n, overview: null, providerRef: null })) }],
  });
  const ep = getMediaDetail(show.id)!.segments[0].episodes[0];
  setAssessment(show.id, ep.id, { state: "watched", rating: 4, favorite: true });
  createList({ name: "Favourites", mediaIds: [film.id, show.id] });
  fs.mkdirSync(path.join(dir, "uploads"));
  fs.writeFileSync(path.join(dir, "uploads", "00000000-0000-0000-0000-000000000001.png"), Buffer.from("89504e470d0a1a0a0000000d49484452", "hex"));
});
afterAll(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("full backup", () => {
  it("round-trips: restored copy is byte-identical in every table and every personal record", async () => {
    const live = buildInventory(db);
    const r = await createFullBackup(db, dir, { outDir: dir });
    expect(r.checks.ok).toBe(true);
    expect(r.sha256).toBe(sha256File(r.file));
    const out = fs.mkdtempSync(path.join(dir, "restore-"));
    const names = extractTar(r.file, out);
    expect(names).toEqual(expect.arrayContaining(["watch.db", "uploads/00000000-0000-0000-0000-000000000001.png", "inventory.json", "checks.json", "MANIFEST.sha256", "RESTORE.txt"]));
    for (const line of fs.readFileSync(path.join(out, "MANIFEST.sha256"), "utf8").trim().split("\n")) {
      const [sum, name] = line.split("  ");
      expect(sha256File(path.join(out, name))).toBe(sum);
    }
    const restoredDb = new Database(path.join(out, "watch.db"), { readonly: true });
    expect(checkDatabase(restoredDb).ok).toBe(true);
    const restored = buildInventory(restoredDb);
    restoredDb.close();
    const d = compareInventories(live, restored);
    expect(d.personalIdentical).toBe(true);
    expect(d.tables).toEqual([]);
    expect(restored.summary).toMatchObject({ titles: 2, episodesWatched: 1, episodesRated: 1, episodesFavorite: 1, listMemberships: 2, writtenReviews: 1, titlesWithUploadedPoster: 1 });
    expect(restored.uploads.referenced).toEqual(["00000000-0000-0000-0000-000000000001.png"]);
  });

  it("flags a changed rating even when every count is the same, and names the title", () => {
    const before = buildInventory(db);
    const copy = path.join(dir, "changed.db");
    db.exec(`VACUUM INTO '${copy}'`);
    const c = new Database(copy);
    c.prepare(`UPDATE episode_assessment SET rating = 2 WHERE rating = 4`).run();
    const after = buildInventory(c);
    const uid = (c.prepare(`SELECT uid FROM media WHERE title = 'Kept Show'`).get() as { uid: string }).uid;
    c.close();
    expect(after.summary).toEqual(before.summary);
    const d = compareInventories(before, after);
    expect(d.personalIdentical).toBe(false);
    expect(d.personal.map((p) => p.domain)).toEqual(["episodeAssessments"]);
    expect(d.titlesChanged).toEqual([uid]);
  });

  it("personal fingerprints survive renumbered row ids (only tables change)", () => {
    const before = buildInventory(db);
    const copy = path.join(dir, "renumbered.db");
    db.exec(`VACUUM INTO '${copy}'`);
    const c = new Database(copy);
    c.pragma("foreign_keys = OFF");
    c.transaction(() => {
      // Shift every list id, as a migration that rebuilds a table might.
      c.prepare(`UPDATE list_item SET list_id = list_id + 100`).run();
      c.prepare(`UPDATE list SET id = id + 100`).run();
    })();
    const after = buildInventory(c);
    c.close();
    const d = compareInventories(before, after);
    expect(d.personalIdentical).toBe(true);
    expect(d.tables.map((t) => t.table).sort()).toEqual(["list", "list_item"]);
  });
});
