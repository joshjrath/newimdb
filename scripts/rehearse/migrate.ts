// Migration rehearsal on an ISOLATED COPY (never a live library).
//   node scripts/rehearse/migrate.ts --in <source watch.db> --work <new folder> --out <report.txt>
//        [--code <checkout> ...]   (step through each version's code in order; this repo is always last)
//        [--label <text>] [--scratch <prefix to hide in the report>]
// Checks: the source is never modified (SHA-256 before/after); the copy passes integrity and
// foreign-key checks; a verified pre-migration snapshot was written and is row-for-row identical to
// the pre-migration copy; every table and column that existed before is row-by-row identical (same
// ids, same values, same soft-delete stamps) after; the inventory's personal fingerprints are
// identical; uploads are all present with unchanged checksums; reopening (re-running migrations) at
// the final version changes nothing at all. Exits 1 if any check fails.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { buildInventory, compareInventories } from "../../src/lib/backup/inventory.ts";
import { MIGRATIONS } from "../../src/lib/db.ts";
import { arg, args, checks, compareDumps, copySource, dump, Report, sourceDigest, tables, rowsOf } from "./lib.ts";
import { guardIsolation, isolatedEnv } from "./isolation.ts";

const src = arg("--in"), work = arg("--work"), out = arg("--out");
if (!src || !work || !out || !fs.existsSync(src)) { console.error("Usage: node scripts/rehearse/migrate.ts --in <watch.db> --work <new folder> --out <report.txt> [--code <checkout>]..."); process.exit(2); }
if (fs.existsSync(work) && fs.readdirSync(work).length) { console.error(`${work} is not empty: rehearsals only use a new folder.`); process.exit(2); }
const here = path.resolve(import.meta.dirname, "../..");
guardIsolation([src, work, ...args("--code")]);
const codes = [...args("--code"), here];
const r = new Report(arg("--scratch"));
const target = MIGRATIONS.length;
const file = path.join(path.resolve(work), "watch.db");

r.log(`Migration rehearsal: ${arg("--label") ?? path.basename(src)}`);
r.log(`Source:  ${path.resolve(src)}`);
const srcDigest = sourceDigest(src);
r.log(`Source SHA-256: ${srcDigest}`);
copySource(src, file);
const uploads = path.join(path.dirname(file), "uploads");
const upl = fs.existsSync(uploads) ? uploads : undefined;

let db = new Database(file, { readonly: true });
const before = dump(db);
const invBefore = buildInventory(db, { uploadsDir: upl });
const c0 = checks(db);
db.close();
r.log(`Copy:    ${file} (schema v${before.version}, ${invBefore.summary.titles} titles, ${Object.keys(before.tables).length} tables, ${Object.values(before.tables).reduce((n, t) => n + t.rows.size, 0)} rows, ${invBefore.uploads.referenced.length} uploads referenced)`);
r.check(c0.integrity === "ok" && c0.fk === 0, `source copy: integrity ${c0.integrity}, foreign-key violations ${c0.fk}`);
const codeName = (c: string) => (c === here ? "sprint05 (this checkout)" : path.basename(c).replace(/^wt-/, ""));
r.log(`Steps:   ${codes.map(codeName).join(" → ")}`);

const t0 = Date.now();
for (const c of codes) {
  const o = execFileSync(process.execPath, [path.join(here, "scripts/rehearse/open-with.ts"), c, file], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: isolatedEnv(path.dirname(file)) });
  r.log(`  ${codeName(c)}: ${o.trim().replace(/^opened with \S+: /, "")}`);
}
const ms = Date.now() - t0;

