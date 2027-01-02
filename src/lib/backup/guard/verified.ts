import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import zlib from "node:zlib";
import Database from "better-sqlite3";
import { dataDir, getDb, type DB } from "../../db.ts";
import { checkDatabase, createFullBackup, extractTar, sha256File } from "../archive.ts";
import { buildInventory, compareInventories, type Inventory } from "../inventory.ts";
import { guardDir, KINDS, RETENTION, type BackupKind } from "./config.ts";

export const MANIFEST_FORMAT = "specular-watch-verified-backup";

/** The sidecar written next to every verified backup (`<file>.json`). No record values, only checksums and counts. */
export interface BackupManifest {
  format: typeof MANIFEST_FORMAT;
  version: 1;
  kind: BackupKind;
  createdAt: string;
  commit: string | null;
  schemaVersion: number | null;
  /** The full backup (tar: database, uploads, inventory, checks, MANIFEST.sha256). */
  tarSha256: string;
  tarBytes: number;
  /** The compressed file on disk. */
  gzSha256: string;
  gzBytes: number;
  integrity: string[];
  foreignKeyViolations: number;
  /** SHA-256 of every personal-record fingerprint at backup time. */
  personalDigest: string;
  titles: number;
  uploads: { referenced: number; missing: number };
  /** Set when this copy was promoted from another (e.g. the daily copy kept as this week's). */
  promotedFrom?: string;
}

export interface VerifiedBackup {
  file: string;
  manifest: BackupManifest;
}

export const personalDigest = (inv: Inventory) => crypto.createHash("sha256").update(JSON.stringify(inv.personal)).digest("hex");
const stamp = (iso: string) => iso.replace(/[:.]/g, "-");
const kindDir = (kind: BackupKind, dir = guardDir()) => path.join(dir, kind);

async function gunzipSha(file: string): Promise<string> {
  const h = crypto.createHash("sha256");
  await pipeline(fs.createReadStream(file), zlib.createGunzip(), async function* (src) {
    for await (const chunk of src) h.update(chunk as Buffer);
  });
  return h.digest("hex");
}

function freeBytes(dir: string): number {
  const s = fs.statfsSync(dir);
  return Number(s.bavail) * Number(s.bsize);
}

function writeJsonAtomic(file: string, data: unknown) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/**
 * Take a verified backup: a consistent full backup of the live database (plus uploaded files),
 * checked (integrity, foreign keys), fingerprinted, compressed onto the volume, and read back
 * (the compressed file must decompress to exactly the archive that was checked). Throws, leaving
 * nothing behind, if any step fails. Never touches the library itself.
 */
export async function createVerifiedBackup(
  kind: BackupKind,
  o: { db?: DB; data?: string; dir?: string; commit?: string | null } = {},
): Promise<VerifiedBackup> {
  const db = o.db ?? getDb();
  const data = o.data ?? dataDir();
  const dir = kindDir(kind, o.dir);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const dbBytes = (db.prepare(`SELECT page_count * page_size AS n FROM pragma_page_count(), pragma_page_size()`).get() as { n: number }).n;
  const need = dbBytes * 2 + 50 * 1024 * 1024;
  if (freeBytes(dir) < need) throw new Error(`not enough free space on the data volume (need about ${Math.ceil(need / 1048576)} MB)`);

  const work = fs.mkdtempSync(path.join(os.tmpdir(), "watch-guard-"));
  const partial = path.join(dir, `.partial-${process.pid}-${Date.now()}.tar.gz`);
  try {
    const full = await createFullBackup(db, data, { outDir: work, includePosterCache: false });
    if (!full.checks.ok) throw new Error(`the copy failed its integrity check (${full.checks.integrity.slice(0, 3).join("; ")}; foreign-key violations ${full.checks.foreignKeyViolations})`);
    await pipeline(fs.createReadStream(full.file), zlib.createGzip({ level: 6 }), fs.createWriteStream(partial, { mode: 0o600 }));
    const readBack = await gunzipSha(partial);
    if (readBack !== full.sha256) throw new Error("the compressed copy did not read back identically");
    const file = path.join(dir, `specular-watch-${stamp(full.createdAt)}-${kind}.tar.gz`);
    fs.renameSync(partial, file);
    const manifest: BackupManifest = {
      format: MANIFEST_FORMAT,
      version: 1,
      kind,
      createdAt: full.createdAt,
      commit: o.commit ?? process.env.RAILWAY_GIT_COMMIT_SHA ?? null,
      schemaVersion: full.inventory.database.schemaVersion,
      tarSha256: full.sha256,
      tarBytes: full.bytes,
      gzSha256: sha256File(file),
      gzBytes: fs.statSync(file).size,
      integrity: full.checks.integrity,
      foreignKeyViolations: full.checks.foreignKeyViolations,
      personalDigest: personalDigest(full.inventory),
      titles: Object.keys(full.inventory.perTitle).length,
      uploads: { referenced: full.inventory.uploads.referenced.length, missing: full.inventory.uploads.missing?.length ?? 0 },
    };
    writeJsonAtomic(`${file}.json`, manifest);
    return { file, manifest };
  } finally {
    fs.rmSync(partial, { force: true });
    fs.rmSync(work, { recursive: true, force: true });
  }
}

/** Keep a verified copy as this week's or month's too (a byte-identical copy, re-checked). */
export function promoteBackup(src: VerifiedBackup, kind: BackupKind, dir = guardDir()): VerifiedBackup {
  const d = kindDir(kind, dir);
  fs.mkdirSync(d, { recursive: true, mode: 0o700 });
  const file = path.join(d, path.basename(src.file).replace(/-[a-z]+\.tar\.gz$/, `-${kind}.tar.gz`));
  const partial = `${file}.partial`;
  fs.copyFileSync(src.file, partial);
  if (sha256File(partial) !== src.manifest.gzSha256) {
    fs.rmSync(partial, { force: true });
    throw new Error("the promoted copy did not match");
  }
  fs.renameSync(partial, file);
  const manifest = { ...src.manifest, kind, promotedFrom: path.basename(src.file) };
  writeJsonAtomic(`${file}.json`, manifest);
  return { file, manifest };
}

