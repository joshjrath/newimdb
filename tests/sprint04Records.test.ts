import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase, setDbForTests, getDb, type DB } from "@/lib/db";
import { createMedia, getMediaDetail } from "@/lib/repo/media";
import { exportAll, restoreBackup, backupSchema } from "@/lib/repo/backup";
import { buildInventory, compareInventories, VOLATILE_TABLES } from "@/lib/backup/inventory";
import { ECO_TABLES } from "@/lib/repo/ecoBackup";
import { addCharacter } from "@/lib/repo/eco/ratings";
import { createFranchise } from "@/lib/repo/eco/franchises";
import { addUnits } from "@/lib/repo/eco/units";
import { startRun } from "@/lib/repo/eco/runs";
import { addAccess } from "@/lib/repo/eco/works";

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "watch-s04-"));
const fresh = () => {
  const db = openDatabase(":memory:");
  setDbForTests(db);
  return db;
};
beforeEach(() => void fresh());
const T = "2026-11-01T10:00:00.000Z";

/** A fictional library with one of every Sprint 04 record (and every new column on older tables in use). */
import { sprint04Library } from "./helpers/sprint04Library";
export { sprint04Library };

const S4_DOMAINS = ["storyParts", "storyPartRanges", "viewingOrders", "viewingOrderItems", "episodeClassifications", "episodeReviews", "episodeRewatches", "adaptationMappings", "credits", "themeSongs", "languagePreferences", "characterRelations", "loreEntities", "loreLinks", "subjectRatings", "subjectScores", "ratingTemplates", "ratingHistory", "gameItems", "playthroughDetails", "moments", "momentCharacters", "momentCollections", "momentCollectionItems", "memories", "memoryLinks", "wikiNotes", "wikiLinks", "wikiRevisions", "hallOfFame", "awardCeremonies", "awardCategories", "awardNominees", "metadataReviewDismissals", "importBatches", "passkeys", "connectedApps", "connectedAppScopes", "syncHistory", "importedAppRecords", "characterVersions", "characterFirstAppearances", "criterionDescriptions", "titleSubtypes", "collectionOwnership", "challenges", "importRecordBatches"];

describe("Sprint 04 records: fingerprints, backup and restore", () => {
  it("every new personal record type is fingerprinted", () => {
    sprint04Library(getDb());
    const inv = buildInventory(getDb());
    for (const d of S4_DOMAINS) expect(inv.personal[d]?.count, d).toBeGreaterThan(0);
  });

  it("every table is either in a backup or explicitly volatile/derived", () => {
    const db = getDb();
    const eco = new Set(ECO_TABLES.map((t) => t.table));
    // Tables carried by the v2 part of the backup (titles, reviews, episodes, lists, boards…).
    const v2 = new Set(["media", "review", "watch_log", "segment", "episode", "episode_assessment", "list", "list_item", "ranking_board", "board_top", "board_tier", "ranking_item", "tier_item", "release_rank", "tag", "media_tag", "genre", "media_genre", "arc", "person", "media_person", "media_alias", "import_record", "anticipation", "job_setting", "recommendation_dismissed", "schema_version", "criterion_score"]);
    const missing = (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`).all() as { name: string }[])
      .map((r) => r.name)
      .filter((t) => !eco.has(t) && !v2.has(t) && !VOLATILE_TABLES.has(t));
    expect(missing).toEqual([]);
  });

  it("round-trips every Sprint 04 record into an empty library exactly (ids may differ, identity doesn't)", async () => {
    sprint04Library(getDb());
    const before = buildInventory(getDb());
    const b = backupSchema.parse(JSON.parse(JSON.stringify(exportAll())));
    expect(JSON.stringify(b)).not.toContain("secret-hash"); // connection tokens never leave in a backup
    fresh();
    const r = await restoreBackup(b, "replace");
    expect(r.ecosystem?.unresolved).toEqual({});
    const after = buildInventory(getDb());
    expect(compareInventories(before, after).personal).toEqual([]);
    for (const d of S4_DOMAINS) expect(after.personal[d]?.sha256, d).toBe(before.personal[d]?.sha256);
    const saved = JSON.parse((getDb().prepare(`SELECT value FROM app_setting WHERE key = 'compare.saved'`).get() as { value: string }).value);
    const ids = saved[0].subjects.split(",").map((p: string) => Number(p.split(":")[1]));
    expect(ids.map((id: number) => (getDb().prepare(`SELECT name FROM character WHERE id = ?`).get(id) as { name: string }).name)).toEqual(["Aster", "Vex"]);
    // a restored connection has no token: it must be paired again
    expect(getDb().prepare(`SELECT inbound_token_hash FROM bridge_connection`).get()).toEqual({ inbound_token_hash: null });
  });

  it("restoring twice changes nothing (idempotent) and a merge restore keeps everything", async () => {
    sprint04Library(getDb());
    const before = buildInventory(getDb());
    const b = backupSchema.parse(JSON.parse(JSON.stringify(exportAll())));
    await restoreBackup(b, "merge", getDb(), { overwriteNewer: true });
    await restoreBackup(b, "merge", getDb(), { overwriteNewer: true });
    expect(compareInventories(before, buildInventory(getDb())).personal).toEqual([]);
  });

  it("a Sprint 03 backup (no Sprint 04 columns) restores with defaults, never NULL into required columns", async () => {
    sprint04Library(getDb());
    const j = JSON.parse(JSON.stringify(exportAll()));
    for (const t of ["character", "goal", "media_access", "character_role", "media_detail", "rating_criterion"])
      for (const row of j.ecosystem.tables[t] ?? []) for (const c of ["aliases", "version_label", "title", "kind", "ref", "note", "condition", "wishlist", "collector", "first_certainty", "continuity", "subtype", "description"]) if (c !== "note" || t === "goal") delete row[c];
    delete j.ecosystem.importRecordLinks;
    fresh();
    const r = await restoreBackup(backupSchema.parse(j), "replace");
    expect(r.ecosystem?.unresolved).toEqual({});
    expect(getDb().prepare(`SELECT aliases FROM character LIMIT 1`).get()).toEqual({ aliases: "[]" });
    expect(getDb().prepare(`SELECT kind, note FROM goal LIMIT 1`).get()).toEqual({ kind: "metric", note: "" });
  });

  it("a merge restore never overwrites a newer personal value on a polymorphic record (arc rating edited after the backup)", async () => {
    sprint04Library(getDb());
    const b = backupSchema.parse(JSON.parse(JSON.stringify(exportAll())));
    getDb().prepare(`UPDATE subject_rating SET rating = 2.5, review = 'Changed my mind' WHERE subject = 'story_part'`).run();
    await restoreBackup(b, "merge", getDb(), { overwriteNewer: true });
    expect(getDb().prepare(`SELECT rating, review FROM subject_rating WHERE subject = 'story_part'`).get()).toEqual({ rating: 2.5, review: "Changed my mind" });
    // and it still points at the same arc, by identity
    expect(getDb().prepare(`SELECT p.uid FROM subject_rating r JOIN story_part p ON p.id = r.subject_id WHERE r.subject = 'story_part'`).get()).toEqual({ uid: "sp-arc" });
  });
});
