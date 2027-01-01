// Read-only inventory of a database, optionally compared with an earlier one.
//   node scripts/inventory.ts <watch.db> [--out inventory.json] [--compare before.json]
// Exits 1 when --compare finds any personal record that differs.
import fs from "node:fs";
import Database from "better-sqlite3";
import { buildInventory, compareInventories, type Inventory } from "../src/lib/backup/inventory.ts";
import { checkDatabase } from "../src/lib/backup/archive.ts";

const args = process.argv.slice(2);
const opt = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const file = args.find((a, i) => !a.startsWith("--") && !args[i - 1]?.startsWith("--"));
if (!file || !fs.existsSync(file)) {
  console.error("Usage: node scripts/inventory.ts <watch.db> [--out inventory.json] [--compare before.json]");
  process.exit(2);
}
const db = new Database(file, { readonly: true, fileMustExist: true });
const checks = checkDatabase(db);
const inv = buildInventory(db, { bytes: fs.statSync(file).size });
db.close();

const out = opt("--out");
if (out) fs.writeFileSync(out, JSON.stringify(inv, null, 2), { mode: 0o600 });
console.log(`Database: ${file} (schema v${inv.database.schemaVersion}, ${(inv.database.bytes / 1048576).toFixed(1)} MB)`);
console.log(`Integrity: ${checks.integrity.join("; ")}, foreign-key violations: ${checks.foreignKeyViolations}`);
console.log("Summary:", JSON.stringify(inv.summary, null, 2));
if (out) console.log(`Inventory written to ${out}`);

const cmp = opt("--compare");
if (cmp) {
  const raw = JSON.parse(fs.readFileSync(cmp, "utf8"));
  const before = (raw.inventory ?? raw) as Inventory; // accepts the /api/backup/inventory download too
  const d = compareInventories(before, inv);
  console.log(`\nCompared with ${cmp}:`);
  console.log(d.personalIdentical ? "  Personal records: IDENTICAL (every fingerprint matches)" : "  Personal records: DIFFERENT");
  for (const p of d.personal) console.log(`  - ${p.domain}: ${p.before ?? "absent"} -> ${p.after ?? "absent"} (fingerprint changed)`);
  if (d.titlesMissing.length) console.log(`  - titles missing: ${d.titlesMissing.length} (${d.titlesMissing.slice(0, 10).join(", ")}${d.titlesMissing.length > 10 ? ", ..." : ""})`);
  if (d.titlesChanged.length) console.log(`  - titles changed: ${d.titlesChanged.length} (${d.titlesChanged.slice(0, 10).map((u) => d.titleDomainsChanged[u] ? `${u} [${d.titleDomainsChanged[u].join(", ")}]` : u).join(", ")}${d.titlesChanged.length > 10 ? ", ..." : ""})`);
  for (const p of d.personalNew) console.log(`  + ${p.domain}: ${p.after} records (a kind of record the older schema couldn't hold; not a loss)`);
  if (d.titlesAdded.length) console.log(`  - titles added: ${d.titlesAdded.length}`);
  for (const t of d.tables) console.log(`  - table ${t.table}${t.volatile ? " (cache/log)" : ""}: ${t.before ?? "absent"} -> ${t.after ?? "absent"} rows, content changed`);
  if (!d.personalIdentical || !checks.ok) process.exit(1);
}
