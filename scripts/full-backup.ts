// Full backup from the command line (e.g. on the server: `railway ssh`, then this).
//   node scripts/full-backup.ts [--out <folder>] [--no-poster-cache]
// Opens the live database read-only and uses SQLite's online backup, so it is safe while
// the app runs. Writes specular-watch-full-<time>.tar to --out (default: the OS temp folder).
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { dataDir } from "../src/lib/db.ts";
import { createFullBackup } from "../src/lib/backup/archive.ts";

const args = process.argv.slice(2);
const outIdx = args.indexOf("--out");
const outDir = outIdx >= 0 ? path.resolve(args[outIdx + 1]) : undefined;
const dir = dataDir();
const file = process.env.DATABASE_FILE || path.join(dir, "watch.db");
if (!fs.existsSync(file)) {
  console.error(`No database at ${file}`);
  process.exit(1);
}
if (outDir) fs.mkdirSync(outDir, { recursive: true, mode: 0o700 });
const db = new Database(file, { readonly: true, fileMustExist: true });
const r = await createFullBackup(db, path.dirname(file), { outDir, includePosterCache: !args.includes("--no-poster-cache") });
db.close();
console.log(`Backup:    ${r.file}`);
console.log(`Created:   ${r.createdAt}`);
console.log(`Size:      ${(r.bytes / 1048576).toFixed(1)} MB, ${r.files} files`);
console.log(`SHA-256:   ${r.sha256}`);
console.log(`Integrity: ${r.checks.integrity.join("; ")}, foreign-key violations: ${r.checks.foreignKeyViolations}`);
console.log(`Titles:    ${JSON.stringify(r.inventory.summary.titlesByType)}`);
if (!r.checks.ok) process.exit(1);
