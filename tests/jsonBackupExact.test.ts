/**
 * Regression tests for the JSON backup discrepancies found by the Sprint 05 rehearsal on real data
 * (synthetic titles only). A JSON backup restored into an empty library must give back, exactly:
 * top-list entries and positions (including a finished show that went back to "watching"), rule-added
 * genre links (including ones matched by keywords), manually set statuses, season positions and times,
 * episode provider references and assessment times, and the title's other stored columns.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase, setDbForTests, type DB } from "@/lib/db";
import { createMedia, getMediaDetail, setAssessment } from "@/lib/repo/media";
import { setTopList } from "@/lib/repo/rankings";
import { createGenre } from "@/lib/repo/genres";
import { exportAll, restoreBackup, backupSchema } from "@/lib/repo/backup";
import { buildInventory, compareInventories } from "@/lib/backup/inventory";

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "watch-json-exact-"));

function freshDb(): DB {
  const db = openDatabase(":memory:");
  setDbForTests(db);
  return db;
}

/** Rows keyed by stable references (title uid, season position, episode number): internal ids left out. */
function snapshot(db: DB) {
  const SEG = `m.uid || '|' || s.position || '|' || s.label`;
  const q = (sql: string) => db.prepare(sql).all() as Record<string, unknown>[];
  const strip = (rows: Record<string, unknown>[]) => rows.map(({ id, media_id, segment_id, episode_id, ...r }) => (void id, void media_id, void segment_id, void episode_id, r));
  return {
    media: strip(q(`SELECT * FROM media ORDER BY uid`)),
    review: q(`SELECT m.uid, r.* FROM review r JOIN media m ON m.id = r.media_id ORDER BY m.uid`).map(({ media_id, ...r }) => (void media_id, r)),
    segments: strip(q(`SELECT m.uid, s.* FROM segment s JOIN media m ON m.id = s.media_id ORDER BY m.uid, s.position, s.label`)),
    episodes: strip(q(`SELECT ${SEG} AS seg, e.* FROM episode e JOIN segment s ON s.id = e.segment_id JOIN media m ON m.id = s.media_id ORDER BY seg, e.number`)),
    assessments: strip(q(`SELECT ${SEG} AS seg, e.number, a.* FROM episode_assessment a JOIN episode e ON e.id = a.episode_id JOIN segment s ON s.id = e.segment_id JOIN media m ON m.id = s.media_id ORDER BY seg, e.number`)),
    genres: q(`SELECT m.uid, g.name, x.state FROM media_genre x JOIN media m ON m.id = x.media_id JOIN genre g ON g.id = x.genre_id ORDER BY m.uid, g.name`),
    rankings: q(`SELECT x.kind, m.uid, x.position FROM ranking_item x JOIN media m ON m.id = x.media_id ORDER BY x.kind, x.position`),
  };
}

let ids: { ranked: number[]; rewatching: number; keyworded: number; manual: number; gapped: number };

