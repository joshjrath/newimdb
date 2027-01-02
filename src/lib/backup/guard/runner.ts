import { backgroundJobsOff, offsiteConfig, SCHEDULE, type BackupKind } from "./config.ts";
import { announce } from "./alerts.ts";
import { assess, diskUsage } from "./health.ts";
import { sendOffsite } from "./offsite.ts";
import { readStatus, updateStatus } from "./status.ts";
import { createVerifiedBackup, listBackups, promoteBackup, pruneBackups, restoreTest, type VerifiedBackup } from "./verified.ts";

const mb = (n: number) => `${(n / 1048576).toFixed(1)} MB`;
const g = globalThis as unknown as { __backupGuardBusy?: boolean; __backupGuardTimer?: NodeJS.Timeout };

/** One step at a time, whoever asks (the schedule or the Back up now button). */
async function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  if (g.__backupGuardBusy) throw new Error("another backup step is already running");
  g.__backupGuardBusy = true;
  try {
    return await fn();
  } finally {
    g.__backupGuardBusy = false;
  }
}
export const guardBusy = () => Boolean(g.__backupGuardBusy);

const weeklyDue = (last: string | undefined, now: number) => !last || now - Date.parse(last) >= SCHEDULE.weeklyEveryMs - 60 * 60_000;
const monthlyDue = (last: string | undefined, now: Date) => !last || last.slice(0, 7) !== now.toISOString().slice(0, 7);

/**
 * Take a verified backup. A daily backup is also kept as this week's and this month's when those are
 * due. Older copies are pruned only after the new one is verified.
 */
export async function runBackup(kind: BackupKind, o: { now?: Date; commit?: string | null } = {}): Promise<VerifiedBackup> {
  return exclusive(async () => {
    const now = o.now ?? new Date();
    try {
      const b = await createVerifiedBackup(kind, { commit: o.commit });
      const s0 = readStatus();
      const kinds: BackupKind[] = [kind];
      if (kind === "daily" && weeklyDue(s0.lastByKind?.weekly, now.getTime())) kinds.push("weekly");
      if (kind === "daily" && monthlyDue(s0.lastByKind?.monthly, now)) kinds.push("monthly");
      for (const k of kinds.slice(1)) promoteBackup(b, k);
      const removed = pruneBackups();
      const step = { at: now.toISOString(), ok: true, kind, detail: `Verified ${kinds.join(" + ")} backup: integrity ok, ${b.manifest.titles} titles, ${b.manifest.uploads.referenced} uploaded files, ${mb(b.manifest.gzBytes)}${removed.length ? `; ${removed.length} older copies removed by retention` : ""}.`, file: b.file, bytes: b.manifest.gzBytes, sha256: b.manifest.gzSha256 };
      updateStatus((s) => {
        s.lastBackup = step;
        s.lastSuccessfulBackup = step;
        s.lastByKind ??= {};
        for (const k of kinds) s.lastByKind[k] = step.at;
      });
      return b;
    } catch (e) {
      const detail = (e as Error).message;
      updateStatus((s) => {
        s.lastBackup = { at: now.toISOString(), ok: false, kind, detail };
      });
      throw e;
    }
  });
}

/** Restore the newest verified backup into an isolated temporary folder and check it completely. */
export async function runRestoreTest(o: { now?: Date } = {}) {
  return exclusive(async () => {
    const now = (o.now ?? new Date()).toISOString();
    const newest = listBackups()[0];
    const r = newest ? await restoreTest(newest.file) : { ok: false, detail: "there is no verified backup to test yet", checks: [] };
    const step = { at: now, ok: r.ok, detail: r.detail, file: newest?.file };
    updateStatus((s) => {
      s.lastRestoreTest = step;
      if (r.ok) s.lastSuccessfulRestoreTest = step;
    });
    return r;
  });
}

