import { z } from "zod";
import { ownerApi, readJson } from "@/lib/guard";
import { backupDashboard } from "@/lib/backup/guard/dashboard";
import { checkAndAnnounce, runBackup, runOffsite, runRestoreTest } from "@/lib/backup/guard/runner";

export const dynamic = "force-dynamic";

/** The Backups page: status, schedule, storage and the verified backups on the volume. */
export const GET = ownerApi(async () => backupDashboard());

const schema = z.object({ action: z.enum(["backup", "restore-test", "offsite"]) });

/** Run one step now (Back up now, Test a restore now, Send off-site now). Each only reads the library. */
export const POST = ownerApi(async (req) => {
  const { action } = await readJson(req, schema);
  let message: string;
  try {
    if (action === "backup") {
      const b = await runBackup("manual");
      message = `Verified backup taken (${(b.manifest.gzBytes / 1048576).toFixed(1)} MB).`;
    } else if (action === "restore-test") {
      const r = await runRestoreTest();
      message = r.ok ? "Restore test passed." : `Restore test failed: ${r.detail}`;
    } else {
      const r = await runOffsite();
      message = `Encrypted copy stored off-site and verified (${(r.bytes / 1048576).toFixed(1)} MB).`;
    }
  } catch (e) {
    message = `Didn't finish: ${(e as Error).message}`;
  }
  await checkAndAnnounce().catch(() => {});
  return { message, dashboard: backupDashboard() };
});
