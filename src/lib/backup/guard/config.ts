import path from "node:path";
import { dataDir } from "../../db.ts";
import { storedToken } from "./token.ts";

/**
 * Automatic backups (the "backup guard"). Everything here only reads the library: a backup is a copy,
 * a verification opens a copy, a restore test restores a copy into a temporary folder. Nothing in it
 * edits, merges or deletes a record. It only ever deletes its own older backups, and only by the
 * retention rules below, never the newest verified one.
 */

/** Where verified backups live: a folder of their own on the data volume (never `backups/` or `preserved/`). */
export const guardDir = () => path.join(dataDir(), "verified-backups");
export const statusFile = () => path.join(guardDir(), "status.json");

export type BackupKind = "daily" | "weekly" | "monthly" | "predeploy" | "manual";
export const KINDS: BackupKind[] = ["daily", "weekly", "monthly", "predeploy", "manual"];

/** How many of each kind are kept (newest first). Each is about 5 MB compressed today. */
export const RETENTION: Record<BackupKind, number> = { daily: 7, weekly: 5, monthly: 12, predeploy: 10, manual: 10 };
/** Off-site copies (weekly), newest first; the newest copy made in each month is also kept for 12 months. */
export const OFFSITE_RETENTION = { weekly: 8, monthly: 12 };
/**
 * Off-site storage limits. Copies are release files, not commits: deleting one really frees its space,
 * and Git history only ever holds the repository's README. So retention can keep storage bounded,
 * as long as nothing large is committed to the repository (Git keeps committed files in its history
 * forever, where retention can't reach them). That is checked on every upload.
 */
export const OFFSITE_LIMITS = {
  /** All off-site copies together; the oldest are removed beyond this (never the newest). */
  maxTotalBytes: 1024 * 1024 * 1024,
  /** GitHub refuses release files of 2 GiB or more; stay clear of it. */
  maxFileBytes: 1900 * 1024 * 1024,
  /** The repository's Git history (README only) should stay tiny; more means something was committed. */
  maxGitHistoryBytes: 50 * 1024 * 1024,
};

const HOUR = 3_600_000;
export const SCHEDULE = {
  /** A verified daily backup when the last one is older than this. */
  dailyEveryMs: 24 * HOUR,
  weeklyEveryMs: 7 * 24 * HOUR,
  /** An isolated restore test of the newest backup. */
  restoreTestEveryMs: 7 * 24 * HOUR,
  offsiteEveryMs: 7 * 24 * HOUR,
  /** How often the scheduler looks. */
  tickMs: 15 * 60_000,
  /** First look after the server starts (lets the app finish starting). */
  firstTickMs: 2 * 60_000,
};

/** When things need your attention. */
export const THRESHOLDS = {
  backupStaleMs: 36 * HOUR,
  restoreTestStaleMs: 9 * 24 * HOUR,
  offsiteStaleMs: 9 * 24 * HOUR,
  /** Volume use above this fraction is flagged. */
  diskWarnFraction: 0.8,
};

/** Railway's own scheduled snapshots of the whole volume (managed by Railway, listed on the dashboard). */
export const RAILWAY_SCHEDULES = [
  { kind: "Daily", kept: "6 days (runs 21:57 UTC)" },
  { kind: "Weekly", kept: "27 days (Saturdays 15:52 UTC)" },
  { kind: "Monthly", kept: "89 days (1st of the month, 18:00 UTC)" },
];

export interface OffsiteConfig {
  repo: string;
  token: string;
  publicKeyPem: string;
}

/** Off-site copies need a private GitHub repository, a token for it, and the public encryption key. */
export function offsiteConfig(): OffsiteConfig | { missing: string[] } {
  const repo = process.env.BACKUP_GITHUB_REPO?.trim() ?? "";
  const token = process.env.BACKUP_GITHUB_TOKEN?.trim() || storedToken();
  const publicKeyPem = (process.env.BACKUP_PUBLIC_KEY ?? "").replace(/\\n/g, "\n").trim();
  const missing = [
    !/^[\w.-]+\/[\w.-]+$/.test(repo) && "BACKUP_GITHUB_REPO",
    !token && "BACKUP_GITHUB_TOKEN",
    !publicKeyPem.includes("BEGIN PUBLIC KEY") && "BACKUP_PUBLIC_KEY",
  ].filter(Boolean) as string[];
  return missing.length ? { missing } : { repo, token, publicKeyPem };
}

export const backgroundJobsOff = () => (process.env.BACKGROUND_JOBS ?? "").toLowerCase() === "off";