/** Encrypt the newest verified backup and store it off-site, verified by downloading it again. */
export async function runOffsite(o: { now?: Date; fetchImpl?: typeof fetch } = {}) {
  return exclusive(async () => {
    const now = (o.now ?? new Date()).toISOString();
    const cfg = offsiteConfig();
    try {
      if ("missing" in cfg) throw new Error(`not set up (missing ${cfg.missing.join(", ")})`);
      const newest = listBackups()[0];
      if (!newest) throw new Error("there is no verified backup to send yet");
      const r = await sendOffsite(newest, cfg, o.fetchImpl);
      const step = { at: now, ok: true, detail: `Encrypted copy stored off-site and verified by downloading it again (${mb(r.bytes)}; ${r.count} copies kept, ${mb(r.totalBytes)}${r.removed ? `; ${r.removed} older removed by retention` : ""}).`, file: r.name, bytes: r.bytes, sha256: r.sha256 };
      updateStatus((s) => {
        s.lastOffsite = step;
        s.lastSuccessfulOffsite = step;
        s.offsiteBytes = r.totalBytes;
        s.offsiteCount = r.count;
        s.offsiteGitBytes = r.gitHistoryBytes;
      });
      return r;
    } catch (e) {
      updateStatus((s) => {
        s.lastOffsite = { at: now, ok: false, detail: (e as Error).message };
      });
      throw e;
    }
  });
}

/** Check health and announce anything that needs attention. */
export async function checkAndAnnounce() {
  let disk = null;
  try {
    disk = diskUsage();
  } catch {}
  const a = assess(readStatus(), disk);
  await announce(a.issues);
  return a;
}

/** One pass of the schedule: whatever is due, then the health check. Never throws. */
export async function tick(now = new Date()) {
  if (backgroundJobsOff() || guardBusy()) return;
  const s = readStatus();
  const due = (last: string | undefined, every: number) => !last || now.getTime() - Date.parse(last) >= every;
  const quiet = async (f: () => Promise<unknown>) => {
    try {
      await f();
    } catch (e) {
      console.error("[backup]", (e as Error).message);
    }
  };
  // after a failure, retry hourly rather than every pass
  const backoff = (last: { at: string; ok: boolean } | undefined) => Boolean(last && !last.ok && now.getTime() - Date.parse(last.at) < 60 * 60_000);
  if (due(s.lastByKind?.daily, SCHEDULE.dailyEveryMs) && !backoff(s.lastBackup)) await quiet(async () => {
    await runBackup("daily", { now });
    console.log(`[backup] ${readStatus().lastBackup?.detail}`);
  });
  const s1 = readStatus();
  if (due(s1.lastSuccessfulRestoreTest?.at, SCHEDULE.restoreTestEveryMs) && !backoff(s1.lastRestoreTest)) await quiet(async () => {
    const r = await runRestoreTest({ now });
    console[r.ok ? "log" : "error"](`[backup] restore test ${r.ok ? "passed" : "FAILED"}: ${r.detail}`);
  });
  const s2 = readStatus();
  if (!("missing" in offsiteConfig()) && due(s2.lastSuccessfulOffsite?.at, SCHEDULE.offsiteEveryMs) && !backoff(s2.lastOffsite)) await quiet(async () => {
    await runOffsite({ now });
    console.log(`[backup] off-site: ${readStatus().lastOffsite?.detail}`);
  });
  await quiet(async () => {
    const a = await checkAndAnnounce();
    if (a.issues.length) console.log(`[backup] health: ${a.level}: ${a.issues.map((i) => i.key).join(", ")}`);
  });
}

/** Start the schedule (once per server process). */
export function startBackupScheduler() {
  if (g.__backupGuardTimer || backgroundJobsOff()) return;
  const run = () => void tick().catch((e) => console.error("[backup]", e));
  const first = async () => {
    await tick().catch((e) => console.error("[backup]", e));
    const s = readStatus();
    const one = (label: string, x?: { at: string; ok: boolean }) => `${label} ${x ? `${x.ok ? "ok" : "FAILED"} ${x.at}` : "never"}`;
    console.log(`[backup] status: ${one("last backup", s.lastBackup)}; ${one("restore test", s.lastRestoreTest)}; ${one("off-site", s.lastOffsite)}; ${listBackups().length} verified copies on the volume`);
  };
  setTimeout(() => void first(), SCHEDULE.firstTickMs).unref?.();
  g.__backupGuardTimer = setInterval(run, SCHEDULE.tickMs);
  g.__backupGuardTimer.unref?.();
}
