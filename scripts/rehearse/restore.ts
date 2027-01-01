// Full-backup restore rehearsal on ISOLATED COPIES (never a live library).
//   node scripts/rehearse/restore.ts --in <watch.db> --work <new folder> --out <report.txt> [--label <text>] [--scratch <prefix>]
//        [--rollback-code <checkout of the previous release>]
// 1. Copies the source (and its uploads/) into the work folder; never writes to the source.
// 2. Takes a full backup of the copy (the same createFullBackup the app and scripts/full-backup.ts use).
// 3. Restores it into a NEW folder with scripts/verify-backup.ts (checksums, integrity, fingerprints,
//    uploads) and then compares the restored database with the copy row by row in every table (ids,
//    values, soft-delete stamps), and every uploaded file by SHA-256.
// With --rollback-code: the rollback drill. The copy is migrated to the current schema with this
// checkout's code, then the PRE-migration backup is restored and opened with the previous release's
// code, which must accept it unchanged (no newer schema), and it must be identical to the original.
import "./no-network.mjs"; // this process may not reach the network either
import { guardIsolation, isolatedEnv, scrubProcessEnv } from "./isolation.ts";
import { execFileSync, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { createFullBackup } from "../../src/lib/backup/archive.ts";
import { arg, checks, compareDumps, copySource, dump, Report, sourceDigest } from "./lib.ts";

const src = arg("--in"), work = arg("--work"), out = arg("--out"), rollback = arg("--rollback-code");
if (!src || !work || !out || !fs.existsSync(src)) { console.error("Usage: node scripts/rehearse/restore.ts --in <watch.db> --work <new folder> --out <report.txt>"); process.exit(2); }
if (fs.existsSync(work) && fs.readdirSync(work).length) { console.error(`${work} is not empty.`); process.exit(2); }
const here = path.resolve(import.meta.dirname, "../..");
guardIsolation([src, work, rollback]);
scrubProcessEnv();
const r = new Report(arg("--scratch"));
const W = path.resolve(work);
const digest = sourceDigest(src);
const filesIn = (dir: string) => (fs.existsSync(dir) ? Object.fromEntries(fs.readdirSync(dir).sort().map((f) => [f, crypto.createHash("sha256").update(fs.readFileSync(path.join(dir, f))).digest("hex")])) : {});

r.log(`Restore rehearsal: ${arg("--label") ?? path.basename(src)}`);
r.log(`Source: ${path.resolve(src)} (SHA-256 ${digest})`);
const lib = path.join(W, "library", "watch.db");
copySource(src, lib);
let db = new Database(lib, { readonly: true });
const before = dump(db);
db.close();
const uploadsBefore = filesIn(path.join(path.dirname(lib), "uploads"));
r.log(`Library copy: schema v${before.version}, ${Object.keys(before.tables).length} tables, ${Object.values(before.tables).reduce((n, t) => n + t.rows.size, 0)} rows, ${Object.keys(uploadsBefore).length} uploaded files`);

const backupAndVerify = async (dbFile: string, tag: string) => {
  const d = new Database(dbFile, { readonly: true });
  const t0 = Date.now();
  fs.mkdirSync(path.join(W, `backup-${tag}`), { recursive: true, mode: 0o700 });
  const b = await createFullBackup(d, path.dirname(dbFile), { outDir: path.join(W, `backup-${tag}`) });
  d.close();
  r.log(`  backup ${path.basename(b.file)}: ${(fs.statSync(b.file).size / 1048576).toFixed(1)} MB in ${Date.now() - t0} ms`);
  const into = path.join(W, `restored-${tag}`);
  const v = spawnSync(process.execPath, [path.join(here, "scripts/verify-backup.ts"), b.file, "--into", into], { encoding: "utf8", env: isolatedEnv(into) });
  for (const line of v.stdout.split("\n").filter((l) => /^(PASS|FAIL|      )/.test(l))) r.log(`  verify-backup: ${line.trim()}`);
  r.check(v.status === 0, `scripts/verify-backup.ts exit ${v.status}`);
  return { tar: b.file, into };
};

// ---- Backup → restore → compare ----
r.log("\nFull backup and restore");
const one = await backupAndVerify(lib, "1");
db = new Database(path.join(one.into, "watch.db"), { readonly: true });
const cmp = compareDumps(before, db);
const k = checks(db);
db.close();
r.check(cmp.diffs.length === 0 && cmp.newTables.length === 0 && cmp.newColumns.length === 0, `restored database row-by-row identical to the library in every table (${cmp.same.length} tables, ids and values)`);
for (const d of cmp.diffs) r.log(`      ${JSON.stringify(d)}`);
r.check(k.integrity === "ok" && k.fk === 0, `restored: integrity ${k.integrity}, foreign-key violations ${k.fk}`);
const uploadsAfter = filesIn(path.join(one.into, "uploads"));
const upDiff = Object.keys(uploadsBefore).filter((f) => uploadsAfter[f] !== uploadsBefore[f]);
r.check(upDiff.length === 0 && Object.keys(uploadsAfter).length === Object.keys(uploadsBefore).length, `uploaded files identical by SHA-256 (${Object.keys(uploadsBefore).length} files${upDiff.length ? `, differ: ${upDiff.join(", ")}` : ""})`);

// ---- Rollback drill ----
if (rollback) {
  r.log(`\nRollback through a verified restore (previous release: ${path.basename(rollback).replace(/^wt-/, "")})`);
  const o = execFileSync(process.execPath, [path.join(here, "scripts/rehearse/open-with.ts"), here, lib], { encoding: "utf8", env: isolatedEnv(path.dirname(lib)) });
  r.log(`  migrated the library with this checkout: ${o.trim().replace(/^opened with \S+: /, "")}`);
  const rb = path.join(W, "rollback");
  const v = spawnSync(process.execPath, [path.join(here, "scripts/verify-backup.ts"), one.tar, "--into", rb], { encoding: "utf8", env: isolatedEnv(rb) });
  r.check(v.status === 0, `pre-migration backup restored and verified into a new folder (verify-backup exit ${v.status})`);
  const p = spawnSync(process.execPath, [path.join(here, "scripts/rehearse/open-with.ts"), rollback, path.join(rb, "watch.db")], { encoding: "utf8", env: isolatedEnv(rb) });
  r.check(p.status === 0, `previous release opens the restored library: ${(p.stdout || p.stderr).trim().replace(/^opened with \S+: /, "").slice(0, 200)}`);
  db = new Database(path.join(rb, "watch.db"), { readonly: true });
  const c2 = compareDumps(before, db);
  const v2 = (db.prepare(`SELECT MAX(version) v FROM schema_version`).get() as { v: number }).v;
  db.close();
  r.check(v2 === before.version && c2.diffs.length === 0 && c2.newTables.length === 0, `rolled-back library is schema v${v2} and row-by-row identical to the original (${c2.same.length} tables)`);
  const rbUp = filesIn(path.join(rb, "uploads"));
  r.check(Object.keys(uploadsBefore).every((f) => rbUp[f] === uploadsBefore[f]), `rolled-back uploads identical (${Object.keys(rbUp).length} files)`);
}
r.check(sourceDigest(src) === digest, "source database unchanged (SHA-256 identical)");
r.save(out);
process.exit(r.failed ? 1 : 0);
