import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { DuplicatesPanel } from "@/components/studio/DuplicatesPanel";
import { MergeHistory } from "@/components/studio/MergeHistory";
import { JobsPanel } from "@/components/studio/JobsPanel";
import { SessionsPanel } from "@/components/studio/SessionsPanel";
import { listMergeLog } from "@/lib/repo/safeMerge";
import { listJobs } from "@/lib/jobs";
import { ensureJobSteps } from "@/lib/episodes/sync";
import { dataFreezeActive } from "@/lib/freeze";

export const metadata = { title: "Data health" };

/** Everything about the safety of your records: merges to review, duplicates, jobs and devices. */
export default async function HealthPage() {
  await requireOwnerPage("/studio/health");
  ensureJobSteps();
  return (
    <Shell active="health">
      <header className="page-head">
        <div>
          <h1>Data health</h1>
          <p className="sub">Merges to review, possible duplicates, background jobs and signed-in devices.</p>
        </div>
      </header>
      <div className="stack loose">
        <MergeHistory initial={listMergeLog()} />
        <DuplicatesPanel />
        <JobsPanel initial={{ freeze: dataFreezeActive(), jobs: listJobs() }} />
        <SessionsPanel />
      </div>
    </Shell>
  );
}
