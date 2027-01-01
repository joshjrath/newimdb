import fs from "node:fs";
import Database from "better-sqlite3";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MIGRATIONS, applyMigration, openDatabase, setDbForTests, snapshotSync } from "@/lib/db";
import { createMedia, countMedia } from "@/lib/repo/media";
import { listReleases, markReleasesSeen, registerRelease, storageStatus, updatesSummary } from "@/lib/repo/releases";
import { CHANGELOG } from "@/lib/changelog";

const env = process.env as Record<string, string | undefined>;
const keys = ["RAILWAY_GIT_COMMIT_SHA", "RAILWAY_GIT_COMMIT_MESSAGE", "RAILWAY_ENVIRONMENT", "RAILWAY_VOLUME_MOUNT_PATH", "DATA_DIR", "DATABASE_FILE"];
const saved = Object.fromEntries(keys.map((k) => [k, env[k]]));
afterEach(() => {
  for (const k of keys) env[k] = saved[k];
});

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "watch-upd-"));

/** A database exactly as schema `version` left it (built step by step, not wound back). */
function olderLibrary(file: string, version: number) {
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.exec(`CREATE TABLE schema_version (version INTEGER NOT NULL); INSERT INTO schema_version VALUES (0);`);
  for (let i = 0; i < version; i++) applyMigration(db, MIGRATIONS[i], i + 1);
  return db;
}
const addKept = (db: Database.Database) =>
  db.prepare(`INSERT INTO media (uid, type, title, created_at, updated_at) VALUES ('kept', 'movie', 'Kept', '2024-01-01', '2024-01-01')`).run();

describe("updates never lose data", () => {
  it("keeps the library across restarts and backs up before a schema change", () => {
    const dir = tmp();
    const file = path.join(dir, "watch.db");
    const old = olderLibrary(file, 9);
    addKept(old);
    old.close();

    const db = openDatabase(file); // "the update"
    expect(countMedia(db).total).toBe(1);
    const backups = fs.readdirSync(path.join(dir, "backups"));
    expect(backups.some((f) => f.includes("before-schema-10"))).toBe(true);
    // The backup is a complete, openable copy.
    const copy = openDatabase(path.join(dir, "backups", backups[0]));
    expect(countMedia(copy).total).toBe(1);
  });

  it("a library from before Lists existed gets the list tables (the crash on Railway)", () => {
    const dir = tmp();
    const file = path.join(dir, "watch.db");
    const old = olderLibrary(file, 9);
    addKept(old);
    // As it was on Railway: migration 8 ran before list tables were part of it.
    old.exec(`DROP TABLE list_item; DROP TABLE list;`);
    old.close();
    const db = openDatabase(file);
    setDbForTests(db);
    expect(db.prepare(`SELECT COUNT(*) n FROM list`).get()).toEqual({ n: 0 });
    expect(countMedia(db).total).toBe(1);
  });

  it("refuses to update (and changes nothing) when the safety copy can't be written, e.g. a full disk", () => {
    const dir = tmp();
    const file = path.join(dir, "watch.db");
    const old = olderLibrary(file, 8);
    addKept(old);
    old.close();
    fs.rmSync(path.join(dir, "backups"), { recursive: true, force: true });
    fs.writeFileSync(path.join(dir, "backups"), "not a folder"); // the copy will fail
    expect(() => openDatabase(file)).toThrow(/Not updating the library from schema 8.*Nothing was changed/);
    // Untouched: still schema 8, same title, no arc table added.
    const raw = new Database(file, { readonly: true });
    expect(raw.prepare(`SELECT version FROM schema_version`).get()).toEqual({ version: 8 });
    expect(raw.prepare(`SELECT COUNT(*) n FROM media`).get()).toEqual({ n: 1 });
    expect(raw.prepare(`SELECT 1 FROM sqlite_master WHERE name = 'arc'`).get()).toBeUndefined();
    raw.close();
    // Once the copy can be made, it updates normally.
    fs.rmSync(path.join(dir, "backups"));
    const db = openDatabase(file);
    expect(countMedia(db).total).toBe(1);
  });

  it("prunes automatic backups to the newest five", () => {
    const dir = tmp();
    const file = path.join(dir, "watch.db");
    const db = openDatabase(file);
    fs.mkdirSync(path.join(dir, "backups"), { recursive: true });
    fs.writeFileSync(path.join(dir, "backups", "watch-manual.db"), "");
    for (let i = 0; i < 13; i++) snapshotSync(db, file, `n${String(i).padStart(2, "0")}`);
    const files = fs.readdirSync(path.join(dir, "backups"));
    expect(files.filter((f) => f.includes("-auto-"))).toHaveLength(5);
    expect(files).toContain("watch-manual.db");
  });
});

describe("update bell", () => {
  it("records each deploy once, announces it on an existing library, and marks it read", () => {
    const dir = tmp();
    const file = path.join(dir, "watch.db");
    env.DATABASE_FILE = file;
    env.RAILWAY_GIT_COMMIT_SHA = "aaa111";
    let db = openDatabase(file);
    setDbForTests(db);
    registerRelease(db);
    // A brand-new install doesn't announce anything.
    expect(updatesSummary(db).unseen).toBe(0);
    db.close();

    env.RAILWAY_GIT_COMMIT_SHA = "bbb222";
    env.RAILWAY_GIT_COMMIT_MESSAGE = "Add the update bell\n\nlong body";
    db = openDatabase(file);
    setDbForTests(db);
    registerRelease(db);
    registerRelease(db);
    const s = updatesSummary(db);
    expect(s.version).toBe("bbb222");
    expect(s.releases.map((r) => r.id)).toEqual(["bbb222", "aaa111"]);
    expect(s.unseen).toBe(1);
    expect(s.releases[0].message).toBe("Add the update bell");
    // Changelog entries are announced once: the first deploy already carried them.
    expect(s.releases[1].entries.map((e) => e.id)).toEqual(CHANGELOG.map((e) => e.id));
    expect(s.releases[0].entries).toEqual([]);
    expect(fs.readdirSync(path.join(dir, "backups")).some((f) => f.includes("after-update"))).toBe(true);
    markReleasesSeen(db);
    expect(listReleases(db).every((r) => r.seen)).toBe(true);
  });

  it("warns when data on Railway isn't on a volume", () => {
    env.RAILWAY_ENVIRONMENT = "production";
    delete env.RAILWAY_VOLUME_MOUNT_PATH;
    expect(storageStatus()).toMatchObject({ persistent: false });
    expect(storageStatus().warning).toMatch(/hasn't told this deployment about any volume/);
    env.RAILWAY_VOLUME_MOUNT_PATH = "/data";
    env.DATA_DIR = tmp();
    expect(storageStatus().persistent).toBe(false); // DATA_DIR outside the volume
    delete env.RAILWAY_ENVIRONMENT;
    expect(storageStatus()).toEqual({ persistent: null, warning: null });
  });
});
