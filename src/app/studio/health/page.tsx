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
import { HealthCenter } from "@/components/s5/data/HealthCenter";
import { HEALTH_LABEL, healthReport } from "@/lib/s5/health/checks";

export const metadata = { title: "Library health" };
export const dynamic = "force-dynamic";

/** Everything about the safety of your records: merges to review, duplicates, jobs and devices. */
export default async function HealthPage() {
  await requireOwnerPage("/studio/health");
  ensureJobSteps();
  return (
    <Shell active="health">
      <header className="page-head">
        <div>
          <h1>Library health</h1>
          <p className="sub">Recommendations for your library, merges to review, possible duplicates, background jobs and signed-in devices. Nothing is removed or changed without your approval.</p>
        </div>
      </header>
      <div className="stack loose">
        <HealthCenter initial={healthReport({ limit: 50 })} labels={HEALTH_LABEL} />
        <MergeHistory initial={listMergeLog()} />
        <div id="duplicates"><DuplicatesPanel /></div>
        <JobsPanel initial={{ freeze: dataFreezeActive(), jobs: listJobs() }} />
        <SessionsPanel />
      </div>
    </Shell>
  );
}
