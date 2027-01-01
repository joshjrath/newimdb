import { z } from "zod";
import { HttpError, ownerApi, readJson } from "@/lib/guard";
import { listJobs, runJob, setJobSwitch } from "@/lib/jobs";
import { dataFreezeActive } from "@/lib/freeze";
import { ensureJobSteps } from "@/lib/episodes/sync";

/** Background jobs: switches, whether each may run, last run, outcome and last error. */
export const GET = ownerApi(async () => {
  ensureJobSteps();
  return { freeze: dataFreezeActive(), jobs: listJobs() };
});

const body = z.union([
  z.object({ key: z.string().max(40), enabled: z.boolean() }).strict(),
  z.object({ key: z.string().max(40), action: z.literal("run") }).strict(),
]);

/** Switch a job on/off, or run it now (a retry). Destructive jobs can't be run while frozen. */
export const POST = ownerApi(async (req) => {
  const b = await readJson(req, body);
  ensureJobSteps();
  let started: string | null = null;
  if ("enabled" in b) setJobSwitch(b.key, b.enabled);
  else {
    started = runJob(b.key, undefined, { force: true });
    if (started === "not_allowed") throw new HttpError(409, dataFreezeActive() ? "That job is frozen (or turned off on the server), so it can't run now." : "That job can't run now.");
    if (started === "busy") throw new HttpError(409, "That job is already running.");
  }
  return { freeze: dataFreezeActive(), jobs: listJobs(), started };
});
