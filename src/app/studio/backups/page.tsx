import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { BackupsDashboard } from "@/components/studio/BackupsDashboard";
import { backupDashboard } from "@/lib/backup/guard/dashboard";

export const metadata = { title: "Backups" };
export const dynamic = "force-dynamic";

/** Automatic backups: last success, what's next, storage, verification and off-site status. */
export default async function BackupsPage() {
  await requireOwnerPage("/studio/backups");
  return (
    <Shell active="backups">
      <header className="page-head">
        <div>
          <h1>Backups</h1>
          <p className="sub">Verified backups every day, a restore test every week, an encrypted off-site copy every week, and a verified backup before every deployment. You&apos;re notified if any of it fails.</p>
        </div>
      </header>
      <BackupsDashboard initial={backupDashboard()} />
    </Shell>
  );
}
