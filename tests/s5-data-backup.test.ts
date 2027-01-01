import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase, setDbForTests, getDb, nowIso } from "@/lib/db";
import { exportAll, restoreBackup, backupSchema } from "@/lib/repo/backup";
import { buildInventory, compareInventories, VOLATILE_TABLES } from "@/lib/backup/inventory";
import { ECO_TABLES } from "@/lib/repo/ecoBackup";
import { createFullBackup, extractTar, checkDatabase } from "@/lib/backup/archive";
import { applyOp } from "@/lib/s4/device/sync";
import Database from "better-sqlite3";
import { deleteUndoable, undoDelete } from "@/lib/repo/eco/exactDelete";
import { listRecentlyDeleted, previewRestore } from "@/lib/repo/eco/recovery";
import { sprint05Library, S5_DOMAINS } from "./helpers/sprint05Library";

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "watch-s5data-"));
const fresh = () => {
  const db = openDatabase(":memory:");
  setDbForTests(db);
  return db;
};
beforeEach(() => void fresh());
const roundTrip = () => backupSchema.parse(JSON.parse(JSON.stringify(exportAll())));

const S5_TABLES = ["history_event", "taste_snapshot", "external_rating", "rating_reflection", "draft", "draft_participant", "draft_pick", "tournament", "tournament_entrant", "tournament_match", "tournament_log", "matchup", "journal_entry", "journal_link", "journal_revision", "journal_attachment", "journal_prompt_dismissal", "profile", "profile_item", "profile_link", "bridge_change", "health_dismissal", "sync_receipt"];

describe("Sprint 05 records: coverage", () => {
  it("every Sprint 05 personal table is in the full backup, none is classified volatile", () => {
    const eco = new Set(ECO_TABLES.map((t) => t.table));
    for (const t of S5_TABLES) {
      expect(eco.has(t), t).toBe(true);
      expect(VOLATILE_TABLES.has(t), t).toBe(false);
    }
  });

  it("every new Sprint 05 column on older tables is carried by the backup", () => {
    const cols = (t: string) => new Set(ECO_TABLES.find((s) => s.table === t)!.cols);
    for (const [t, c] of [["bridge_event", "scope"], ["bridge_event", "ack"], ["bridge_event", "next_attempt_at"], ["bridge_connection", "allowed_host"], ["bridge_connection", "retention"], ["bridge_connection", "last_sync_at"], ["bridge_connection", "last_error"], ["bridge_cursor", "snapshot_complete"], ["bridge_record", "scope"], ["bridge_record", "authorized"], ["sync_receipt", "resolved_at"], ["sync_receipt", "resolution"], ["sync_receipt", "media_id"]])
      expect(cols(t).has(c), `${t}.${c}`).toBe(true);
  });

  it("every Sprint 05 record type is fingerprinted by stable keys", () => {
    sprint05Library(getDb());
    const inv = buildInventory(getDb());
    for (const d of S5_DOMAINS) expect(inv.personal[d]?.count, d).toBeGreaterThan(0);
    // every history row is fingerprinted (the fixture's 10, plus any the app recorded while building it)
    expect(inv.personal.historyEvents.count).toBe((getDb().prepare(`SELECT COUNT(*) n FROM history_event`).get() as { n: number }).n);
    expect(inv.personal.historyEvents.count).toBeGreaterThanOrEqual(10);
  });

  it("the referenced-uploads list covers journal attachments and the profile avatar and banner", () => {
    sprint05Library(getDb());
    getDb().prepare(`UPDATE lore_entity SET image_url = '/api/uploads/fixture-lore.png'`).run();
    getDb().prepare(`UPDATE moment SET link_url = '/api/uploads/fixture-moment.png' WHERE uid = 'mo1'`).run();
    const inv = buildInventory(getDb());
    expect(inv.uploads.referenced).toEqual(["fixture-attachment.png", "fixture-avatar.png", "fixture-banner.png", "fixture-lore.png", "fixture-moment.png"]);
    expect(inv.uploads.usedBy!["fixture-attachment.png"]).toEqual(["journal_attachment.url"]);
    expect(inv.uploads.usedBy!["fixture-banner.png"]).toEqual(["profile.banner_url"]);
  });
});

