import { z } from "zod";
import { ownerApi, readJson } from "@/lib/guard";
import { backupDashboard } from "@/lib/backup/guard/dashboard";
import { checkToken, forgetToken, saveToken } from "@/lib/backup/guard/token";
import { checkAndAnnounce, runBackup, runOffsite, runRestoreTest } from "@/lib/backup/guard/runner";

export const dynamic = "force-dynamic";

/** The Backups page: status, schedule, storage and the verified backups on the volume. */
export const GET = ownerApi(async () => backupDashboard());

const schema = z.union([
  z.object({ action: z.enum(["backup", "restore-test", "offsite", "disconnect-offsite"]) }),
  // The token goes straight to this server; it is checked, saved privately (never in a backup) and never echoed back.
  z.object({ action: z.literal("connect-offsite"), token: z.string().trim().min(20).max(300) }),
]);

/** Run one step now (Back up now, Test a restore now, Send off-site now). Each only reads the library. */
export const POST = ownerApi(async (req) => {
  const body = await readJson(req, schema);
  const { action } = body;
  let message: string;
  try {
    if (body.action === "connect-offsite") {
      const repo = process.env.BACKUP_GITHUB_REPO?.trim() ?? "";
      if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error("The backup repository (BACKUP_GITHUB_REPO) isn't set on the server.");
      if (process.env.BACKUP_GITHUB_TOKEN?.trim()) throw new Error("A token is already set as a Railway variable; it takes precedence. Remove it there first to use this one.");
      const check = await checkToken(body.token, repo);
      if (!check.ok) return { message: `Not saved: ${check.message}`, dashboard: backupDashboard() };
      saveToken(body.token);
      console.log("[backup] off-site token saved from Studio → Backups (checked: private repository, write access)");
      let r: Awaited<ReturnType<typeof runOffsite>>;
      try {
        r = await runOffsite();
      } catch (e) {
        return { message: `Token saved and checked, but the first upload didn't finish: ${(e as Error).message}. It retries by itself every hour.`, dashboard: backupDashboard() };
      }
      message = `Connected. ${check.message} First encrypted copy stored off-site and verified (${(r.bytes / 1048576).toFixed(1)} MB). Weekly copies now run by themselves.`;
    } else if (action === "disconnect-offsite") {
      forgetToken();
      message = "Saved token removed from the server. Off-site copies stop until a token is added again (revoke it on GitHub too).";
    } else if (action === "backup") {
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
