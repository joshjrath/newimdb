// Full, independently restorable backup: one .tar holding a consistent SQLite snapshot,
// every uploaded image, the poster cache, an inventory with fingerprints, the snapshot's
// integrity results and a SHA-256 manifest. Plain tar, so any OS can open it.
//
// The live database is never copied as a file: the snapshot comes from SQLite's online
// backup API, which is consistent while the app keeps running. Nothing here writes to the
// live database. Keep this file free of "@/" imports so scripts can load it with Node.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { buildInventory, type Inventory } from "./inventory.ts";

type DB = Database.Database;

// ---- tar (POSIX ustar) -------------------------------------------------------------

const BLOCK = 512;

function header(name: string, size: number, mtime: number): Buffer {
  const h = Buffer.alloc(BLOCK, 0);
  let prefix = "";
  let base = name;
  if (Buffer.byteLength(name) > 100) {
    const cut = name.lastIndexOf("/", 155);
    if (cut <= 0 || Buffer.byteLength(name.slice(cut + 1)) > 100) throw new Error(`Path too long for tar: ${name}`);
    prefix = name.slice(0, cut);
    base = name.slice(cut + 1);
  }
  const put = (s: string, off: number, len: number) => h.write(s, off, len, "utf8");
  const oct = (v: number, len: number) => v.toString(8).padStart(len - 1, "0") + "\0";
  put(base, 0, 100);
  put(oct(0o600, 8), 100, 8);
  put(oct(0, 8), 108, 8);
  put(oct(0, 8), 116, 8);
  put(oct(size, 12), 124, 12);
  put(oct(Math.floor(mtime / 1000), 12), 136, 12);
  put("        ", 148, 8);
  put("0", 156, 1);
  put("ustar\0", 257, 6);
  put("00", 263, 2);
  put(prefix, 345, 155);
  let sum = 0;
  for (const b of h) sum += b;
  put(sum.toString(8).padStart(6, "0") + "\0 ", 148, 8);
  return h;
}

export interface TarEntry {
  name: string;
  file?: string;
  data?: Buffer;
}

/** Write a tar file. Files are streamed in chunks, so large databases never sit in memory. */
export function writeTar(out: string, entries: TarEntry[]) {
  const fd = fs.openSync(out, "w", 0o600);
  try {
    const chunk = Buffer.alloc(1 << 20);
    for (const e of entries) {
      const size = e.data ? e.data.length : fs.statSync(e.file!).size;
      const mtime = e.file ? fs.statSync(e.file).mtimeMs : Date.now();
      fs.writeSync(fd, header(e.name, size, mtime));
      if (e.data) fs.writeSync(fd, e.data);
      else {
        const src = fs.openSync(e.file!, "r");
        try {
          let read: number;
          let left = size;
          while (left > 0 && (read = fs.readSync(src, chunk, 0, Math.min(chunk.length, left), null)) > 0) {
            fs.writeSync(fd, chunk, 0, read);
            left -= read;
          }
        } finally {
          fs.closeSync(src);
        }
      }
      const pad = (BLOCK - (size % BLOCK)) % BLOCK;
      if (pad) fs.writeSync(fd, Buffer.alloc(pad));
    }
    fs.writeSync(fd, Buffer.alloc(BLOCK * 2));
  } finally {
    fs.closeSync(fd);
  }
}

/** Extract a tar written by writeTar (regular files only) into `dir`. Returns the names. */
export function extractTar(file: string, dir: string): string[] {
  const fd = fs.openSync(file, "r");
  const names: string[] = [];
  try {
    const h = Buffer.alloc(BLOCK);
    let pos = 0;
    const total = fs.fstatSync(fd).size;
    while (pos + BLOCK <= total) {
      fs.readSync(fd, h, 0, BLOCK, pos);
      pos += BLOCK;
      if (h.every((b) => b === 0)) break;
      const str = (off: number, len: number) => h.toString("utf8", off, off + len).replace(/\0.*$/s, "");
      const name = [str(345, 155), str(0, 100)].filter(Boolean).join("/");
      const size = parseInt(str(124, 12).trim() || "0", 8);
      const type = str(156, 1) || "0";
      const dest = path.resolve(dir, name);
      if (!dest.startsWith(path.resolve(dir) + path.sep)) throw new Error(`Unsafe path in archive: ${name}`);
      if (type === "0") {
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        const out = fs.openSync(dest, "w", 0o600);
        const buf = Buffer.alloc(1 << 20);
        let left = size, at = pos;
        while (left > 0) {
          const r = fs.readSync(fd, buf, 0, Math.min(buf.length, left), at);
          if (r <= 0) throw new Error(`Archive truncated in ${name}`);
          fs.writeSync(out, buf, 0, r);
          left -= r;
          at += r;
        }
        fs.closeSync(out);
        names.push(name);
      }
      pos += Math.ceil(size / BLOCK) * BLOCK;
    }
  } finally {
    fs.closeSync(fd);
  }
  return names;
}