function library(db: DB) {
  const anime = [1, 2, 3].map((n) =>
    createMedia({
      type: "anime",
      metadata: { title: `Ranked Anime ${n}`, year: 2010 + n },
      review: { rating: 4, status: "completed" },
      segments: [{ kind: "season", label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: 2, episodes: [1, 2].map((e) => ({ number: e, title: `Ep ${e}`, airDate: null, overview: null, providerRef: `ref-${n}-${e}` })) }],
    }).id,
  );
  setTopList("anime", anime);
  // A finished show that got a new season: back to "watching", but the app keeps its place in the top list.
  db.prepare(`UPDATE review SET status = 'watching' WHERE media_id = ?`).run(anime[1]);
  // Rule-added genre matched only by the title's keywords (which a restore must carry).
  createGenre("Heist", { genres: [], keywords: ["bank heist"] } as never, db);
  const keyworded = createMedia({ type: "movie", metadata: { title: "Vault Job", year: 2019 }, review: { rating: 3.5 } }).id;
  db.prepare(`UPDATE media SET keywords = ?, keywords_fetched_at = '2026-05-01T00:00:00.000Z', imdb_rating = 7.4, imdb_votes = 1234, imdb_rating_at = '2026-05-02T00:00:00.000Z', filler_note = 'checked' WHERE id = ?`)
    .run(JSON.stringify(["bank heist"]), keyworded);
  createGenre("Heist2", { genres: [], keywords: ["bank heist"] } as never, db); // applied now that the keywords exist
  // A status you set yourself.
  const manual = createMedia({ type: "tv", metadata: { title: "Manual Show", year: 2015 }, review: { status: "on_hold" } }).id;
  db.prepare(`UPDATE review SET status_manual_at = '2026-04-03T10:00:00.000Z' WHERE media_id = ?`).run(manual);
  // Seasons with a gap in their positions, older times, and an assessment row with default values.
  const gapped = createMedia({
    type: "anime",
    metadata: { title: "Gapped Anime", year: 2005 },
    segments: [
      { kind: "special", label: "Specials", seasonNumber: null, courNumber: null, episodeCount: 1, episodes: [{ number: 1, title: "SP", airDate: null, overview: null, providerRef: "sp-1" }] },
      { kind: "ova", label: "OVA", seasonNumber: null, courNumber: null, episodeCount: 2, episodes: [1, 2].map((e) => ({ number: e, title: `OVA ${e}`, airDate: null, overview: null, providerRef: `ova-${e}` })) },
    ],
  }).id;
  const segs = getMediaDetail(gapped)!.segments;
  db.prepare(`UPDATE segment SET position = 3, created_at = '2024-01-01T00:00:00.000Z', updated_at = '2024-02-02T00:00:00.000Z' WHERE id = ?`).run(segs[1].id);
  db.prepare(`UPDATE segment SET created_at = '2023-01-01T00:00:00.000Z', updated_at = '2023-02-02T00:00:00.000Z' WHERE id = ?`).run(segs[0].id);
  setAssessment(gapped, segs[1].episodes[0].id, { state: "watched", rating: 4 });
  db.prepare(`UPDATE episode_assessment SET updated_at = '2024-03-03T00:00:00.000Z' WHERE episode_id = ?`).run(segs[1].episodes[0].id);
  db.prepare(`INSERT INTO episode_assessment (episode_id, updated_at) VALUES (?, '2024-04-04T00:00:00.000Z')`).run(segs[1].episodes[1].id);
  db.prepare(`UPDATE media SET updated_at = '2025-01-01T00:00:00.000Z', version = 7 WHERE id = ?`).run(gapped);
  ids = { ranked: anime, rewatching: anime[1], keyworded, manual, gapped };
}

