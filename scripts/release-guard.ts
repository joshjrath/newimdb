// Runs before the app starts on every deployment (npm start). See src/lib/backup/guard/release.ts.
// Exit 0: start the app. Exit 1: deployment blocked; the library is left as it is and you are notified.
import path from "node:path";
import { dataDir } from "../src/lib/db.ts";
import { announceBlocked, releaseGuard } from "../src/lib/backup/guard/release.ts";

const data = dataDir();
const dbFile = process.env.DATABASE_FILE || path.join(data, "watch.db");
const commit = process.env.RAILWAY_GIT_COMMIT_SHA || null;
const t0 = Date.now();
console.log(`[release-guard] checking ${commit ? commit.slice(0, 7) : "this version"} before starting`);
const r = await releaseGuard({ dbFile, data, commit, override: process.env.RELEASE_GUARD === "skip" });
console.log(`[release-guard] ${r.ok ? "OK" : "BLOCKED"} (${r.action}, ${((Date.now() - t0) / 1000).toFixed(1)} s): ${r.detail}`);
if (!r.ok) {
  await announceBlocked(dbFile, r.detail);
  console.error("[release-guard] The app was not started. No data was deleted, changed or restored over.");
  process.exit(1);
}
