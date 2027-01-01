import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { MIGRATIONS, applyMigration, openDatabase, runMigrations, setDbForTests, snapshotSync, verifySnapshot, type Migration } from "@/lib/db";
import { createMedia, getMediaDetail, setAssessment } from "@/lib/repo/media";
import { createList } from "@/lib/repo/lists";
import { setTopList } from "@/lib/repo/rankings";
import { addRewatch } from "@/lib/repo/rewatches";
import { buildInventory, compareInventories } from "@/lib/backup/inventory";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "watch-migsafe-"));

/** A library exactly as schema `version` left it, with linked personal records. */
function libraryAt(version: number, dir = tmp()) {
  const file = path.join(dir, "watch.db");
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.exec(`CREATE TABLE schema_version (version INTEGER NOT NULL); INSERT INTO schema_version VALUES (0);`);
  for (let i = 0; i < version; i++) applyMigration(db, MIGRATIONS[i], i + 1);
  setDbForTests(db as never);
  const film = createMedia({ type: "movie", metadata: { title: "Film", imdbId: "tt1111111" }, review: { rating: 4.5, body: "Yes", status: "completed", watchedOn: "2024-01-02" } });
  const show = createMedia({
    type: "anime",
    metadata: { title: "Show", anilistId: 5 },
    segments: [{ kind: "season", label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: 3, episodes: [1, 2, 3].map((n) => ({ number: n, title: null, airDate: "2020-01-01", overview: null, providerRef: null })) }],
  });
  const ep = getMediaDetail(show.id)!.segments[0].episodes[1];
  setAssessment(show.id, ep.id, { state: "watched", rating: 3.5, favorite: true });
  createList({ name: "Mixed", mediaIds: [film.id, show.id] });
  setTopList("movie", [film.id]);
  addRewatch(film.id, { watchedOn: "2025-02-03", rating: 5, note: "Again" });
  return { db, file, dir, film, show };
}

const version = (db: Database.Database) => (db.prepare(`SELECT version FROM schema_version`).get() as { version: number }).version;
const tableSql = (db: Database.Database, t: string) => (db.prepare(`SELECT sql FROM sqlite_master WHERE name = ?`).get(t) as { sql: string }).sql;