describe("JSON backup: exact restore (rehearsal findings)", () => {
  let source: DB;
  beforeEach(() => {
    source = freshDb();
    library(source);
  });

  async function roundTrip() {
    const json = backupSchema.parse(JSON.parse(JSON.stringify(exportAll(source))));
    const target = freshDb();
    await restoreBackup(json, "replace", target);
    return { json, target };
  }

  it("restores every stored value exactly, not only the personal fingerprints", async () => {
    const before = snapshot(source);
    const inventory = buildInventory(source);
    const { target } = await roundTrip();
    expect(snapshot(target)).toEqual(before);
    const d = compareInventories(inventory, buildInventory(target));
    expect(d.personal).toEqual([]);
    expect(d.titlesChanged).toEqual([]);
  });

  it("keeps a ranked show that went back to watching, at its recorded position", async () => {
    const { target } = await roundTrip();
    const rows = target.prepare(`SELECT m.title, x.position FROM ranking_item x JOIN media m ON m.id = x.media_id WHERE x.kind = 'anime' ORDER BY x.position`).all();
    expect(rows).toEqual([{ title: "Ranked Anime 1", position: 1 }, { title: "Ranked Anime 2", position: 2 }, { title: "Ranked Anime 3", position: 3 }]);
  });

  it("keeps rule-added genres matched by keywords, and the keywords themselves", async () => {
    const before = source.prepare(`SELECT g.name, x.state FROM media_genre x JOIN genre g ON g.id = x.genre_id WHERE x.media_id = ? ORDER BY g.name`).all(ids.keyworded);
    expect(before.length).toBeGreaterThan(0);
    const { target } = await roundTrip();
    const id = (target.prepare(`SELECT id FROM media WHERE title = 'Vault Job'`).get() as { id: number }).id;
    expect(target.prepare(`SELECT g.name, x.state FROM media_genre x JOIN genre g ON g.id = x.genre_id WHERE x.media_id = ? ORDER BY g.name`).all(id)).toEqual(before);
    expect((target.prepare(`SELECT keywords FROM media WHERE id = ?`).get(id) as { keywords: string }).keywords).toBe(JSON.stringify(["bank heist"]));
  });

  it("keeps a manually set status marked as manual", async () => {
    const { target } = await roundTrip();
    expect(target.prepare(`SELECT r.status, r.status_manual_at FROM review r JOIN media m ON m.id = r.media_id WHERE m.title = 'Manual Show'`).get())
      .toEqual({ status: "on_hold", status_manual_at: "2026-04-03T10:00:00.000Z" });
  });

  it("keeps season positions and times, episode provider references and assessment times", async () => {
    const { target } = await roundTrip();
    const segs = target.prepare(`SELECT s.label, s.position, s.created_at, s.updated_at FROM segment s JOIN media m ON m.id = s.media_id WHERE m.title = 'Gapped Anime' ORDER BY s.position`).all();
    expect(segs).toEqual([
      { label: "Specials", position: 0, created_at: "2023-01-01T00:00:00.000Z", updated_at: "2023-02-02T00:00:00.000Z" },
      { label: "OVA", position: 3, created_at: "2024-01-01T00:00:00.000Z", updated_at: "2024-02-02T00:00:00.000Z" },
    ]);
    const eps = target.prepare(`SELECT e.number, e.provider_ref, a.state, a.updated_at FROM episode e JOIN segment s ON s.id = e.segment_id JOIN media m ON m.id = s.media_id LEFT JOIN episode_assessment a ON a.episode_id = e.id WHERE m.title = 'Gapped Anime' AND s.label = 'OVA' ORDER BY e.number`).all();
    expect(eps).toEqual([
      { number: 1, provider_ref: "ova-1", state: "watched", updated_at: "2024-03-03T00:00:00.000Z" },
      { number: 2, provider_ref: "ova-2", state: "unwatched", updated_at: "2024-04-04T00:00:00.000Z" },
    ]);
  });

  it("restoring the same backup again (merge) really replaces the titles and changes nothing", async () => {
    const { json, target } = await roundTrip();
    const after = snapshot(target);
    const r = await restoreBackup(json, "merge", target);
    expect(r.replaced).toBe(json.media.length); // not skipped as "changed since the backup"
    expect(snapshot(target)).toEqual(after);
  });

  it("older backups without the new fields still restore (recalculated as before)", async () => {
    const old = JSON.parse(JSON.stringify(exportAll(source)));
    for (const m of old.media) {
      delete m.autoGenres; delete m.record; delete m.review.statusManualAt;
      for (const s of m.segments) { delete s.position; delete s.createdAt; delete s.updatedAt; for (const e of s.episodes) { delete e.providerRef; delete e.assessmentUpdatedAt; } }
    }
    for (const t of old.rankings.top) delete t.positions;
    const target = freshDb();
    const r = await restoreBackup(backupSchema.parse(old), "replace", target);
    expect(r.created).toBe(old.media.length);
    expect((target.prepare(`SELECT COUNT(*) n FROM ranking_item WHERE kind = 'anime'`).get() as { n: number }).n).toBe(3);
  });
});
