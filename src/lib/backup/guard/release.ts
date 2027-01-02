import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import zlib from "node:zlib";
import Database from "better-sqlite3";
import { MIGRATIONS, openDatabase } from "../../db.ts";
import { checkDatabase, extractTar } from "../archive.ts";
import { buildInventory, compareInventories, type Inventory, type InventoryDiff } from "../inventory.ts";
import { guardDir } from "./config.ts";
import { readStatus, updateStatus } from "./status.ts";
import { createVerifiedBackup, pruneBackups, restoreTest, type VerifiedBackup } from "./verified.ts";

/**
 * The release guard. Runs before the app starts on every deployment (package.json "start"):
 *
 *  1. When this is a new version or the library needs a schema update: take a verified backup of the
 *     library and restore-test it in an isolated folder. No backup, no start.
 *  2. When the schema needs updating: rehearse the update on a copy restored from that backup and
 *     require every personal record to come through identical. Only then update the real library,
 *     and check it again the same way.
 *  3. Any failure: the app is not started (the deployment fails), nothing is deleted or restored over,
 *     the reason is logged and recorded, and you are notified.
 *
 * Restarting the same version with nothing to update skips straight to starting.
 */

export interface ReleaseOutcome {
  ok: boolean;
  action: "fresh-install" | "restart" | "backed-up" | "migrated" | "skipped-by-override" | "blocked";
  detail: string;
  from?: number;
  to?: number;
  backup?: string;
}

const personalOk = (d: InventoryDiff) => d.personalIdentical && !d.titlesChanged.length && !d.titlesMissing.length && !d.titlesAdded.length;
const describe = (d: InventoryDiff) =>
  `${d.personal.length} kinds of personal record differ, ${d.titlesChanged.length} titles changed, ${d.titlesMissing.length} missing, ${d.titlesAdded.length} added`;

