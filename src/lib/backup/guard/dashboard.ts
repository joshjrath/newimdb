import path from "node:path";
import { KINDS, OFFSITE_LIMITS, OFFSITE_RETENTION, RAILWAY_SCHEDULES, RETENTION, offsiteConfig, backgroundJobsOff } from "./config.ts";
import { keyFingerprint } from "./envelope.ts";
import { assess, diskUsage, upcoming, type Disk } from "./health.ts";
import { readStatus } from "./status.ts";
import { listBackups } from "./verified.ts";
import { guardBusy } from "./runner.ts";
import { tokenCreateUrl, tokenSource } from "./token.ts";

/** Everything the Backups page shows. Counts, dates and checksums only: no record values. */
export function backupDashboard(now = Date.now()) {
  const s = readStatus();
  let disk: Disk | null = null;
  try {
    disk = diskUsage();
  } catch {}
  const backups = listBackups().map((b) => ({
    name: path.basename(b.file),
    kind: b.manifest.kind,
    createdAt: b.manifest.createdAt,
    bytes: b.manifest.gzBytes,
    sha256: b.manifest.gzSha256,
    schema: b.manifest.schemaVersion,
    titles: b.manifest.titles,
    uploads: b.manifest.uploads.referenced,
    integrityOk: b.manifest.integrity.length === 1 && b.manifest.integrity[0] === "ok" && b.manifest.foreignKeyViolations === 0,
    commit: b.manifest.commit?.slice(0, 7) ?? null,
    promoted: Boolean(b.manifest.promotedFrom),
  }));
  const off = offsiteConfig();
  let fingerprint: string | null = null;
  if (!("missing" in off))
    try {
      fingerprint = keyFingerprint(off.publicKeyPem);
    } catch {
      fingerprint = "invalid key";
    }
  const tok = tokenSource();
  const repoName = process.env.BACKUP_GITHUB_REPO?.trim() || null;
  return {
    health: assess(s, disk, now),
    status: {
      lastBackup: s.lastBackup ?? null,
      lastSuccessfulBackup: s.lastSuccessfulBackup ?? null,
      lastRestoreTest: s.lastRestoreTest ?? null,
      lastSuccessfulRestoreTest: s.lastSuccessfulRestoreTest ?? null,
      lastOffsite: s.lastOffsite ?? null,
      lastSuccessfulOffsite: s.lastSuccessfulOffsite ?? null,
      lastRelease: s.lastRelease ?? null,
    },
    upcoming: upcoming(s, now),
    disk,
    backups,
    perKind: KINDS.map((k) => ({ kind: k, count: backups.filter((b) => b.kind === k).length, keep: RETENTION[k], bytes: backups.filter((b) => b.kind === k).reduce((n, b) => n + b.bytes, 0) })),
    offsite: "missing" in off
      ? { configured: false as const, missing: off.missing, retention: OFFSITE_RETENTION, repo: repoName, onlyTokenMissing: off.missing.length === 1 && off.missing[0] === "BACKUP_GITHUB_TOKEN", createUrl: repoName ? tokenCreateUrl(repoName) : null }
      : { configured: true as const, repo: off.repo, keyFingerprint: fingerprint, count: s.offsiteCount ?? null, bytes: s.offsiteBytes ?? null, gitBytes: s.offsiteGitBytes ?? null, token: tok, createUrl: tokenCreateUrl(off.repo), maxTotalBytes: OFFSITE_LIMITS.maxTotalBytes, retention: OFFSITE_RETENTION },
    railway: { schedules: RAILWAY_SCHEDULES, onRailway: Boolean(process.env.RAILWAY_ENVIRONMENT_ID || process.env.RAILWAY_VOLUME_MOUNT_PATH) },
    paused: backgroundJobsOff(),
    busy: guardBusy(),
  };
}
export type BackupDashboard = ReturnType<typeof backupDashboard>;