describe("table rebuild (migration 26)", () => {
  it("keeps ids, uids, every child row, indexes and foreign keys; never cascades", () => {
    const { db, film, show } = libraryAt(25);
    const before = buildInventory(db as never);
    const idsBefore = db.prepare(`SELECT id, uid FROM media ORDER BY id`).all();
    const idx = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name IN ('media', 'ranking_item') ORDER BY name`).all();
    applyMigration(db, MIGRATIONS[25], 26);
    expect(version(db)).toBe(26);
    expect(db.prepare(`SELECT id, uid FROM media ORDER BY id`).all()).toEqual(idsBefore);
    expect(db.prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name IN ('media', 'ranking_item') ORDER BY name`).all()).toEqual(idx);
    expect(db.pragma("foreign_key_check")).toEqual([]);
    expect(db.pragma("foreign_keys", { simple: true })).toBe(1);
    const diff = compareInventories(before, buildInventory(db as never));
    expect(diff.personalIdentical).toBe(true);
    expect(diff.tables.filter((t) => t.table !== "schema_version")).toEqual([]);
    expect(tableSql(db, "media")).toContain("'game','book','manga','comic'");
    // Children still point at the same titles, and cascades still work afterwards.
    expect(db.prepare(`SELECT COUNT(*) n FROM list_item WHERE media_id IN (?, ?)`).get(film.id, show.id)).toEqual({ n: 2 });
    db.prepare(`INSERT INTO media (uid, type, title, created_at, updated_at) VALUES ('g1', 'game', 'A Game', 'x', 'x')`).run();
    expect(() => db.prepare(`INSERT INTO media (uid, type, title, created_at, updated_at) VALUES ('z1', 'podcast', 'No', 'x', 'x')`).run()).toThrow();
  });

  it("rolls everything back when any step fails (nothing half-rebuilt)", () => {
    const { db } = libraryAt(25);
    const before = buildInventory(db as never);
    const mediaSql = tableSql(db, "media");
    const broken: Migration = {
      kind: "rebuild",
      description: "second table fails",
      tables: [
        { name: "media", from: "CHECK (type IN ('movie','tv','anime'))", to: "CHECK (type IN ('movie','tv','anime','game'))" },
        { name: "ranking_item", from: "THIS IS NOT THERE", to: "x" },
      ],
    };
    expect(() => applyMigration(db, broken, 26)).toThrow(/expected definition wasn't found/);
    expect(version(db)).toBe(25);
    expect(tableSql(db, "media")).toBe(mediaSql);
    expect(db.prepare(`SELECT name FROM sqlite_master WHERE name LIKE '%__rebuild'`).all()).toEqual([]);
    expect(compareInventories(before, buildInventory(db as never)).identical).toBe(true);
    expect(db.pragma("foreign_keys", { simple: true })).toBe(1);
  });

  it("refuses to commit when its own checks fail after the rebuild", () => {
    const { db } = libraryAt(25);
    const before = buildInventory(db as never);
    const m = { ...(MIGRATIONS[25] as Extract<Migration, object>), verify: () => { throw new Error("planted check failure"); } };
    expect(() => applyMigration(db, m, 26)).toThrow(/planted/);
    expect(version(db)).toBe(25);
    expect(compareInventories(before, buildInventory(db as never)).identical).toBe(true);
  });

  it("survives the process dying mid-rebuild (power cut): the library is untouched", () => {
    const { db, file } = libraryAt(25);
    const before = buildInventory(db as never);
    db.close();
    // A child process starts the rebuild and is killed inside the transaction, after the old table was dropped.
    const script = `
      import { MIGRATIONS, applyMigration } from ${JSON.stringify(path.resolve("src/lib/db.ts"))};
      import Database from "better-sqlite3";
      const db = new Database(${JSON.stringify(file)});
      db.pragma("foreign_keys = ON");
      applyMigration(db, { ...MIGRATIONS[25], verify: () => process.exit(9) }, 26);
    `;
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8" });
    expect(child.status).toBe(9);
    const after = new Database(file);
    expect(version(after)).toBe(25);
    expect(after.pragma("integrity_check", { simple: true })).toBe("ok");
    expect(after.prepare(`SELECT name FROM sqlite_master WHERE name LIKE '%__rebuild'`).all()).toEqual([]);
    expect(compareInventories(before, buildInventory(after as never)).identical).toBe(true);
    // And the real migration then succeeds.
    runMigrations(after, file);
    expect(version(after)).toBe(MIGRATIONS.length);
    // Titles made in this test at schema 25 had no provider-id rows (only the v25 backfill made
    // them); migration 27 fills those in. Everything else is identical.
    const d = compareInventories(before, buildInventory(after as never));
    expect(d.personal.map((p) => p.domain).filter((x) => x !== "externalIds")).toEqual([]);
    expect(d.titlesMissing).toEqual([]);
  });
});

describe("pre-migration safety copy", () => {
  it("is made, verified and kept permanently", () => {
    const { db, file, dir } = libraryAt(24);
    db.close();
    const opened = openDatabase(file);
    expect(version(opened)).toBe(MIGRATIONS.length);
    const copies = fs.readdirSync(path.join(dir, "backups"));
    expect(copies.filter((f) => f.includes("before-schema-25"))).toHaveLength(1);
    // Many later automatic copies never prune it.
    for (let i = 0; i < 12; i++) snapshotSync(opened, file, `n${i}`);
    const after = fs.readdirSync(path.join(dir, "backups"));
    expect(after.filter((f) => f.includes("before-schema-25"))).toHaveLength(1);
    expect(after.filter((f) => f.includes("-auto-n"))).toHaveLength(5);
  });

  it("a copy that doesn't match the library fails verification and is removed", () => {
    const { db, file } = libraryAt(MIGRATIONS.length);
    const copy = snapshotSync(db as never, file, "check")!;
    const c = new Database(copy);
    c.exec(`DELETE FROM watch_log`);
    c.close();
    expect(() => verifySnapshot(db as never, copy)).toThrow(/watch_log/);
    expect(fs.existsSync(copy)).toBe(false);
    fs.writeFileSync(copy, "garbage");
    expect(() => verifySnapshot(db as never, copy)).toThrow(/verification/);
  });

  it("refuses to open a library from a newer version of the app", () => {
    const { db, file } = libraryAt(MIGRATIONS.length);
    db.prepare(`UPDATE schema_version SET version = ?`).run(MIGRATIONS.length + 3);
    db.close();
    expect(() => openDatabase(file)).toThrow(/newer than this version/);
  });
});