export function sha256File(file: string): string {
  const h = crypto.createHash("sha256");
  const fd = fs.openSync(file, "r");
  const buf = Buffer.alloc(1 << 20);
  try {
    let r: number;
    while ((r = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, r));
  } finally {
    fs.closeSync(fd);
  }
  return h.digest("hex");
}

// ---- database checks ---------------------------------------------------------------

export interface DbChecks {
  integrity: string[];
  foreignKeyViolations: number;
  ok: boolean;
}

export function checkDatabase(db: DB): DbChecks {
  const integrity = (db.prepare(`PRAGMA integrity_check`).all() as { integrity_check: string }[]).map((r) => r.integrity_check);
  const foreignKeyViolations = (db.prepare(`PRAGMA foreign_key_check`).all() as unknown[]).length;
  return { integrity, foreignKeyViolations, ok: integrity.length === 1 && integrity[0] === "ok" && foreignKeyViolations === 0 };
}

// ---- full backup -------------------------------------------------------------------

const listFiles = (dir: string, base = dir): string[] =>
  fs.existsSync(dir)
    ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
        const p = path.join(dir, d.name);
        return d.isDirectory() ? listFiles(p, base) : d.isFile() ? [path.relative(base, p)] : [];
      })
    : [];

export const RESTORE_TEXT = `Specular Watch: full backup
==========================

Contents
  watch.db            Consistent SQLite snapshot (online backup API), all tables.
  uploads/            Every file you uploaded (posters, artwork, journal attachments, profile images;
                      served at /api/uploads/...). inventory.json lists the SHA-256 of each one a
                      record uses, and any that were already missing when the backup was taken.
  cache/posters/      Cached copies of remote posters (can be re-downloaded; kept for safety).
  inventory.json      Counts and fingerprints of every table and every kind of personal record.
  checks.json         PRAGMA integrity_check and foreign_key_check results for watch.db.
  MANIFEST.sha256     SHA-256 of every file above (check with: sha256sum -c MANIFEST.sha256).

Verify (from the app's source folder)
  node scripts/verify-backup.ts <this .tar>

Restore into a NEW, separate folder (never over a live database)
  mkdir restored && tar -xf <this .tar> -C restored
  DATA_DIR=$PWD/restored OWNER_PASSWORD=<a password> npm start
  The app opens restored/watch.db and serves restored/uploads.

Restoring production is a deliberate, approved step; see docs/recovery/RECOVERY.md.
`;

export interface FullBackupResult {
  file: string;
  sha256: string;
  bytes: number;
  createdAt: string;
  checks: DbChecks;
  inventory: Inventory;
  files: number;
}

/**
 * Build a full backup of the database open in `db` plus the files under `dataDir`.
 * The archive is written to `outDir` (default: the OS temp folder, off the data volume).
 */
export async function createFullBackup(db: DB, dataDir: string, opts: { outDir?: string; includePosterCache?: boolean } = {}): Promise<FullBackupResult> {
  const createdAt = new Date().toISOString();
  const stamp = createdAt.replace(/[:.]/g, "-");
  const work = fs.mkdtempSync(path.join(opts.outDir ?? os.tmpdir(), "watch-full-"));
  try {
    const snap = path.join(work, "watch.db");
    await db.backup(snap);
    const snapDb = new Database(snap, { readonly: true });
    let checks: DbChecks, inventory: Inventory;
    try {
      checks = checkDatabase(snapDb);
      inventory = buildInventory(snapDb, { bytes: fs.statSync(snap).size, uploadsDir: path.join(dataDir, "uploads") });
    } finally {
      snapDb.close();
    }

    const entries: TarEntry[] = [{ name: "watch.db", file: snap }];
    for (const rel of listFiles(path.join(dataDir, "uploads")).sort()) entries.push({ name: `uploads/${rel.split(path.sep).join("/")}`, file: path.join(dataDir, "uploads", rel) });
    if (opts.includePosterCache !== false)
      for (const rel of listFiles(path.join(dataDir, "cache", "posters")).sort())
        entries.push({ name: `cache/posters/${rel.split(path.sep).join("/")}`, file: path.join(dataDir, "cache", "posters", rel) });

    const data = (s: string) => Buffer.from(s, "utf8");
    entries.push({ name: "inventory.json", data: data(JSON.stringify(inventory, null, 2)) });
    entries.push({ name: "checks.json", data: data(JSON.stringify({ createdAt, ...checks }, null, 2)) });
    entries.push({ name: "RESTORE.txt", data: data(RESTORE_TEXT) });
    const manifest = entries
      .map((e) => `${e.data ? crypto.createHash("sha256").update(e.data).digest("hex") : sha256File(e.file!)}  ${e.name}`)
      .join("\n") + "\n";
    entries.push({ name: "MANIFEST.sha256", data: data(manifest) });

    const out = path.join(opts.outDir ?? os.tmpdir(), `specular-watch-full-${stamp}.tar`);
    writeTar(out, entries);
    return { file: out, sha256: sha256File(out), bytes: fs.statSync(out).size, createdAt, checks, inventory, files: entries.length };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}
