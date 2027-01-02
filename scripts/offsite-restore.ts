// Decrypt and check an off-site backup, on your own computer. Never writes to a live library.
//   node scripts/offsite-restore.ts <backup.tar.gz.swbk> --key <backup-private-key.pem> --out <new empty folder>
// Produces <out>/backup.tar.gz (the verified backup exactly as it was on the server) and
// <out>/restored/ (watch.db, uploads/, inventory.json, RESTORE.txt), after checking:
// the encryption (authenticated), every file against the archive's checksums, the database's
// integrity and foreign keys, and every personal record against the inventory taken at backup time.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import zlib from "node:zlib";
import Database from "better-sqlite3";
import { checkDatabase, extractTar, sha256File } from "../src/lib/backup/archive.ts";
import { buildInventory, compareInventories, type Inventory } from "../src/lib/backup/inventory.ts";
import { decryptEnvelope } from "../src/lib/backup/guard/envelope.ts";

const args = process.argv.slice(2);
const opt = (n: string) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const file = args.find((a, i) => !a.startsWith("--") && !args[i - 1]?.startsWith("--"));
const keyFile = opt("--key");
const out = opt("--out");
if (!file || !keyFile || !out) {
  console.error("Usage: node scripts/offsite-restore.ts <backup.tar.gz.swbk> --key <backup-private-key.pem> --out <new empty folder>");
  process.exit(2);
}
if (fs.existsSync(out) && fs.readdirSync(out).length) {
  console.error(`${out} is not empty: choose a new folder (nothing is ever written over existing files).`);
  process.exit(2);
}
const fail = (why: string): never => { console.error(`FAILED: ${why}`); process.exit(1); };
fs.mkdirSync(out, { recursive: true, mode: 0o700 });

const { plain, header } = (() => {
  try { return decryptEnvelope(fs.readFileSync(file), fs.readFileSync(keyFile, "utf8")); }
  catch (e) { return fail(`couldn't decrypt (${(e as Error).message}); is this the right private key?`); }
})();
console.log(`Decrypted ${header.name} (taken ${header.createdAt}); authenticated, sha256 ${header.plaintextSha256}`);
const gz = path.join(out, "backup.tar.gz");
fs.writeFileSync(gz, plain, { mode: 0o600 });
const tar = path.join(out, "backup.tar");
await pipeline(fs.createReadStream(gz), zlib.createGunzip(), fs.createWriteStream(tar, { mode: 0o600 }));
const dir = path.join(out, "restored");
fs.mkdirSync(dir);
extractTar(tar, dir);
fs.rmSync(tar);
const lines = fs.readFileSync(path.join(dir, "MANIFEST.sha256"), "utf8").trim().split("\n");
for (const l of lines) {
  const sha = l.slice(0, 64), name = l.slice(66);
  if (!fs.existsSync(path.join(dir, name)) || sha256File(path.join(dir, name)) !== sha) fail(`${name} is missing or doesn't match its checksum`);
}
console.log(`All ${lines.length} files match the archive's checksums`);
const dbFile = path.join(dir, "watch.db");
const db = new Database(dbFile, { readonly: true, fileMustExist: true });
const c = checkDatabase(db);
if (!c.ok) fail(`database integrity: ${c.integrity.slice(0, 3).join("; ")}; foreign-key violations ${c.foreignKeyViolations}`);
console.log("Database: integrity ok, no foreign-key violations");
const saved = JSON.parse(fs.readFileSync(path.join(dir, "inventory.json"), "utf8")) as Inventory;
const d = compareInventories(saved, buildInventory(db, { bytes: fs.statSync(dbFile).size, uploadsDir: path.join(dir, "uploads") }));
db.close();
if (!d.personalIdentical || d.titlesChanged.length || d.titlesMissing.length || d.titlesAdded.length) fail("personal records differ from the inventory taken at backup time");
if (d.uploads.missingAfter.length || d.uploads.checksumChanged.length) fail("uploaded files missing or changed");
console.log(`Personal records: IDENTICAL to the backup's inventory (${Object.keys(saved.perTitle).length} titles, ${saved.uploads.referenced.length} uploaded files)`);
console.log(`\nVerified restore in ${dir}\nTo put it back into service, follow docs/recovery/AUTOMATIC_BACKUPS.md ("Restoring from an off-site copy").`);
void crypto;