describe("exact snapshot verification (Sprint 03)", () => {
  it("catches a copy whose values differ even when every row count matches", () => {
    const { db, file } = libraryAt(MIGRATIONS.length);
    const copy = snapshotSync(db as never, file, "exact")!;
    const c = new Database(copy);
    c.exec(`UPDATE review SET rating = 1 WHERE rating = 4.5`); // same counts, different value
    c.close();
    expect(() => verifySnapshot(db as never, copy)).toThrow(/review: contents differ/);
  });

  it("catches a changed primary key and a missing index", () => {
    const { db, file } = libraryAt(MIGRATIONS.length);
    const copy = snapshotSync(db as never, file, "pk")!;
    let c = new Database(copy);
    c.pragma("foreign_keys = OFF");
    c.exec(`UPDATE list SET id = id + 100`);
    c.close();
    expect(() => verifySnapshot(db as never, copy)).toThrow(/contents differ|foreign-key violations/);
    const copy2 = snapshotSync(db as never, file, "ix")!;
    c = new Database(copy2);
    const ix = (c.prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL LIMIT 1`).get() as { name: string }).name;
    c.exec(`DROP INDEX "${ix}"`);
    c.close();
    expect(() => verifySnapshot(db as never, copy2)).toThrow(/schema/);
  });

  it("never prunes older copies when the new copy fails verification", () => {
    const { db, file, dir } = libraryAt(MIGRATIONS.length);
    for (let i = 0; i < 5; i++) snapshotSync(db as never, file, `keep${i}`);
    const before = fs.readdirSync(path.join(dir, "backups")).sort();
    // A trigger that changes content while the copy is taken can't be simulated with VACUUM INTO,
    // so corrupt verification directly: a second connection changes the library after the copy.
    const orig = db.exec.bind(db);
    (db as unknown as { exec: (s: string) => unknown }).exec = (sql: string) => {
      const r = orig(sql);
      if (sql.startsWith("VACUUM INTO")) {
        const c = new Database(sql.match(/'(.*)'/)![1]);
        c.exec(`UPDATE review SET body = 'tampered'`);
        c.close();
      }
      return r;
    };
    expect(() => snapshotSync(db as never, file, "bad")).toThrow(/verification/);
    (db as unknown as { exec: typeof orig }).exec = orig;
    expect(fs.readdirSync(path.join(dir, "backups")).sort()).toEqual(before);
  });

  it("a migration that fails part-way leaves every table byte-identical", async () => {
    const { db, file } = libraryAt(24);
    const digest = () => {
      const out: Record<string, string> = {};
      for (const { name } of db.prepare(`SELECT name FROM sqlite_master WHERE type='table' ORDER BY name`).all() as { name: string }[])
        out[name] = JSON.stringify(db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all());
      return out;
    };
    const before = digest();
    const bad: Migration = `CREATE TABLE half_done (x INTEGER); INSERT INTO half_done VALUES (1); UPDATE review SET rating = 0.5; SELECT * FROM no_such_table;`;
    expect(() => runMigrations(db as never, file, [...MIGRATIONS.slice(0, 24), bad])).toThrow();
    expect(digest()).toEqual(before);
    expect(version(db)).toBe(24);
  });
});