export function readManifest(file: string): BackupManifest | null {
  try {
    const m = JSON.parse(fs.readFileSync(`${file}.json`, "utf8")) as BackupManifest;
    return m.format === MANIFEST_FORMAT ? m : null;
  } catch {
    return null;
  }
}

/** Every verified backup on the volume (only files that have their manifest), newest first. */
export function listBackups(dir = guardDir()): VerifiedBackup[] {
  const out: VerifiedBackup[] = [];
  for (const kind of KINDS) {
    const d = kindDir(kind, dir);
    if (!fs.existsSync(d)) continue;
    for (const f of fs.readdirSync(d)) {
      if (!/^specular-watch-.+\.tar\.gz$/.test(f)) continue;
      const file = path.join(d, f);
      const manifest = readManifest(file);
      if (manifest) out.push({ file, manifest });
    }
  }
  return out.sort((a, b) => b.manifest.createdAt.localeCompare(a.manifest.createdAt));
}

export interface RestoreTestResult {
  ok: boolean;
  detail: string;
  checks: string[];
}

/**
 * Isolated restore test: decompress and unpack the backup into a temporary folder (never the live data
 * folder), check every file against the archive's own checksums, open the restored database read-only,
 * run the integrity and foreign-key checks, and compare every personal-record fingerprint and uploaded
 * file with what was recorded when the backup was taken. Deletes the temporary folder afterwards.
 */
export async function restoreTest(file: string): Promise<RestoreTestResult> {
  const checks: string[] = [];
  const fail = (why: string): RestoreTestResult => ({ ok: false, detail: why, checks });
  const m = readManifest(file);
  if (!m) return fail("the backup's manifest is missing or unreadable");
  if (sha256File(file) !== m.gzSha256) return fail("the compressed file no longer matches its checksum");
  checks.push("compressed file matches its checksum");
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "watch-restore-test-"));
  try {
    const tar = path.join(work, "backup.tar");
    await pipeline(fs.createReadStream(file), zlib.createGunzip(), fs.createWriteStream(tar, { mode: 0o600 }));
    if (sha256File(tar) !== m.tarSha256) return fail("the archive inside does not match its checksum");
    checks.push("archive matches its checksum");
    const out = path.join(work, "restored");
    fs.mkdirSync(out);
    extractTar(tar, out);
    const listed = fs.readFileSync(path.join(out, "MANIFEST.sha256"), "utf8").trim().split("\n");
    for (const line of listed) {
      const [sha, name] = [line.slice(0, 64), line.slice(66)];
      const f = path.join(out, name);
      if (!fs.existsSync(f) || sha256File(f) !== sha) return fail(`a file in the backup is missing or changed (${name.startsWith("uploads/") ? "an uploaded file" : name})`);
    }
    checks.push(`all ${listed.length} files match the archive's checksums`);
    const saved = JSON.parse(fs.readFileSync(path.join(out, "inventory.json"), "utf8")) as Inventory;
    const dbFile = path.join(out, "watch.db");
    const db = new Database(dbFile, { readonly: true, fileMustExist: true });
    try {
      const c = checkDatabase(db);
      if (!c.ok) return fail(`the restored database failed its integrity check (foreign-key violations ${c.foreignKeyViolations})`);
      checks.push("restored database: integrity ok, no foreign-key violations");
      const now = buildInventory(db, { bytes: fs.statSync(dbFile).size, uploadsDir: path.join(out, "uploads") });
      const d = compareInventories(saved, now);
      if (!d.personalIdentical || d.titlesChanged.length || d.titlesMissing.length || d.titlesAdded.length)
        return fail(`restored records differ from the backup's record (${d.personal.length} kinds, ${d.titlesChanged.length + d.titlesMissing.length + d.titlesAdded.length} titles)`);
      if (personalDigest(now) !== m.personalDigest) return fail("restored records differ from the fingerprints taken when the backup was made");
      if (d.uploads.missingAfter.length || d.uploads.checksumChanged.length) return fail(`${d.uploads.missingAfter.length + d.uploads.checksumChanged.length} uploaded files missing or changed`);
      checks.push(`every personal record identical (${m.titles} titles), ${m.uploads.referenced} uploaded files present`);
    } finally {
      db.close();
    }
    return { ok: true, detail: `Restored into an isolated folder: checksums, all files, database integrity and every personal record (${m.titles} titles) verified.`, checks };
  } catch (e) {
    return fail(`the restore test could not finish (${(e as Error).message})`);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

/**
 * Retention: keep the newest RETENTION[kind] backups of each kind. Only this folder's own verified
 * backups are ever deleted, never the newest verified backup overall, and never `backups/` or
 * `preserved/`. Returns the files removed.
 */
export function pruneBackups(dir = guardDir(), keep: Record<BackupKind, number> = RETENTION): string[] {
  const all = listBackups(dir);
  const newest = all[0]?.file;
  const removed: string[] = [];
  for (const kind of KINDS) {
    const mine = all.filter((b) => b.manifest.kind === kind && path.dirname(b.file) === kindDir(kind, dir));
    for (const b of mine.slice(Math.max(1, keep[kind]))) {
      if (b.file === newest) continue;
      fs.rmSync(b.file, { force: true });
      fs.rmSync(`${b.file}.json`, { force: true });
      removed.push(b.file);
    }
  }
  return removed;
}