db = new Database(file, { readonly: true });
const after1 = dump(db);
r.check(after1.version === target, `schema after migration: v${after1.version} (expected v${target}), ${ms} ms`);
const c1 = checks(db);
r.check(c1.integrity === "ok" && c1.fk === 0, `migrated: integrity ${c1.integrity}, foreign-key violations ${c1.fk}`);
const cmp = compareDumps(before, db);
r.check(cmp.diffs.length === 0, `every pre-existing table row-by-row identical on its pre-existing columns (ids and values): ${cmp.same.length} tables, ${Object.values(before.tables).reduce((n, t) => n + t.rows.size, 0)} rows`);
for (const d of cmp.diffs) r.log(`      ${d.table}: before ${d.before}, after ${d.after}, missing ${d.missing}, added ${d.added}, changed ${d.changed}${d.sample.length ? `\n        ${d.sample.join("\n        ")}` : ""}`);
r.log(`      new tables (${cmp.newTables.length}): ${cmp.newTables.join(", ") || "none"}`);
r.log(`      new columns (${cmp.newColumns.length}): ${cmp.newColumns.join(", ") || "none"}`);
const invAfter = buildInventory(db, { uploadsDir: upl });
db.close();
const inv = compareInventories(invBefore, invAfter);
r.check(inv.personalIdentical, `personal fingerprints identical (${Object.keys(invBefore.personal).length} kinds before; ${inv.personal.length} differ)`);
for (const p of inv.personal) r.log(`      ${JSON.stringify(p)}`);
if (inv.personalNew?.length) r.log(`      kinds that only exist in the newer schema (empty or new): ${inv.personalNew.map((p) => (typeof p === "string" ? p : (p as { domain: string }).domain)).join(", ")}`);
r.check(inv.uploads.missingAfter.length === 0 && inv.uploads.checksumChanged.length === 0, `uploads: ${invAfter.uploads.referenced.length} referenced, ${inv.uploads.missingAfter.length} missing, ${inv.uploads.checksumChanged.length} changed`);
r.log(`      soft-deleted rows kept: ${Object.entries(before.tables).reduce((n, [t, v]) => n + (v.cols.includes("deleted_at") ? [...v.rows.values()].filter((x) => JSON.parse(x)[v.cols.indexOf("deleted_at")] != null).length : 0), 0)} (compared with every other value above)`);

// Pre-migration safety copies written by the app (verified when written; re-checked here).
const bdir = path.join(path.dirname(file), "backups");
const snaps = fs.existsSync(bdir) ? fs.readdirSync(bdir).filter((f) => f.includes("-auto-before-schema-")).sort() : [];
if (before.version < target) {
  r.check(snaps.length > 0, `pre-migration snapshots written: ${snaps.join(", ") || "none"}`);
  const first = snaps[0] ? new Database(path.join(bdir, snaps[0]), { readonly: true }) : null;
  if (first) {
    const s = checks(first);
    const sv = (first.prepare(`SELECT MAX(version) v FROM schema_version`).get() as { v: number }).v;
    let identical = sv === before.version && tables(first).join() === Object.keys(before.tables).join();
    if (identical) for (const [t, b] of Object.entries(before.tables)) { const a = rowsOf(first, t, b.cols); if (a.size !== b.rows.size || [...b.rows].some(([k, v]) => a.get(k) !== v)) { identical = false; break; } }
    first.close();
    r.check(s.integrity === "ok" && s.fk === 0 && identical, `first pre-migration snapshot is schema v${sv}, integrity ${s.integrity}, ${s.fk} FK violations, row-for-row identical to the pre-migration copy`);
  }
}

// Re-run: opening again at the final version must change nothing.
const o = execFileSync(process.execPath, [path.join(here, "scripts/rehearse/open-with.ts"), here, file], { encoding: "utf8", env: isolatedEnv(path.dirname(file)) });
db = new Database(file, { readonly: true });
const again = compareDumps(after1, db);
db.close();
r.check(again.diffs.length === 0 && again.newTables.length === 0 && again.newColumns.length === 0, `reopened and re-ran migrations (${o.trim()}): every table identical (${again.same.length} tables)`);
r.check(sourceDigest(src) === srcDigest, "source database unchanged (SHA-256 identical after the rehearsal)");
r.log(`Summary after: ${JSON.stringify({ titles: invAfter.summary.titles, types: invAfter.summary.titlesByType })}`);
r.save(out);
process.exit(r.failed ? 1 : 0);
