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
export function sprint04Library(db: DB) {
  const show = createMedia({ type: "anime", metadata: { title: "Fictional Saga" }, segments: [{ kind: "season", label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: 3 }] });
  const manga = createMedia({ type: "manga", metadata: { title: "Fictional Saga (manga)" } });
  const game = createMedia({ type: "game", metadata: { title: "Fictional Quest" } });
  const eps = getMediaDetail(show.id)!.segments[0].episodes;
  const seg = getMediaDetail(show.id)!.segments[0];
  addUnits(manga.id, [{ kind: "chapter", number: "1" }, { kind: "chapter", number: "2" }]);
  const units = db.prepare(`SELECT id FROM reading_unit WHERE media_id = ? ORDER BY sort_key`).all(manga.id) as { id: number }[];
  const hero = addCharacter({ name: "Aster", mediaId: show.id, role: "protagonist" });
  const alt = addCharacter({ name: "Aster (alternate)", mediaId: show.id, role: "protagonist" });
  const rival = addCharacter({ name: "Vex", mediaId: show.id, role: "antagonist" });
  const fr = createFranchise({ name: "Fictional Universe", mediaIds: [show.id, manga.id] });
  const run = startRun(game.id, {});
  addAccess(game.id, { access: "owned", platform: "PC" });
  const x = (sql: string, ...v: unknown[]) => db.prepare(sql).run(...v).lastInsertRowid as number;
  // new columns on older tables
  x(`UPDATE character SET aliases = '["The Star"]', version_label = 'Alt timeline', version_of = ?, franchise_id = ? WHERE id = ?`, hero.id, fr.id, alt.id);
  x(`UPDATE character_role SET first_segment_id = ?, first_episode_id = ?, first_certainty = 'exact' WHERE character_id = ?`, seg.id, eps[1].id, rival.id);
  x(`INSERT OR IGNORE INTO rating_criterion (key, label, kinds, weight, position, hidden, builtin, created_at) VALUES ('design', 'Design', '["character"]', 1, 90, 0, 0, ?)`, T);
  x(`UPDATE rating_criterion SET description = 'How it looks' WHERE key = 'design'`);
  x(`INSERT OR IGNORE INTO media_detail (media_id, updated_at) VALUES (?, ?)`, game.id, T);
  x(`UPDATE media_detail SET subtype = 'visual_novel', track_template = 'rpg' WHERE media_id = ?`, game.id);
  x(`UPDATE media_access SET condition = 'mint', price_cents = 5999, currency = 'USD', acquired_on = '2026-01-02', collector = 1, shelf = 'Shelf A' WHERE media_id = ?`, game.id);
  x(`INSERT INTO goal (metric, period, period_key, target, created_at, title, kind, ref, note) VALUES ('titles','year','2026',1,?,'Finish the universe','franchise',?,'no pressure')`, T, `franchise:${fr.uid}`);
  const listId = x(`INSERT INTO list (name, created_at, updated_at) VALUES ('Watch these (fictional)', ?, ?)`, T, T);
  x(`INSERT INTO goal (metric, period, period_key, target, created_at, title, kind, ref) VALUES ('titles','year','c:2',1,?,'Finish the list','collection',?)`, T, `list:${listId}:all`);
  x(`INSERT INTO app_setting (key, value, updated_at) VALUES ('compare.saved', ?, ?)`, JSON.stringify([{ name: "Rivals", subjects: `character:${hero.id},character:${rival.id}`, savedAt: T }]), T);
  // structure
  const saga = x(`INSERT INTO story_part (uid, media_id, kind, name, position, created_at, updated_at) VALUES ('sp-saga', ?, 'saga', 'First Saga', 1, ?, ?)`, show.id, T, T);
  const arc = x(`INSERT INTO story_part (uid, media_id, parent_id, kind, name, position, canon, created_at, updated_at) VALUES ('sp-arc', ?, ?, 'arc', 'Opening Arc', 1, 'canon', ?, ?)`, show.id, saga, T, T);
  x(`INSERT INTO story_part_range (part_id, from_episode_id, to_episode_id, position) VALUES (?, ?, ?, 0)`, arc, eps[0].id, eps[1].id);
  const vo = x(`INSERT INTO viewing_order (uid, franchise_id, name, kind, created_at, updated_at) VALUES ('vo1', ?, 'My order', 'custom', ?, ?)`, fr.id, T, T);
  x(`INSERT INTO viewing_order_item (order_id, position, media_id, episode_id) VALUES (?, 1, ?, ?)`, vo, show.id, eps[0].id);
  x(`INSERT INTO viewing_order_item (order_id, position, media_id, part_id, unit_id) VALUES (?, 2, ?, ?, ?)`, vo, manga.id, arc, units[0].id);
  x(`INSERT INTO episode_meta (episode_id, canon, source, source_name, certainty, updated_at) VALUES (?, 'filler', 'provider', 'fixture', 'approximate', ?)`, eps[2].id, T);
  x(`INSERT INTO episode_review (episode_id, body, created_at, updated_at) VALUES (?, 'Great opener', ?, ?)`, eps[0].id, T, T);
  x(`INSERT INTO episode_rewatch (uid, episode_id, watched_on, rating, created_at) VALUES ('er1', ?, '2026-03-01', 4.5, ?)`, eps[0].id, T);
  x(`INSERT INTO adaptation_map (uid, media_id, episode_id, part_id, source_media_id, from_unit_id, to_unit_id, precision, created_at, updated_at) VALUES ('am1', ?, ?, ?, ?, ?, ?, 'exact', ?, ?)`, show.id, eps[0].id, arc, manga.id, units[0].id, units[1].id, T, T);
  x(`INSERT INTO credit (media_id, character_id, person, role, language) VALUES (?, ?, 'Fictional VA', 'voice', 'ja')`, show.id, hero.id);
  x(`INSERT INTO credit (media_id, person, role) VALUES (?, 'Studio Fictional', 'studio')`, show.id);
  const theme = x(`INSERT INTO theme_song (uid, media_id, segment_id, kind, number, title, artist, rating, created_at) VALUES ('ts1', ?, ?, 'opening', 1, 'First Light', 'Fictional Band', 5, ?)`, show.id, seg.id, T);
  x(`INSERT INTO media_pref (media_id, audio, languages, updated_at) VALUES (?, 'sub', '["ja"]', ?)`, show.id, T);
  x(`INSERT INTO character_relation (character_id, other_id, relation, media_id, reveal_episode_id, created_at) VALUES (?, ?, 'rival', ?, ?, ?)`, hero.id, rival.id, show.id, eps[2].id, T);
  const lore = x(`INSERT INTO lore_entity (uid, franchise_id, kind, name, reveal_media_id, reveal_episode_id, created_at, updated_at) VALUES ('le1', ?, 'faction', 'The Order', ?, ?, ?, ?)`, fr.id, show.id, eps[1].id, T, T);
  x(`INSERT INTO lore_link (entity_id, subject, subject_id, relation, created_at) VALUES (?, 'character', ?, 'member', ?)`, lore, rival.id, T);
  // rating lab
  x(`INSERT INTO subject_rating (subject, subject_id, rating, review, created_at, updated_at) VALUES ('story_part', ?, 4.5, 'Tight arc', ?, ?)`, arc, T, T);
  x(`INSERT INTO subject_rating (subject, subject_id, rating, created_at, updated_at) VALUES ('theme_song', ?, 5, ?, ?)`, theme, T, T);
  x(`INSERT INTO subject_score (subject, subject_id, criterion, score, updated_at) VALUES ('character', ?, 'design', 4, ?)`, hero.id, T);
  x(`INSERT INTO rating_template (uid, name, kinds, criteria, created_at, updated_at) VALUES ('rt1', 'Anime', '["anime"]', '["story"]', ?, ?)`, T, T);
  x(`INSERT INTO rating_history (subject, subject_id, criterion, score, context, recorded_at) VALUES ('media', ?, NULL, 4, 'first', ?)`, show.id, T);
  // games
  const boss = x(`INSERT INTO game_item (uid, media_id, run_id, kind, title, state, created_at, updated_at) VALUES ('gi1', ?, ?, 'boss', 'The Warden', 'done', ?, ?)`, game.id, run.id, T, T);
  x(`INSERT INTO game_item (uid, media_id, parent_id, kind, title, created_at, updated_at) VALUES ('gi2', ?, ?, 'achievement', 'No damage', ?, ?)`, game.id, boss, T, T);
  x(`INSERT INTO run_detail (run_id, difficulty, mode, achievements_done, achievements_total, updated_at) VALUES (?, 'Hard', 'main', 3, 40, ?)`, run.id, T);
  // memory & knowledge
  const mo = x(`INSERT INTO moment (uid, media_id, episode_id, part_id, title, rating, spoiler, created_at, updated_at) VALUES ('mo1', ?, ?, ?, 'The reveal', 5, 'major', ?, ?)`, show.id, eps[1].id, arc, T, T);
  x(`INSERT INTO moment_character (moment_id, character_id) VALUES (?, ?)`, mo, hero.id);
  const ml = x(`INSERT INTO moment_list (uid, name, created_at, updated_at) VALUES ('ml1', 'Best', ?, ?)`, T, T);
  x(`INSERT INTO moment_list_item (list_id, moment_id, position) VALUES (?, ?, 1)`, ml, mo);
  const mem = x(`INSERT INTO memory (uid, title, kind, date_precision, share_ash, created_at, updated_at) VALUES ('me1', 'Undated first watch', 'first', 'none', 1, ?, ?)`, T, T);
  x(`INSERT INTO memory_link (memory_id, subject, subject_id) VALUES (?, 'media', ?)`, mem, show.id);
  x(`INSERT INTO memory_link (memory_id, subject, subject_id) VALUES (?, 'moment', ?)`, mem, mo);
  const wiki = x(`INSERT INTO wiki_note (uid, slug, title, body, kind, verification, subject, subject_id, created_at, updated_at) VALUES ('wn1', 'the-order', 'The Order', 'Theory', 'theory', 'theory', 'lore', ?, ?, ?)`, lore, T, T);
  x(`INSERT INTO wiki_note (uid, slug, title, created_at, updated_at) VALUES ('wn2', 'loose', 'Loose note', ?, ?)`, T, T);
  x(`INSERT INTO wiki_link (note_id, subject, subject_id) VALUES (?, 'character', ?)`, wiki, rival.id);
  x(`INSERT INTO wiki_revision (note_id, title, body, saved_at) VALUES (?, 'The Order', 'Draft', ?)`, wiki, T);
  x(`INSERT INTO hall_of_fame (uid, category, subject, subject_id, position, created_at) VALUES ('hf1', 'characters', 'character', ?, 1, ?)`, hero.id, T);
  const cer = x(`INSERT INTO award_ceremony (uid, name, year, status, created_at, updated_at) VALUES ('aw2026', 'Specular Awards 2026', 2026, 'final', ?, ?)`, T, T);
  const cat = x(`INSERT INTO award_category (ceremony_id, name, position) VALUES (?, 'Anime of the Year', 1)`, cer);
  x(`INSERT INTO award_nominee (category_id, subject, subject_id, status, created_at) VALUES (?, 'media', ?, 'winner', ?)`, cat, show.id, T);
  x(`INSERT INTO review_dismissal (key, dismissed_at) VALUES ('missing-art:x', ?)`, T);
  // arena/board on new subjects
  const mo2 = x(`INSERT INTO moment (uid, media_id, title, created_at, updated_at) VALUES ('mo2', ?, 'Quiet scene', ?, ?)`, show.id, T, T);
  x(`INSERT INTO arena_match (uid, subject, scope, left_id, right_id, result, created_at) VALUES ('am-s4', 'moment', 'all', ?, ?, 'left', ?)`, mo, mo2, T);
  // devices & connections
  const batch = x(`INSERT INTO import_batch (uid, source, status, created_at) VALUES ('ib1', 'steam', 'applied', ?)`, T);
  x(`INSERT INTO import_record (source, external_id, media_id, decision, imported_at, batch_id, fields) VALUES ('steam', '123', ?, 'linked', ?, ?, '{"playtime":"kept-yours"}')`, game.id, T, batch);
  x(`INSERT INTO passkey (credential_id, public_key, name, created_at) VALUES ('cred1', 'pk', 'Phone', ?)`, T);
  x(`INSERT INTO push_subscription (endpoint, keys, created_at) VALUES ('https://push.example.invalid/1', '{}', ?)`, T);
  const conn = x(`INSERT INTO bridge_connection (uid, app, label, status, inbound_token_hash, created_at, updated_at) VALUES ('bc1', 'mock', 'Mock Ash', 'active', 'secret-hash', ?, ?)`, T, T);
  x(`INSERT INTO bridge_scope (connection_id, scope, direction, granted_at) VALUES (?, 'entertainment.memories.read', 'export', ?)`, conn, T);
  x(`INSERT INTO bridge_cursor (connection_id, stream, cursor, updated_at) VALUES (?, 'memories', 'c1', ?)`, conn, T);
  x(`INSERT INTO bridge_event (event_id, connection_id, direction, type, resource, resource_id, origin_app, payload_hash, created_at) VALUES ('ev1', ?, 'out', 'memory.upsert', 'memory', 'eos:memory:me1', 'entertainment_os', 'h', ?)`, conn, T);
  x(`INSERT INTO bridge_record (connection_id, origin_app, origin_id, kind, data, version, received_at, updated_at) VALUES (?, 'ash_hq', 'w1', 'leisure_window', '{}', '1', ?, ?)`, conn, T, T);
  return { show, manga, game, hero, alt, rival, fr };
}

const S4_DOMAINS = ["storyParts", "storyPartRanges", "viewingOrders", "viewingOrderItems", "episodeClassifications", "episodeReviews", "episodeRewatches", "adaptationMappings", "credits", "themeSongs", "languagePreferences", "characterRelations", "loreEntities", "loreLinks", "subjectRatings", "subjectScores", "ratingTemplates", "ratingHistory", "gameItems", "playthroughDetails", "moments", "momentCharacters", "momentCollections", "momentCollectionItems", "memories", "memoryLinks", "wikiNotes", "wikiLinks", "wikiRevisions", "hallOfFame", "awardCeremonies", "awardCategories", "awardNominees", "metadataReviewDismissals", "importBatches", "passkeys", "pushSubscriptions", "connectedApps", "connectedAppScopes", "syncHistory", "importedAppRecords", "characterVersions", "characterFirstAppearances", "criterionDescriptions", "titleSubtypes", "collectionOwnership", "challenges", "importRecordBatches"];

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
