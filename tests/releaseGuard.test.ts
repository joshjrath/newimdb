/** The release guard: no start without a verified backup; schema updates rehearsed on a copy first. Synthetic data only. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { beforeEach, describe, expect, it } from "vitest";
import { MIGRATIONS, openDatabase, runMigrations, setDbForTests } from "@/lib/db";
import { createMedia } from "@/lib/repo/media";
import { releaseGuard } from "@/lib/backup/guard/release";
import { listBackups } from "@/lib/backup/guard/verified";
import { readStatus } from "@/lib/backup/guard/status";
import { buildInventory } from "@/lib/backup/inventory";

let data: string, dbFile: string;
const OLD = MIGRATIONS.length - 3;

function library(schema = MIGRATIONS.length) {
  data = fs.mkdtempSync(path.join(os.tmpdir(), "watch-release-test-"));
  process.env.DATA_DIR = data;
  dbFile = path.join(data, "watch.db");
  const db = openDatabase(dbFile);
  setDbForTests(db);
  createMedia({ type: "movie", metadata: { title: "Release Film", year: 2021 }, review: { rating: 5, status: "completed", body: "note" } });
  createMedia({ type: "tv", metadata: { title: "Release Show", year: 2018 }, review: { status: "watching" } });
  db.close();
  if (schema < MIGRATIONS.length) {
    // an older library: rebuild at the older schema and copy the records across via the real app
    fs.rmSync(data, { recursive: true, force: true });
    fs.mkdirSync(data, { recursive: true });
    const old = new Database(dbFile);
    old.pragma("journal_mode = WAL");
    old.pragma("foreign_keys = ON");
    runMigrations(old, dbFile, MIGRATIONS.slice(0, schema));
    old.prepare(`INSERT INTO media (uid, type, title, year, created_at, updated_at) VALUES ('u1','movie','Old Film',2001,'2020-01-01','2020-01-01')`).run();
    old.close();
  }
}

const personal = (f: string) => {
  const d = new Database(f, { readonly: true });
  try { return JSON.stringify(buildInventory(d).personal); } finally { d.close(); }
};
const version = (f: string) => {
  const d = new Database(f, { readonly: true });
  try { return (d.prepare(`SELECT version FROM schema_version`).get() as { version: number }).version; } finally { d.close(); }
};

beforeEach(() => {
  delete process.env.DATA_DIR;
});

describe("release guard", () => {
  it("a new version gets a verified, restore-tested backup before starting; a plain restart doesn't", async () => {
    library();
    const before = personal(dbFile);
    const r = await releaseGuard({ dbFile, data, commit: "aaaaaaa1" });
    expect(r, r.detail).toMatchObject({ ok: true, action: "backed-up" });
    expect(listBackups().map((b) => b.manifest.kind)).toEqual(["predeploy"]);
    expect(readStatus().lastRelease).toMatchObject({ ok: true, commit: "aaaaaaa1" });
    expect(readStatus().lastSuccessfulBackup?.kind).toBe("predeploy");
    const again = await releaseGuard({ dbFile, data, commit: "aaaaaaa1" });
    expect(again.action).toBe("restart");
    expect(listBackups().length).toBe(1);
    expect((await releaseGuard({ dbFile, data, commit: "bbbbbbb2" })).action).toBe("backed-up");
    expect(listBackups().length).toBe(2);
    expect(personal(dbFile)).toBe(before);
  });

  it("a schema update is rehearsed on a copy, then applied and checked", async () => {
    library(OLD);
    const r = await releaseGuard({ dbFile, data, commit: "ccccccc3" });
    expect(r, r.detail).toMatchObject({ ok: true, action: "migrated", from: OLD, to: MIGRATIONS.length });
    expect(version(dbFile)).toBe(MIGRATIONS.length);
    const b = listBackups()[0];
    expect(b.manifest.schemaVersion).toBe(OLD); // the backup is of the library before the update
  });

  it("blocks, without touching the library, when the rehearsed update loses a record", async () => {
    library(OLD);
    const before = fs.readFileSync(dbFile);
    const lossy = (f: string) => {
      const d = openDatabase(f);
      d.prepare(`DELETE FROM media WHERE uid = 'u1'`).run();
      d.close();
    };
    const r = await releaseGuard({ dbFile, data, commit: "ddddddd4", migrate: lossy });
    expect(r.ok).toBe(false);
    expect(r.detail).toMatch(/rehearsed schema update .* did not keep every record intact.*not touched/);
    expect(version(dbFile)).toBe(OLD);
    expect(fs.readFileSync(dbFile).equals(before)).toBe(true);
    expect(listBackups().length).toBe(1); // the verified backup is kept
    expect(readStatus().lastRelease).toMatchObject({ ok: false, commit: "ddddddd4" });
  });

  it("blocks when the update itself fails, and keeps the verified backup", async () => {
    library(OLD);
    let n = 0;
    const flaky = (f: string) => {
      if (++n === 2) throw new Error("disk I/O error");
      openDatabase(f).close();
    };
    const r = await releaseGuard({ dbFile, data, commit: "eeeeeee5", migrate: flaky });
    expect(r.ok).toBe(false);
    expect(r.detail).toContain("disk I/O error");
    expect(listBackups().length).toBe(1);
  });

  it("blocks a rollback to code older than the library", async () => {
    library();
    const r = await releaseGuard({ dbFile, data, commit: "fffffff6", migrations: MIGRATIONS.length - 1 });
    expect(r).toMatchObject({ ok: false, action: "blocked" });
    expect(r.detail).toContain("rollback");
    expect(listBackups().length).toBe(0);
  });

  it("a fresh install has nothing to protect; the emergency override is recorded", async () => {
    data = fs.mkdtempSync(path.join(os.tmpdir(), "watch-release-test-"));
    process.env.DATA_DIR = data;
    expect((await releaseGuard({ dbFile: path.join(data, "watch.db"), data, commit: "1" })).action).toBe("fresh-install");
    library();
    const r = await releaseGuard({ dbFile, data, commit: "2", override: true });
    expect(r.action).toBe("skipped-by-override");
    expect(readStatus().lastRelease?.detail).toContain("RELEASE_GUARD=skip");
  });
});
