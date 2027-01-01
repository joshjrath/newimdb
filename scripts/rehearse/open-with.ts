// Opens a database with one version of the app's code (which runs that version's migrations).
//   node scripts/rehearse/open-with.ts <code root> <watch.db>
// <code root> is a checkout of a sprint tag (git worktree) or this repository. Used by migrate.ts.
import path from "node:path";
import { pathToFileURL } from "node:url";

const [root, file] = process.argv.slice(2);
if (!root || !file) { console.error("Usage: node scripts/rehearse/open-with.ts <code root> <watch.db>"); process.exit(2); }
process.env.DATA_DIR = path.dirname(path.resolve(file));
process.env.DATABASE_FILE = path.resolve(file); // never whatever the caller had (the app prefers DATABASE_FILE)
const { openDatabase } = await import(pathToFileURL(path.join(path.resolve(root), "src/lib/db.ts")).href);
const db = openDatabase(file);
const v = (db.prepare(`SELECT MAX(version) v FROM schema_version`).get() as { v: number }).v;
db.close();
console.log(`opened with ${path.basename(path.resolve(root))}: schema v${v}`);
