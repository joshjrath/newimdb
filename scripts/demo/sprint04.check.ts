// Vitest-free smoke check of a Sprint 04 demo database (FICTIONAL data). Read-only.
//   node scripts/demo/sprint04.check.ts <watch.db>
// Exits 1 unless the file opens, is schema v33, passes the integrity check, builds the inventory
// fingerprint, and holds the Sprint 04 records the seed adds.
import fs from "node:fs";
import Database from "better-sqlite3";
import { buildInventory } from "../../src/lib/backup/inventory.ts";
import { checkDatabase } from "../../src/lib/backup/archive.ts";

const file = process.argv[2];
if (!file || !fs.existsSync(file)) {
  console.error("Usage: node scripts/demo/sprint04.check.ts <watch.db>");
  process.exit(2);
}
const db = new Database(file, { readonly: true, fileMustExist: true });
const fail: string[] = [];
const version = (db.prepare(`SELECT MAX(version) v FROM schema_version`).get() as { v: number }).v;
if (version !== 33) fail.push(`schema v${version}, expected v33`);
const checks = checkDatabase(db);
if (!checks.ok) fail.push(`integrity: ${checks.integrity.join("; ")}, foreign-key violations: ${checks.foreignKeyViolations}`);
let fingerprint = "";
try {
  const inv = buildInventory(db, { bytes: fs.statSync(file).size });
  fingerprint = `${inv.summary.titles} titles`;
} catch (e) {
  fail.push(`inventory: ${(e as Error).message}`);
}
const expect: [string, string, number][] = [
  ["story parts", `SELECT COUNT(*) n FROM story_part`, 6],
  ["moments", `SELECT COUNT(*) n FROM moment`, 5],
  ["memories approved for Ash HQ", `SELECT COUNT(*) n FROM memory WHERE share_ash = 1`, 1],
  ["wiki revisions", `SELECT COUNT(*) n FROM wiki_revision`, 1],
  ["final award ceremonies", `SELECT COUNT(*) n FROM award_ceremony WHERE status = 'final'`, 1],
  ["draft award ceremonies", `SELECT COUNT(*) n FROM award_ceremony WHERE status = 'draft'`, 1],
  ["Hall of Fame entries", `SELECT COUNT(*) n FROM hall_of_fame`, 3],
  ["game items", `SELECT COUNT(*) n FROM game_item`, 10],
  ["offline sync receipts", `SELECT COUNT(*) n FROM sync_receipt`, 1],
  ["import previews awaiting review", `SELECT COUNT(*) n FROM import_batch WHERE status = 'preview'`, 1],
  ["applied import batches", `SELECT COUNT(*) n FROM import_batch WHERE status = 'applied'`, 1],
  ["bridge connections", `SELECT COUNT(*) n FROM bridge_connection WHERE status = 'active'`, 2],
  ["recently deleted entries", `SELECT COUNT(*) n FROM undo_entry WHERE restored_at IS NULL`, 1],
];
const found: string[] = [];
for (const [label, sql, min] of expect) {
  const n = (db.prepare(sql).get() as { n: number }).n;
  found.push(`${label}: ${n}`);
  if (n < min) fail.push(`${label}: ${n} (expected at least ${min})`);
}
db.close();
console.log(`${file}: schema v${version}, ${fingerprint}\n  ${found.join("\n  ")}`);
if (fail.length) {
  console.error(`FAILED:\n  ${fail.join("\n  ")}`);
  process.exit(1);
}
console.log("OK");
