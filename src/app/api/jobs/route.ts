import { z } from "zod";
import { ownerApi, readJson } from "@/lib/guard";
import { listJobs, setJobSwitch } from "@/lib/jobs";
import { dataFreezeActive } from "@/lib/freeze";

/** Background jobs: switches, whether each may run, last run and last error. */
export const GET = ownerApi(async () => ({ freeze: dataFreezeActive(), jobs: listJobs() }));

export const POST = ownerApi(async (req) => {
  const { key, enabled } = await readJson(req, z.object({ key: z.string().max(40), enabled: z.boolean() }).strict());
  setJobSwitch(key, enabled);
  return { freeze: dataFreezeActive(), jobs: listJobs() };
});