function schemaOf(file: string): number {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    const has = db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='schema_version'`).get();
    return has ? ((db.prepare(`SELECT version FROM schema_version`).get() as { version: number } | undefined)?.version ?? 0) : 0;
  } finally {
    db.close();
  }
}

function inventoryOf(file: string, uploadsDir: string): { inv: Inventory; ok: boolean; why: string } {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    const c = checkDatabase(db);
    return { inv: buildInventory(db, { bytes: fs.statSync(file).size, uploadsDir }), ok: c.ok, why: c.ok ? "" : `integrity: ${c.integrity.slice(0, 3).join("; ")}; foreign-key violations: ${c.foreignKeyViolations}` };
  } finally {
    db.close();
  }
}

/** Unpack a verified backup's database into `dir`. */
async function unpackDb(b: VerifiedBackup, dir: string): Promise<string> {
  const tar = path.join(dir, "b.tar");
  await pipeline(fs.createReadStream(b.file), zlib.createGunzip(), fs.createWriteStream(tar, { mode: 0o600 }));
  const out = path.join(dir, "x");
  fs.mkdirSync(out);
  extractTar(tar, out);
  fs.rmSync(tar);
  return path.join(out, "watch.db");
}

export async function releaseGuard(o: { dbFile: string; data: string; commit: string | null; migrations?: number; override?: boolean; now?: Date; migrate?: (file: string) => void }): Promise<ReleaseOutcome> {
  const now = (o.now ?? new Date()).toISOString();
  const commit = o.commit ?? "unknown";
  const target = o.migrations ?? MIGRATIONS.length;
  const migrate = o.migrate ?? ((f: string) => openDatabase(f).close());
  const record = (r: ReleaseOutcome) => {
    try {
      updateStatus((s) => {
        s.lastRelease = { at: now, commit, ok: r.ok, detail: r.detail, migratedFrom: r.from, migratedTo: r.to, backup: r.backup };
        if (r.backup && r.ok) {
          const step = { at: now, ok: true, kind: "predeploy", detail: `Verified pre-deployment backup for ${commit.slice(0, 7)}.`, file: r.backup };
          s.lastBackup = step;
          s.lastSuccessfulBackup = step;
          (s.lastByKind ??= {}).predeploy = now;
        }
      });
    } catch {}
    return r;
  };

  if (!fs.existsSync(o.dbFile)) return record({ ok: true, action: "fresh-install", detail: "No library yet: nothing to back up." });
  if (o.override) return record({ ok: true, action: "skipped-by-override", detail: "RELEASE_GUARD=skip is set: started without the pre-deployment backup. Remove it once the emergency is over." });

  let from: number;
  try {
    from = schemaOf(o.dbFile);
  } catch (e) {
    return record({ ok: false, action: "blocked", detail: `The library couldn't be opened to read its schema (${(e as Error).message}).` });
  }
  if (from > target) return record({ ok: false, action: "blocked", detail: `The library is at schema ${from}, newer than this version of the app (${target}). This looks like a rollback to older code: nothing was changed. Deploy a version at schema ${from} or newer.`, from, to: target });

  const last = readStatus().lastRelease;
  if (from === target && last?.ok && last.commit === commit) return record({ ok: true, action: "restart", detail: `Restart of ${commit.slice(0, 7)} at schema ${from}: no backup needed.`, from, to: target });

  // 1. mandatory verified backup
  let backup: VerifiedBackup;
  const live = new Database(o.dbFile, { fileMustExist: true });
  try {
    live.pragma("busy_timeout = 10000");
    backup = await createVerifiedBackup("predeploy", { db: live, data: o.data, commit: o.commit });
  } catch (e) {
    return record({ ok: false, action: "blocked", detail: `The pre-deployment backup failed (${(e as Error).message}).`, from, to: target });
  } finally {
    live.close();
  }
  const test = await restoreTest(backup.file);
  if (!test.ok) return record({ ok: false, action: "blocked", detail: `The pre-deployment backup failed its restore test (${test.detail}).`, from, to: target, backup: backup.file });
  try {
    pruneBackups();
  } catch {}

  if (from === target) return record({ ok: true, action: "backed-up", detail: `Verified and restore-tested backup taken before starting ${commit.slice(0, 7)} (schema ${from}, no update needed).`, from, to: target, backup: backup.file });

  // 2. rehearse the update on a restored copy
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "watch-release-"));
  const uploads = path.join(o.data, "uploads");
  try {
    const copy = await unpackDb(backup, work);
    const before = inventoryOf(copy, uploads);
    try {
      migrate(copy);
    } catch (e) {
      return record({ ok: false, action: "blocked", detail: `Rehearsing the schema update ${from} → ${target} on a copy failed (${(e as Error).message}). The library was not touched.`, from, to: target, backup: backup.file });
    }
    const rehearsed = inventoryOf(copy, uploads);
    const rd = compareInventories(before.inv, rehearsed.inv);
    if (!rehearsed.ok || schemaOf(copy) !== target || !personalOk(rd))
      return record({ ok: false, action: "blocked", detail: `The rehearsed schema update ${from} → ${target} did not keep every record intact (${rehearsed.ok ? describe(rd) : rehearsed.why}). The library was not touched.`, from, to: target, backup: backup.file });

    // 3. the real update, checked the same way
    try {
      migrate(o.dbFile);
    } catch (e) {
      return record({ ok: false, action: "blocked", detail: `The schema update ${from} → ${target} failed (${(e as Error).message}). It runs in a transaction, and the verified backup ${path.basename(backup.file)} is kept.`, from, to: target, backup: backup.file });
    }
    const after = inventoryOf(o.dbFile, uploads);
    const d = compareInventories(before.inv, after.inv);
    if (!after.ok || schemaOf(o.dbFile) !== target || !personalOk(d) || d.uploads.missingAfter.length)
      return record({ ok: false, action: "blocked", detail: `After the schema update ${from} → ${target} the library doesn't match the backup (${after.ok ? describe(d) : after.why}). The app was not started; the verified backup ${path.basename(backup.file)} is kept. Nothing was restored over the library.`, from, to: target, backup: backup.file });
    return record({ ok: true, action: "migrated", detail: `Schema ${from} → ${target}: verified backup, rehearsal on a copy and the real update all kept every personal record identical.`, from, to: target, backup: backup.file });
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

/** A blocked deployment is announced in the inbox (and by push) directly, since the app isn't running. */
export async function announceBlocked(dbFile: string, detail: string) {
  if (!fs.existsSync(dbFile)) return;
  let db: Database.Database | null = null;
  try {
    db = new Database(dbFile, { fileMustExist: true });
    db.pragma("busy_timeout = 5000");
    const has = db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='notification'`).get();
    if (has)
      db.prepare(`INSERT OR IGNORE INTO notification (uid, category, dedup_key, title, body, href, sources, created_at) VALUES (?,?,?,?,?,?,?,?)`)
        .run(crypto.randomUUID(), "backup", `backup:release-blocked:${new Date().toISOString().slice(0, 10)}`, "Deployment blocked", detail, "/studio/backups", "[]", new Date().toISOString());
  } catch (e) {
    console.error("[release-guard] couldn't add the inbox message:", (e as Error).message);
  }
  try {
    if (db) {
      const { sendToAll } = await import("../../s4/device/push.ts");
      await sendToAll({ title: "Deployment blocked", body: detail.slice(0, 180), href: "/studio/backups", tag: "backup" }, db as never);
    }
  } catch (e) {
    console.error("[release-guard] couldn't send the push notification:", (e as Error).message);
  } finally {
    db?.close();
  }
}

export const releaseDir = guardDir;
