import fs from "node:fs";
import path from "node:path";
import { dataDir } from "../../db.ts";
import { guardDir, offsiteConfig, OFFSITE_LIMITS, SCHEDULE, THRESHOLDS, backgroundJobsOff } from "./config.ts";
import type { GuardStatus } from "./status.ts";

export type Level = "ok" | "attention" | "failing";
export interface Issue {
  key: string;
  level: Exclude<Level, "ok">;
  text: string;
}

export interface Disk {
  usedBytes: number;
  totalBytes: number;
  freeBytes: number;
  verifiedBytes: number;
}

export function diskUsage(): Disk {
  const d = dataDir();
  const s = fs.statfsSync(d);
  const total = Number(s.blocks) * Number(s.bsize);
  const free = Number(s.bavail) * Number(s.bsize);
  const walk = (p: string): number =>
    fs.existsSync(p) ? fs.readdirSync(p, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? walk(path.join(p, e.name)) : e.isFile() ? fs.statSync(path.join(p, e.name)).size : 0), 0) : 0;
  return { usedBytes: total - free, totalBytes: total, freeBytes: free, verifiedBytes: walk(guardDir()) };
}

const age = (iso: string | undefined, now: number) => (iso ? now - Date.parse(iso) : Infinity);

/** What needs attention, from the status file and the volume. */
export function assess(s: GuardStatus, disk: Disk | null, now = Date.now()): { level: Level; issues: Issue[] } {
  const issues: Issue[] = [];
  if (backgroundJobsOff()) issues.push({ key: "jobs-off", level: "attention", text: "Automatic backups are paused: BACKGROUND_JOBS=off on the server." });
  if (s.lastBackup && !s.lastBackup.ok) issues.push({ key: "backup-failed", level: "failing", text: `The last backup failed: ${s.lastBackup.detail}` });
  if (age(s.lastSuccessfulBackup?.at, now) > THRESHOLDS.backupStaleMs)
    issues.push({ key: "backup-stale", level: "failing", text: s.lastSuccessfulBackup ? "No verified backup in the last 36 hours." : "No verified backup has been made yet." });
  if (s.lastRestoreTest && !s.lastRestoreTest.ok) issues.push({ key: "restore-failed", level: "failing", text: `The last restore test failed: ${s.lastRestoreTest.detail}` });
  else if (s.lastSuccessfulBackup && age(s.lastSuccessfulRestoreTest?.at, now) > THRESHOLDS.restoreTestStaleMs) issues.push({ key: "restore-stale", level: "attention", text: "No successful restore test in the last 9 days." });
  const off = offsiteConfig();
  if ("missing" in off) issues.push({ key: "offsite-unconfigured", level: "attention", text: `Off-site copies aren't set up yet (missing ${off.missing.join(", ")}).` });
  else {
    if (s.lastOffsite && !s.lastOffsite.ok) issues.push({ key: "offsite-failed", level: "failing", text: `The last off-site copy failed: ${s.lastOffsite.detail}` });
    if (s.lastSuccessfulBackup && age(s.lastSuccessfulOffsite?.at, now) > THRESHOLDS.offsiteStaleMs) issues.push({ key: "offsite-stale", level: "attention", text: "No off-site copy in the last 9 days." });
    if ((s.offsiteGitBytes ?? 0) > OFFSITE_LIMITS.maxGitHistoryBytes)
      issues.push({ key: "offsite-git-history", level: "attention", text: `The backup repository's Git history is ${Math.round((s.offsiteGitBytes ?? 0) / 1048576)} MB. Backups are stored as release files, so something large was committed; Git keeps committed files forever and retention can't remove them.` });
  }
  if (s.lastRelease && !s.lastRelease.ok) issues.push({ key: "release-blocked", level: "failing", text: `A deployment was blocked: ${s.lastRelease.detail}` });
  if (disk && disk.totalBytes > 0 && disk.usedBytes / disk.totalBytes > THRESHOLDS.diskWarnFraction)
    issues.push({ key: "disk-full", level: "attention", text: `The data volume is ${Math.round((100 * disk.usedBytes) / disk.totalBytes)}% full.` });
  const level: Level = issues.some((i) => i.level === "failing") ? "failing" : issues.length ? "attention" : "ok";
  return { level, issues };
}

/** When each automatic step is next due (the scheduler checks every 15 minutes). */
export function upcoming(s: GuardStatus, now = Date.now()) {
  const next = (last: string | undefined, every: number) => new Date(last ? Math.max(now, Date.parse(last) + every) : now).toISOString();
  return {
    daily: next(s.lastByKind?.daily, SCHEDULE.dailyEveryMs),
    weekly: next(s.lastByKind?.weekly, SCHEDULE.weeklyEveryMs),
    monthly: s.lastByKind?.monthly ? new Date(Math.max(now, Date.UTC(new Date(s.lastByKind.monthly).getUTCFullYear(), new Date(s.lastByKind.monthly).getUTCMonth() + 1, 1))).toISOString() : new Date(now).toISOString(),
    restoreTest: next(s.lastSuccessfulRestoreTest?.at, SCHEDULE.restoreTestEveryMs),
    offsite: next(s.lastSuccessfulOffsite?.at, SCHEDULE.offsiteEveryMs),
  };
}