describe("Sprint 05 records: backup and restore", () => {
  it("round-trips every Sprint 05 record into an empty library with identical fingerprints", async () => {
    sprint05Library(getDb());
    const before = buildInventory(getDb());
    const b = roundTrip();
    fresh();
    const r = await restoreBackup(b, "replace");
    expect(r.ecosystem?.unresolved).toEqual({});
    const after = buildInventory(getDb());
    expect(compareInventories(before, after).personal).toEqual([]);
    for (const d of S5_DOMAINS) expect(after.personal[d]?.sha256, d).toBe(before.personal[d]?.sha256);
    const db = getDb();
    // relationships by identity
    expect(db.prepare(`SELECT e.seed, e.entity FROM tournament t JOIN tournament_entrant e ON e.id = t.champion_id`).get()).toEqual({ seed: 1, entity: "media" });
    expect(db.prepare(`SELECT COUNT(*) n FROM tournament_match WHERE winner_id IS NOT NULL`).get()).toEqual({ n: 3 });
    expect(db.prepare(`SELECT d.uid FROM draft c JOIN draft d ON d.id = c.copied_from WHERE c.uid = 'dr2'`).get()).toEqual({ uid: "dr1" });
    // ids inside JSON follow their records: log details name the same entrants (by seed), a match
    // deleted by a redraw stays a dangling plain id (negated, never NULL or another match), and
    // matchup story positions point at the same title and episode
    const seedOf = (id: unknown) => (db.prepare(`SELECT seed FROM tournament_entrant WHERE id = ?`).get(id) as { seed: number }).seed;
    const corr = JSON.parse((db.prepare(`SELECT detail FROM tournament_log WHERE action = 'correct'`).get() as { detail: string }).detail);
    expect([seedOf(corr.from), seedOf(corr.to)]).toEqual([3, 2]);
    const clr = db.prepare(`SELECT match_id, detail FROM tournament_log WHERE detail LIKE '%bracketCleared%'`).get() as { match_id: number; detail: string };
    expect(clr.match_id).toBe(987654);
    expect(db.prepare(`SELECT 1 FROM tournament_match WHERE id = 987654`).get()).toBeUndefined();
    expect(JSON.parse(clr.detail).order.map(seedOf)).toEqual([1, 2, 3, 4]);
    const mu = JSON.parse((db.prepare(`SELECT factors FROM matchup WHERE uid = 'mu2'`).get() as { factors: string }).factors);
    const uidOf = (id: number) => (db.prepare(`SELECT uid FROM media WHERE id = ?`).get(id) as { uid: string }).uid;
    expect(uidOf(mu.aPos.mediaId)).toBe(uidOf(mu.factors[0].position.mediaId));
    expect(mu.bPos.mediaId).toBeGreaterThan(0);
    // bridge checkpoints keep their sequence numbers; profile links keep working (hash kept)
    expect(db.prepare(`SELECT seq FROM bridge_change ORDER BY seq`).all()).toEqual([{ seq: 7 }, { seq: 12 }]);
    expect(db.prepare(`SELECT token_hash, revoked_at IS NOT NULL r FROM profile_link ORDER BY token_hash`).all()).toEqual([{ token_hash: "fixture-token-hash", r: 0 }, { token_hash: "fixture-token-hash-2", r: 1 }]);
    // soft-deleted records come back soft-deleted (still recoverable)
    expect(db.prepare(`SELECT uid FROM journal_entry WHERE deleted_at IS NOT NULL`).all()).toEqual([{ uid: "je2" }]);
    expect(db.prepare(`SELECT uid FROM draft WHERE deleted_at IS NOT NULL`).all()).toEqual([{ uid: "dr2" }]);
    expect(db.prepare(`SELECT uid FROM rating_reflection WHERE deleted_at IS NOT NULL`).all()).toEqual([{ uid: "rr2" }]);
    // history whose subject is gone is kept (only the dead link is dropped)
    expect(db.prepare(`SELECT subject_id, after_json FROM history_event WHERE uid = 'he9'`).get()).toEqual({ subject_id: null, after_json: '{"rating":4}' });
    // the orphaned boss rating, score and rating history are still there (never dropped), still unattached
    expect(db.prepare(`SELECT rating, review FROM subject_rating WHERE subject = 'game_item' AND review = 'Brutal'`).get()).toEqual({ rating: 4, review: "Brutal" });
    expect(db.prepare(`SELECT COUNT(*) n FROM subject_rating r WHERE r.subject = 'game_item' AND NOT EXISTS (SELECT 1 FROM game_item g WHERE g.id = r.subject_id)`).get()).toEqual({ n: 1 });
    expect(db.prepare(`SELECT COUNT(*) n FROM subject_score WHERE subject = 'game_item' AND criterion = 'design'`).get()).toEqual({ n: 1 });
    // pending outgoing events and durable cursors are restored
    expect(db.prepare(`SELECT status, attempts, ack FROM bridge_event`).get()).toEqual({ status: "pending", attempts: 2, ack: "acknowledged" });
    expect(db.prepare(`SELECT snapshot_complete FROM bridge_cursor`).get()).toEqual({ snapshot_complete: 1 });
    expect(checkDatabase(db).ok).toBe(true);
  });

  it("restoring twice changes nothing, and a merge that rebuilds every title re-points history, picks, entrants, receipts and links", async () => {
    const lib = sprint05Library(getDb());
    const before = buildInventory(getDb());
    const b = roundTrip();
    await restoreBackup(b, "merge", getDb(), { overwriteNewer: true });
    await restoreBackup(b, "merge", getDb(), { overwriteNewer: true });
    const after = buildInventory(getDb());
    expect(compareInventories(before, after).personal).toEqual([]);
    // the titles really were rebuilt with new ids
    const newShow = (getDb().prepare(`SELECT id FROM media WHERE uid = ?`).get(lib.show.uid) as { id: number }).id;
    expect(newShow).not.toBe(lib.show.id);
    expect(getDb().prepare(`SELECT media_id FROM history_event WHERE uid = 'he1'`).get()).toEqual({ media_id: newShow });
    expect(getDb().prepare(`SELECT entity_id FROM tournament_entrant WHERE seed = 1`).get()).toEqual({ entity_id: newShow });
    expect(getDb().prepare(`SELECT media_id FROM sync_receipt WHERE op_id = 'op-applied'`).get()).toEqual({ media_id: newShow });
    const mu = JSON.parse((getDb().prepare(`SELECT factors FROM matchup WHERE uid = 'mu2'`).get() as { factors: string }).factors);
    expect(mu.aPos.mediaId).toBe(newShow);
    expect(mu.factors[0].position.mediaId).toBe(newShow);
    if (mu.aPos.episodeId != null) expect(getDb().prepare(`SELECT s.media_id FROM episode e JOIN segment s ON s.id = e.segment_id WHERE e.id = ?`).get(mu.aPos.episodeId)).toEqual({ media_id: newShow });
  });

  it("a Sprint 04 backup (no Sprint 05 tables) never empties Sprint 05 records on a replace restore", async () => {
    sprint05Library(getDb());
    const j = JSON.parse(JSON.stringify(exportAll()));
    for (const t of S5_TABLES) delete j.ecosystem.tables[t];
    j.ecosystem.covers = j.ecosystem.covers.filter((t: string) => !S5_TABLES.includes(t));
    const before = buildInventory(getDb());
    await restoreBackup(backupSchema.parse(j), "replace");
    const after = buildInventory(getDb());
    for (const d of ["journalEntries", "drafts", "tournaments", "matchups", "profile", "profileLinks", "bridgeChanges", "healthDismissals", "tasteSnapshots", "journalPromptDismissals"]) expect(after.personal[d].sha256, d).toBe(before.personal[d].sha256);
  });

  it("a restored sync receipt stops a device re-applying an op it already sent (no duplicate activity)", async () => {
    const db = getDb();
    const { createMedia } = await import("@/lib/repo/media");
    const m = createMedia({ type: "movie", metadata: { title: "Fictional Film" } });
    const runner = (action: string, args: unknown) => {
      const a = args as { mediaId: number; watchedOn: string };
      getDb().prepare(`INSERT INTO watch_log (media_id, watched_on, created_at) VALUES (?, ?, ?)`).run(a.mediaId, a.watchedOn, nowIso());
      return { ok: true, action };
    };
    const op = { opId: "op_restore_abcdefgh", deviceId: "phone_1", action: "capture.logMovie", args: { mediaId: m.id, watchedOn: "2026-12-01" }, baseVersion: null, createdAt: nowIso() };
    expect(applyOp(op, runner, db).status).toBe("applied");
    expect(db.prepare(`SELECT COUNT(*) n FROM watch_log`).get()).toEqual({ n: 1 });
    const b = roundTrip();
    fresh();
    await restoreBackup(b, "replace");
    const mid = (getDb().prepare(`SELECT id FROM media WHERE uid = ?`).get(m.uid) as { id: number }).id;
    expect(getDb().prepare(`SELECT COUNT(*) n FROM watch_log`).get()).toEqual({ n: 1 });
    // the phone never got the reply and resends the same op after the restore
    const again = applyOp({ ...op, args: { mediaId: mid, watchedOn: "2026-12-01" } }, runner, getDb());
    expect(again.status).not.toBe("applied");
    expect(getDb().prepare(`SELECT COUNT(*) n FROM watch_log`).get()).toEqual({ n: 1 });
  });
});

