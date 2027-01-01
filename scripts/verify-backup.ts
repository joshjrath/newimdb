// Restore a full backup into a NEW folder and verify it, without touching any live data.
//   node scripts/verify-backup.ts <backup.tar> [--into <empty folder>] [--against inventory.json]
// Checks: archive checksums, SQLite integrity and foreign keys, every personal fingerprint
// against the inventory taken at backup time (and optionally a separate production
// inventory), and that every uploaded image the library uses is present and readable.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { buildInventory, compareInventories, type Inventory } from "../src/lib/backup/inventory.ts";
import { checkDatabase, extractTar, sha256File } from "../src/lib/backup/archive.ts";

const args = process.argv.slice(2);
const opt = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const tar = args.find((a, i) => !a.startsWith("--") && !args[i - 1]?.startsWith("--"));
if (!tar || !fs.existsSync(tar)) {
  console.error("Usage: node scripts/verify-backup.ts <backup.tar> [--into <empty folder>] [--against inventory.json]");
  process.exit(2);
}
const into = opt("--into") ? path.resolve(opt("--into")!) : fs.mkdtempSync(path.join(os.tmpdir(), "watch-restore-"));
fs.mkdirSync(into, { recursive: true, mode: 0o700 });
if (fs.readdirSync(into).length) {
  console.error(`${into} is not empty. Restore checks only ever use a new, empty folder.`);
  process.exit(2);
}
let failed = 0;
const pass = (ok: boolean, msg: string) => { console.log(`${ok ? "PASS" : "FAIL"}  ${msg}`); if (!ok) failed++; };

console.log(`Archive:   ${path.resolve(tar)}\nSHA-256:   ${sha256File(tar)}\nRestoring into: ${into}\n`);
const names = extractTar(tar, into);
pass(names.includes("watch.db") && names.includes("MANIFEST.sha256") && names.includes("inventory.json"), `archive extracted (${names.length} files)`);

// 1. Checksums
const manifest = fs.readFileSync(path.join(into, "MANIFEST.sha256"), "utf8").trim().split("\n").map((l) => { const m = l.match(/^([0-9a-f]{64}) {2}(.+)$/); return m ? { sum: m[1], name: m[2] } : null; });
const bad = manifest.filter((m) => !m || !fs.existsSync(path.join(into, m.name)) || sha256File(path.join(into, m.name)) !== m.sum);
pass(manifest.length > 0 && bad.length === 0, `every file matches MANIFEST.sha256 (${manifest.length} checked${bad.length ? `, ${bad.length} bad` : ""})`);

// 2. Database opens; integrity and foreign keys
const db = new Database(path.join(into, "watch.db"), { readonly: true, fileMustExist: true });
const checks = checkDatabase(db);
pass(checks.integrity.length === 1 && checks.integrity[0] === "ok", `PRAGMA integrity_check: ${checks.integrity.slice(0, 3).join("; ")}`);
pass(checks.foreignKeyViolations === 0, `PRAGMA foreign_key_check: ${checks.foreignKeyViolations} violations`);
const restored = buildInventory(db, { bytes: fs.statSync(path.join(into, "watch.db")).size, uploadsDir: path.join(into, "uploads") });
db.close();

// 3. Fingerprints against the inventory taken at backup time
const atBackup = JSON.parse(fs.readFileSync(path.join(into, "inventory.json"), "utf8")) as Inventory;
const d = compareInventories(atBackup, restored);
pass(d.personalIdentical, `personal records identical to backup-time inventory (${Object.keys(atBackup.personal).length} kinds, ${Object.keys(atBackup.perTitle).length} titles)`);
pass(d.tables.length === 0, `every table byte-identical (${Object.keys(atBackup.tables).length} tables)`);
for (const p of d.personal) console.log(`      ${p.domain}: ${p.before} -> ${p.after}`);

const against = opt("--against");
if (against) {
  const raw = JSON.parse(fs.readFileSync(against, "utf8"));
  const prod = (raw.inventory ?? raw) as Inventory;
  const pd = compareInventories(prod, restored);
  pass(pd.personalIdentical, `personal records identical to ${against}`);
  for (const p of pd.personal) console.log(`      ${p.domain}: ${p.before} -> ${p.after}`);
  if (pd.titlesMissing.length || pd.titlesChanged.length || pd.titlesAdded.length)
    console.log(`      titles missing ${pd.titlesMissing.length}, changed ${pd.titlesChanged.length}, added ${pd.titlesAdded.length} (records made after the backup show up here)`);
}

// 4. Uploaded images
const sniff = (b: Buffer) =>
  (b[0] === 0xff && b[1] === 0xd8) || b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ||
  (b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP") || b.toString("ascii", 0, 3) === "GIF" || b.toString("ascii", 4, 8) === "ftyp";
const missing = restored.uploads.referenced.filter((f) => { const p = path.join(into, "uploads", f); return !fs.existsSync(p) || !sniff(fs.readFileSync(p).subarray(0, 16)); });
pass(missing.length === 0, `uploaded images used by the library present and readable (${restored.uploads.referenced.length} referenced${missing.length ? `, missing: ${missing.join(", ")}` : ""})`);
if (atBackup.uploads.checksums) {
  const changed = d.uploads.checksumChanged;
  const alreadyMissing = atBackup.uploads.missing ?? [];
  pass(changed.length === 0 && d.uploads.missingAfter.length === 0, `uploaded files identical to backup time by SHA-256 (${Object.keys(atBackup.uploads.checksums).length} checked${changed.length ? `, changed: ${changed.join(", ")}` : ""}${d.uploads.missingAfter.length ? `, missing: ${d.uploads.missingAfter.join(", ")}` : ""})`);
  if (alreadyMissing.length) console.log(`      NOTE: ${alreadyMissing.length} referenced file(s) were already missing when the backup was taken: ${alreadyMissing.join(", ")}`);
}

console.log(`\nSummary: ${JSON.stringify(restored.summary.titlesByType)}; ${restored.summary.episodesWatched} episodes watched, ${restored.summary.episodesRated} rated; ${restored.summary.watchHistoryEntries} rewatches; ${restored.summary.listMemberships} list memberships`);
console.log(failed ? `\n${failed} CHECK(S) FAILED` : "\nALL CHECKS PASSED");
console.log(`Restored copy left at ${into} (run the app on it with DATA_DIR=${into}).`);
process.exit(failed ? 1 : 0);
