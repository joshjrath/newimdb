// Take a verified backup now and restore-test it (the same steps the schedule runs).
//   npm run backup:now            (on the server, or locally with DATA_DIR set)
import { runBackup, runRestoreTest } from "../src/lib/backup/guard/runner.ts";

const b = await runBackup("manual");
console.log(`Verified backup: ${b.file}\n  ${(b.manifest.gzBytes / 1048576).toFixed(1)} MB, sha256 ${b.manifest.gzSha256}\n  integrity ${b.manifest.integrity.join(", ")}, ${b.manifest.titles} titles`);
const t = await runRestoreTest();
console.log(`Restore test: ${t.ok ? "PASSED" : "FAILED"}: ${t.detail}`);
for (const c of t.checks) console.log(`  - ${c}`);
process.exit(t.ok ? 0 : 1);