describe("Sprint 05 records: uploaded files", () => {
  const png = (seed: number) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, seed)]);

  it("inventories carry a checksum per referenced upload and detect missing or changed files", () => {
    sprint05Library(getDb());
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "watch-s5-up-"));
    fs.writeFileSync(path.join(dir, "fixture-attachment.png"), png(1));
    fs.writeFileSync(path.join(dir, "fixture-avatar.png"), png(2));
    fs.writeFileSync(path.join(dir, "fixture-banner.png"), png(3));
    const a = buildInventory(getDb(), { uploadsDir: dir });
    expect(a.uploads.missing).toEqual([]);
    expect(Object.values(a.uploads.checksums!).every((c) => /^[0-9a-f]{64}$/.test(String(c)))).toBe(true);
    fs.writeFileSync(path.join(dir, "fixture-avatar.png"), png(9));
    fs.rmSync(path.join(dir, "fixture-banner.png"));
    const b = buildInventory(getDb(), { uploadsDir: dir });
    const d = compareInventories(a, b);
    expect(d.uploads.checksumChanged).toEqual(["fixture-avatar.png"]);
    expect(d.uploads.missingAfter).toEqual(["fixture-banner.png"]);
    expect(d.personalIdentical).toBe(false);
  });

  it("a full backup archive carries the uploads and restores them byte for byte", async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "watch-s5-full-"));
    const file = path.join(dataDir, "watch.db");
    const db = openDatabase(file);
    setDbForTests(db);
    sprint05Library(db);
    fs.mkdirSync(path.join(dataDir, "uploads"));
    for (const [i, f] of ["fixture-attachment.png", "fixture-avatar.png", "fixture-banner.png"].entries()) fs.writeFileSync(path.join(dataDir, "uploads", f), png(i + 1));
    const r = await createFullBackup(db, dataDir, { outDir: fs.mkdtempSync(path.join(os.tmpdir(), "watch-s5-out-")) });
    expect(r.checks.ok).toBe(true);
    expect(r.inventory.uploads.missing).toEqual([]);
    const into = fs.mkdtempSync(path.join(os.tmpdir(), "watch-s5-into-"));
    extractTar(r.file, into);
    const copy = new Database(path.join(into, "watch.db"), { readonly: true });
    const restored = buildInventory(copy, { uploadsDir: path.join(into, "uploads") });
    copy.close();
    const d = compareInventories(r.inventory, restored);
    expect(d.personalIdentical).toBe(true);
    expect(d.uploads).toEqual({ unreferenced: [], missingAfter: [], checksumChanged: [] });
    expect(restored.uploads.checksums).toEqual(r.inventory.uploads.checksums);
    db.close();
  });

  it("Recently deleted entries survive a restore; ones from before a replace restore are kept but never put back onto re-used ids", async () => {
    sprint05Library(getDb());
    const db = getDb();
    const b = roundTrip();
    const mid = (db.prepare(`SELECT id FROM moment ORDER BY id LIMIT 1`).get() as { id: number }).id;
    const before = deleteUndoable(db, "moment", { id: mid }, "Fictional moment");
    const snap = (db.prepare(`SELECT snapshot FROM undo_entry WHERE token = ?`).get(before.undoToken) as { snapshot: string }).snapshot;
    await new Promise((r) => setTimeout(r, 5));
    await restoreBackup(b, "replace");
    // still listed, contents untouched
    expect(listRecentlyDeleted({}, db).items.map((i) => i.label)).toContain("Fictional moment");
    expect((db.prepare(`SELECT snapshot FROM undo_entry WHERE token = ?`).get(before.undoToken) as { snapshot: string }).snapshot).toBe(snap);
    // but not put back automatically (its ids may now belong to different records), and nothing changes
    const n = (db.prepare(`SELECT COUNT(*) n FROM moment`).get() as { n: number }).n;
    expect(previewRestore(before.undoToken!, db)).toMatchObject({ ok: false });
    expect(() => undoDelete(db, before.undoToken!)).toThrow(/restored from a backup/);
    expect((db.prepare(`SELECT COUNT(*) n FROM moment`).get() as { n: number }).n).toBe(n);
    // something deleted after the restore undoes normally
    await new Promise((r) => setTimeout(r, 5));
    const mid2 = (db.prepare(`SELECT id FROM moment ORDER BY id LIMIT 1`).get() as { id: number }).id;
    const after = deleteUndoable(db, "moment", { id: mid2 }, "Fictional moment 2");
    expect(undoDelete(db, after.undoToken!).restored).toBeGreaterThan(0);
    // restore bookkeeping is never exported or fingerprinted as personal data
    expect(JSON.stringify(exportAll())).not.toContain("backup.lastRebuildRestoreAt");
  });

  it("a logical backup carries Recently deleted (e.g. a deleted journal entry) to a new library: listed, intact, not auto-restored", async () => {
    sprint05Library(getDb());
    const db = getDb();
    const je = (db.prepare(`SELECT id FROM journal_entry WHERE uid = 'je1'`).get() as { id: number }).id;
    const del = deleteUndoable(db, "journal_entry", { id: je }, "Journal entry “Fictional”");
    const snap = (db.prepare(`SELECT snapshot FROM undo_entry WHERE token = ?`).get(del.undoToken) as { snapshot: string }).snapshot;
    const before = buildInventory(db);
    const b = roundTrip();
    expect(b.recentlyDeleted?.some((u) => u.token === del.undoToken)).toBe(true);
    fresh();
    await restoreBackup(b, "replace");
    const after = buildInventory(getDb());
    expect(after.personal.recoverableDeletes.sha256).toBe(before.personal.recoverableDeletes.sha256);
    expect((getDb().prepare(`SELECT snapshot FROM undo_entry WHERE token = ?`).get(del.undoToken) as { snapshot: string }).snapshot).toBe(snap);
    expect(listRecentlyDeleted({}, getDb()).items.map((i) => i.label)).toContain("Journal entry “Fictional”");
    expect(previewRestore(del.undoToken!, getDb())).toMatchObject({ ok: false });
    // restoring the same backup again adds nothing
    await restoreBackup(b, "merge", getDb());
    expect((getDb().prepare(`SELECT COUNT(*) n FROM undo_entry WHERE token = ?`).get(del.undoToken) as { n: number }).n).toBe(1);
  });

  it("a backup of a library holding a year-only release date restores, and external ids keep their original added time", async () => {
    const lib = sprint05Library(getDb());
    const db = getDb();
    db.prepare(`UPDATE media SET release_date = '2022' WHERE id = ?`).run(lib.show.id);
    db.prepare(`INSERT OR IGNORE INTO media_external_id (media_id, provider, external_id, created_at) VALUES (?, 'anilist', 'fixture-7303', '2020-01-02T03:04:05.000Z')`).run(lib.show.id);
    const before = buildInventory(db);
    const b = roundTrip(); // parses with the backup schema (used to reject "2022")
    fresh();
    await restoreBackup(b, "replace");
    expect(getDb().prepare(`SELECT release_date FROM media WHERE uid = ?`).get(lib.show.uid)).toEqual({ release_date: "2022" });
    expect(getDb().prepare(`SELECT created_at FROM media_external_id WHERE external_id = 'fixture-7303'`).get()).toEqual({ created_at: "2020-01-02T03:04:05.000Z" });
    expect(compareInventories(before, buildInventory(getDb())).personal).toEqual([]);
  });
});
