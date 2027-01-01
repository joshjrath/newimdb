import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase, setDbForTests, getDb, type DB } from "@/lib/db";
import { createMedia, getMediaDetail } from "@/lib/repo/media";
import { exportAll, restoreBackup, backupSchema } from "@/lib/repo/backup";
import { buildInventory, compareInventories } from "@/lib/backup/inventory";
import { addCharacter } from "@/lib/repo/eco/ratings";
import { createSpace } from "@/lib/repo/eco/spaces";

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "watch-s03-"));
const fresh = () => {
  const db = openDatabase(":memory:");
  setDbForTests(db);
  return db;
};
beforeEach(() => void fresh());
const T = "2026-10-01T10:00:00.000Z";

/** A fictional library with one of every Sprint 03 record. */
function sprint03Library(db: DB) {
  const a = createMedia({ type: "movie", metadata: { title: "Arena A" }, review: { rating: 4, status: "completed", watchedOn: "2026-01-01" } });
  const b = createMedia({ type: "movie", metadata: { title: "Arena B" }, review: { rating: 3.5, status: "completed", watchedOn: "2026-01-02" } });
  const show = createMedia({ type: "tv", metadata: { title: "Arena Show" }, segments: [{ kind: "season", label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: 2 }] });
  const game = createMedia({ type: "game", metadata: { title: "Long Game" } });
  const eps = getMediaDetail(show.id)!.segments[0].episodes;
  const c1 = addCharacter({ name: "Hero", mediaId: a.id, role: "protagonist" });
  const c2 = addCharacter({ name: "Rival", mediaId: a.id, role: "antagonist" });
  const sp = createSpace({ name: "Couch" });
  const ins = (sql: string, ...v: unknown[]) => db.prepare(sql).run(...v);
  ins(`INSERT INTO arena_match (uid, subject, scope, left_id, right_id, result, created_at) VALUES ('m1','media','kind:movie',?,?,'left',?)`, a.id, b.id, T);
  ins(`INSERT INTO arena_match (uid, subject, scope, left_id, right_id, result, created_at, undone_at) VALUES ('m2','media','kind:movie',?,?,'tie',?,?)`, b.id, a.id, T, T);
  ins(`INSERT INTO arena_match (uid, subject, scope, left_id, right_id, result, created_at) VALUES ('m3','character','all',?,?,'right',?)`, c1.id, c2.id, T);
  ins(`INSERT INTO arena_match (uid, subject, scope, left_id, right_id, result, created_at) VALUES ('m4','episode','all',?,?,'left',?)`, eps[0].id, eps[1].id, T);
  ins(`INSERT INTO rec_feedback (uid, subject_key, title, kind, mode, features, created_at) VALUES ('f1','anilist:123','Sample','not_interested','for-you','{"genres":["Horror"]}',?)`, T);
  ins(`INSERT INTO taste_adjustment (uid, dimension, value, stance, created_at) VALUES ('t1','genre','Horror','less',?)`, T);
  ins(`INSERT INTO duration_estimate (media_id, minutes, scope, note, updated_at) VALUES (?, 2400, 'main', 'my guess', ?)`, game.id, T);
  ins(`INSERT INTO currency_rate (currency, base, rate, updated_at) VALUES ('USD','GBP',0.79,?)`, T);
  ins(`INSERT INTO notification (uid, category, dedup_key, title, sources, created_at, read_at) VALUES ('n1','renewal','renewal:x:2026-11','Renews soon','[]',?,?)`, T, T);
  ins(`INSERT INTO together_slot (space_id, weekday, start_min, end_min, created_at) VALUES (?, 5, 1200, 1380, ?)`, sp.id, T);
  return { a, b, show, game, c1, c2, sp };
}

describe("Sprint 03 records: fingerprints and backup", () => {
  it("every new personal record type is fingerprinted (system-generated ones are marked volatile)", () => {
    sprint03Library(getDb());
    const inv = buildInventory(getDb());
    for (const d of ["arenaMatches", "recommendationFeedback", "tasteAdjustments", "durationEstimates", "currencyRates", "togetherSlots"]) expect(inv.personal[d]?.count, d).toBeGreaterThan(0);
    const tables = inv.tables;
    expect(tables.notification.volatile).toBe(true);
    expect(tables.assistant_proposal.volatile).toBe(true);
    expect(tables.arena_match.volatile).toBe(false);
  });

  it("round-trips every Sprint 03 record into an empty library, exactly", async () => {
    sprint03Library(getDb());
    const before = buildInventory(getDb());
    const notes = getDb().prepare(`SELECT uid, category, dedup_key, title, read_at FROM notification`).all();
    const b = backupSchema.parse(JSON.parse(JSON.stringify(exportAll())));
    expect(b.ecosystem?.covers).toContain("arena_match");
    fresh();
    const r = await restoreBackup(b, "replace");
    expect(r.ecosystem?.unresolved).toEqual({});
    const d = compareInventories(before, buildInventory(getDb()));
    expect(d.personal).toEqual([]);
    expect(getDb().prepare(`SELECT uid, category, dedup_key, title, read_at FROM notification`).all()).toEqual(notes);
  });

  it("a merge restore that rebuilds titles re-points arena matches at the same titles and episodes", async () => {
    const lib = sprint03Library(getDb());
    const b = backupSchema.parse(JSON.parse(JSON.stringify(exportAll())));
    const before = buildInventory(getDb());
    await restoreBackup(b, "merge", getDb(), { overwriteNewer: true });
    const d = compareInventories(before, buildInventory(getDb()));
    expect(d.personal.filter((x) => x.domain === "arenaMatches")).toEqual([]);
    const m1 = getDb().prepare(`SELECT (SELECT uid FROM media WHERE id = left_id) l, (SELECT uid FROM media WHERE id = right_id) r FROM arena_match WHERE uid = 'm1'`).get();
    expect(m1).toEqual({ l: lib.a.uid, r: lib.b.uid });
    const ep = getDb().prepare(`SELECT e.number FROM arena_match x JOIN episode e ON e.id = x.left_id WHERE x.uid = 'm4'`).get();
    expect(ep).toEqual({ number: 1 });
  });

  it("restoring an older backup (before these tables existed) in replace mode leaves them untouched", async () => {
    sprint03Library(getDb());
    const j = JSON.parse(JSON.stringify(exportAll()));
    delete j.ecosystem.covers;
    for (const t of ["arena_match", "rec_feedback", "taste_adjustment", "duration_estimate", "currency_rate", "notification", "together_slot"]) delete j.ecosystem.tables[t];
    const keep = getDb().prepare(`SELECT uid, kind FROM rec_feedback`).all();
    await restoreBackup(backupSchema.parse(j), "replace");
    expect(getDb().prepare(`SELECT uid, kind FROM rec_feedback`).all()).toEqual(keep);
    expect(getDb().prepare(`SELECT COUNT(*) n FROM taste_adjustment`).get()).toEqual({ n: 1 });
    expect(getDb().prepare(`SELECT COUNT(*) n FROM currency_rate`).get()).toEqual({ n: 1 });
  });
});
