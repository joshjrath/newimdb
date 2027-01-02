/**
 * Logical (JSON) backup rehearsal on ISOLATED COPIES (never a live library).
 *   REHEARSE_IN=<v35 watch.db> REHEARSE_WORK=<new folder> REHEARSE_OUT=<report.txt> [REHEARSE_SCRATCH=<prefix>] \
 *     npx vitest run -c vitest.rehearse.config.ts scripts/rehearse/logical.rehearse.ts
 * Exports the copy exactly as Settings → Backup does (exportAll), restores it with "replace" into a
 * NEW empty library (uploads copied alongside, as the owner would), compares every personal
 * fingerprint and every uploaded file, then restores the same backup again with "merge" (must change
 * nothing) and checks that Recently deleted entries came across intact.
 */
import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { openDatabase, setDbForTests } from "@/lib/db";
import { exportAll, restoreBackup, backupSchema } from "@/lib/repo/backup";
import { buildInventory, compareInventories } from "@/lib/backup/inventory";
import { checkDatabase } from "@/lib/backup/archive";
import { copySource, Report, sourceDigest } from "./lib";
import "./no-network.mjs"; // no outbound network from this process
import { guardIsolation, scrubProcessEnv } from "./isolation";

const src = process.env.REHEARSE_IN ?? "", work = process.env.REHEARSE_WORK ?? "", out = process.env.REHEARSE_OUT ?? "";

it.runIf(Boolean(src && work && out))("logical backup round trip", async () => {
  guardIsolation([src, work]);
  scrubProcessEnv();
  if (fs.existsSync(work) && fs.readdirSync(work).length) throw new Error(`${work} is not empty.`);
  const r = new Report(process.env.REHEARSE_SCRATCH);
  const digest = sourceDigest(src);
  r.log(`Logical (JSON) backup rehearsal: ${path.resolve(src)}`);
  const lib = path.join(path.resolve(work), "library", "watch.db");
  copySource(src, lib);
  process.env.DATA_DIR = path.dirname(lib);
  process.env.DATABASE_FILE = lib;
  const a = openDatabase(lib);
  setDbForTests(a);
  const upA = path.join(path.dirname(lib), "uploads");
  const before = buildInventory(a, { uploadsDir: fs.existsSync(upA) ? upA : undefined });
  const t0 = Date.now();
  const json = JSON.stringify(exportAll(a));
  r.log(`Exported: ${(json.length / 1048576).toFixed(1)} MB JSON in ${Date.now() - t0} ms (${before.summary.titles} titles, ${before.uploads.referenced.length} uploads referenced)`);
  a.close();

  const dest = path.join(path.resolve(work), "restored", "watch.db");
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  if (fs.existsSync(upA)) fs.cpSync(upA, path.join(path.dirname(dest), "uploads"), { recursive: true });
  process.env.DATA_DIR = path.dirname(dest);
  process.env.DATABASE_FILE = dest;
  const b = openDatabase(dest);
  setDbForTests(b);
  const backup = backupSchema.parse(JSON.parse(json));
  const t1 = Date.now();
  const res = await restoreBackup(backup, "replace", b);
  r.log(`Restored (replace) into a new empty library in ${Date.now() - t1} ms: ${JSON.stringify({ created: res.created, unresolved: res.ecosystem?.unresolved })}`);
  const upB = path.join(path.dirname(dest), "uploads");
  const after = buildInventory(b, { uploadsDir: fs.existsSync(upB) ? upB : undefined });
  const d = compareInventories(before, after);
  r.check(d.personalIdentical, `personal fingerprints identical (${Object.keys(before.personal).length} kinds; ${d.personal.length} differ)`);
  for (const p of d.personal) r.log(`      ${JSON.stringify(p)}`);
  r.check(d.titlesMissing.length === 0 && d.titlesChanged.length === 0 && d.titlesAdded.length === 0, `per-title fingerprints identical (${Object.keys(before.perTitle).length} titles)`);
  r.check(d.uploads.missingAfter.length === 0 && d.uploads.checksumChanged.length === 0 && d.uploads.unreferenced.length === 0, `uploads: ${after.uploads.referenced.length} referenced, ${d.uploads.missingAfter.length} missing, ${d.uploads.checksumChanged.length} changed`);
  const c = checkDatabase(b);
  r.check(c.ok, `integrity ${c.integrity.join("; ")}, foreign-key violations ${c.foreignKeyViolations}`);
  const undoA = before.personal.recoverableDeletes?.count ?? 0;
  r.check((after.personal.recoverableDeletes?.sha256 ?? "") === (before.personal.recoverableDeletes?.sha256 ?? ""), `Recently deleted carried verbatim (${undoA} entries; kept, not auto-restorable onto new ids)`);
  await restoreBackup(backup, "merge", b);
  const again = compareInventories(after, buildInventory(b, { uploadsDir: fs.existsSync(upB) ? upB : undefined }));
  // A merge rebuilds every title it restores, so internal row ids (and with them the raw table checksums)
  // change. What must not change: any personal record, any title, or the number of rows in any table.
  const rowsChanged = again.tables.filter((t) => !["audit_event", "app_setting"].includes(t.table) && t.before !== t.after);
  r.check(again.personalIdentical && again.titlesChanged.length === 0 && again.titlesMissing.length === 0 && again.titlesAdded.length === 0 && rowsChanged.length === 0,
    `restoring the same backup again (merge) changes nothing (${again.personal.length} personal kinds, ${again.titlesChanged.length} titles, ${rowsChanged.length} table row counts differ)`);
  b.close();
  r.check(sourceDigest(src) === digest, "source database unchanged (SHA-256 identical)");
  r.save(out);
  expect(r.failed).toBe(0);
});
