// Vitest-free smoke check of a Sprint 05 demo database (FICTIONAL data). Read-only.
//   node scripts/demo/sprint05.check.ts <watch.db> [uploads dir]
// Exits 1 unless the file opens, is schema v35, passes the integrity and foreign-key checks, builds
// the inventory fingerprint, finds every referenced upload on disk, and holds the Sprint 05 records
// the seed adds (history, journal, drafts, tournaments, profile, bridge, sync receipts, health).
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { buildInventory } from "../../src/lib/backup/inventory.ts";
import { checkDatabase } from "../../src/lib/backup/archive.ts";

const file = process.argv[2];
if (!file || !fs.existsSync(file)) {
  console.error("Usage: node scripts/demo/sprint05.check.ts <watch.db> [uploads dir]");
  process.exit(2);
}
const uploadsDir = process.argv[3] ?? path.join(path.dirname(file), "uploads");
const db = new Database(file, { readonly: true, fileMustExist: true });
const fail: string[] = [];
const version = (db.prepare(`SELECT MAX(version) v FROM schema_version`).get() as { v: number }).v;
if (version !== 35) fail.push(`schema v${version}, expected v35`);
const checks = checkDatabase(db);
if (!checks.ok) fail.push(`integrity: ${checks.integrity.join("; ")}, foreign-key violations: ${checks.foreignKeyViolations}`);
let summary = "";
try {
  const inv = buildInventory(db, { bytes: fs.statSync(file).size, uploadsDir: fs.existsSync(uploadsDir) ? uploadsDir : undefined });
  summary = `${inv.summary.titles} titles, ${inv.uploads.referenced.length} uploads referenced`;
  if (inv.uploads.missing?.length) fail.push(`missing uploads: ${inv.uploads.missing.join(", ")}`);
} catch (e) {
  fail.push(`inventory: ${(e as Error).message}`);
}
const expect: [string, string, number][] = [
  ["history events", `SELECT COUNT(*) n FROM history_event`, 20],
  ["retrospective history (labelled)", `SELECT COUNT(*) n FROM history_event WHERE source = 'retrospective'`, 1],
  ["taste snapshots", `SELECT COUNT(*) n FROM taste_snapshot`, 4],
  ["external ratings, all fixture-labelled", `SELECT COUNT(*) n FROM external_rating WHERE provenance = 'fixture'`, 18],
  ["external ratings not labelled fixture (must be 0)", `SELECT -COUNT(*) n FROM external_rating WHERE provenance <> 'fixture'`, 0],
  ["rating reflections", `SELECT COUNT(*) n FROM rating_reflection WHERE deleted_at IS NULL`, 3],
  ["drafts", `SELECT COUNT(*) n FROM draft WHERE deleted_at IS NULL`, 2],
  ["draft picks", `SELECT COUNT(*) n FROM draft_pick`, 12],
  ["completed tournaments with a champion", `SELECT COUNT(*) n FROM tournament WHERE status = 'complete' AND champion_id IS NOT NULL`, 1],
  ["active tournaments", `SELECT COUNT(*) n FROM tournament WHERE status = 'active'`, 1],
  ["tournament matches", `SELECT COUNT(*) n FROM tournament_match`, 11],
  ["tournament log entries", `SELECT COUNT(*) n FROM tournament_log`, 12],
  ["matchups", `SELECT COUNT(*) n FROM matchup`, 2],
  ["journal entries", `SELECT COUNT(*) n FROM journal_entry WHERE deleted_at IS NULL`, 7],
  ["journal links", `SELECT COUNT(*) n FROM journal_link`, 15],
  ["journal attachments", `SELECT COUNT(*) n FROM journal_attachment`, 3],
  ["profile (unlisted)", `SELECT COUNT(*) n FROM profile WHERE visibility = 'unlisted'`, 1],
  ["profile items", `SELECT COUNT(*) n FROM profile_item`, 10],
  ["active profile links", `SELECT COUNT(*) n FROM profile_link WHERE revoked_at IS NULL`, 1],
  ["revoked profile links", `SELECT COUNT(*) n FROM profile_link WHERE revoked_at IS NOT NULL`, 1],
  ["bridge changes", `SELECT COUNT(*) n FROM bridge_change`, 8],
  ["unresolved sync conflicts", `SELECT COUNT(*) n FROM sync_receipt WHERE status = 'conflict' AND resolved_at IS NULL`, 1],
  ["rejected offline captures", `SELECT COUNT(*) n FROM sync_receipt WHERE status = 'rejected'`, 1],
  ["health dismissals", `SELECT COUNT(*) n FROM health_dismissal`, 2],
  ["orphaned boss ratings kept", `SELECT COUNT(*) n FROM subject_rating r WHERE r.subject = 'game_item' AND NOT EXISTS (SELECT 1 FROM game_item g WHERE g.id = r.subject_id)`, 1],
  ["Sprint 04 moments still present", `SELECT COUNT(*) n FROM moment`, 5],
  ["Sprint 04 Hall of Fame still present", `SELECT COUNT(*) n FROM hall_of_fame`, 3],
];
const found: string[] = [];
for (const [label, sql, min] of expect) {
  const n = (db.prepare(sql).get() as { n: number }).n;
  found.push(`${label}: ${Math.abs(n)}`);
  if (n < min) fail.push(`${label}: ${Math.abs(n)} (expected ${min < 0 ? 0 : `at least ${min}`})`);
}
db.close();
console.log(`${file}: schema v${version}, ${summary}\n  ${found.join("\n  ")}`);
if (fail.length) {
  console.error(`FAILED:\n  ${fail.join("\n  ")}`);
  process.exit(1);
}
console.log("OK");
