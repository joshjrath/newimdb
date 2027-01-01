import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { MIGRATIONS, openDatabase, setDbForTests } from "@/lib/db";
import { createMedia, getMediaDetail, setAssessment } from "@/lib/repo/media";
import { createList } from "@/lib/repo/lists";
import { setTopList } from "@/lib/repo/rankings";
import { addRewatch } from "@/lib/repo/rewatches";
import { buildInventory, compareInventories } from "@/lib/backup/inventory";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "watch-mig25-"));
process.env.DATA_DIR = dir;

describe("migration 25 on a v24 library", () => {
  it("keeps every personal record identical, snapshots first, and backfills provider ids", () => {
    const file = path.join(dir, "watch.db");
    // A database exactly as the previous release left it (schema v24).
    const old = new Database(file);
    old.pragma("journal_mode = WAL");
    old.pragma("foreign_keys = ON");
    old.exec(`CREATE TABLE schema_version (version INTEGER NOT NULL); INSERT INTO schema_version VALUES (0);`);
    for (let i = 0; i < 24; i++) old.exec(MIGRATIONS[i]);
    old.prepare(`UPDATE schema_version SET version = 24`).run();
    setDbForTests(old as never);
    const film = createMedia({ type: "movie", metadata: { title: "Kept Film", imdbId: "tt7654321", tmdbId: 42 }, review: { rating: 4.5, body: "Words", status: "completed", watchedOn: "2024-01-02", watchedIn: "theater" } });
    const show = createMedia({
      type: "anime",
      metadata: { title: "Kept Anime", anilistId: 99, malId: 77 },
      segments: [{ kind: "season", label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: 2, episodes: [1, 2].map((n) => ({ number: n, title: null, airDate: "2020-01-01", overview: null, providerRef: null })) }],
    });
    const ep = getMediaDetail(show.id)!.segments[0].episodes[0];
    setAssessment(show.id, ep.id, { state: "watched", rating: 3.5, favorite: true });
    createList({ name: "Both", mediaIds: [film.id, show.id] });
    setTopList("movie", [film.id]);
    addRewatch(film.id, { watchedOn: "2025-02-03", rating: 5, note: "Again" });
    const before = buildInventory(old as never);
    old.close();

    const db = openDatabase(file); // runs migration 25
    expect((db.prepare(`SELECT version FROM schema_version`).get() as { version: number }).version).toBe(MIGRATIONS.length);
    const after = buildInventory(db);
    const diff = compareInventories(before, after);
    expect(diff.personal).toEqual([]);
    expect(diff.titlesChanged).toEqual([]);
    expect(diff.titlesMissing).toEqual([]);
    const ids = db.prepare(`SELECT provider, external_id FROM media_external_id ORDER BY provider`).all();
    expect(ids).toEqual(
      expect.arrayContaining([
        { provider: "imdb", external_id: "tt7654321" },
        { provider: "tmdb:movie", external_id: "42" },
        { provider: "anilist", external_id: "99" },
        { provider: "mal", external_id: "77" },
      ]),
    );
    const snaps = fs.readdirSync(path.join(dir, "backups")).filter((f) => f.includes("before-schema-25"));
    expect(snaps.length).toBe(1);
    db.close();
  });
});
