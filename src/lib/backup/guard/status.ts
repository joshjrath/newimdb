import fs from "node:fs";
import path from "node:path";
import { statusFile } from "./config.ts";

/** The outcome of one step, kept in verified-backups/status.json (a file, so it never touches the library). */
export interface StepResult {
  at: string;
  ok: boolean;
  /** Plain-words summary (never any record values). */
  detail: string;
  file?: string;
  bytes?: number;
  sha256?: string;
}

export interface GuardStatus {
  lastBackup?: StepResult & { kind: string };
  lastSuccessfulBackup?: StepResult & { kind: string };
  lastRestoreTest?: StepResult;
  lastSuccessfulRestoreTest?: StepResult;
  lastOffsite?: StepResult;
  lastSuccessfulOffsite?: StepResult;
  /** Per kind: when the last backup of that kind succeeded (drives the schedule). */
  lastByKind?: Record<string, string>;
  /** The release guard's last decision for a deployment. */
  lastRelease?: { at: string; commit: string; ok: boolean; detail: string; migratedFrom?: number; migratedTo?: number; backup?: string };
  /** Problems already announced (key → date), so each is announced once a day. */
  alerted?: Record<string, string>;
  offsiteBytes?: number;
  offsiteCount?: number;
  /** The backup repository's Git history size at the last upload (should stay tiny). */
  offsiteGitBytes?: number;
}

export function readStatus(file = statusFile()): GuardStatus {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as GuardStatus;
  } catch {
    return {};
  }
}

/** Written atomically (temp file + rename), so a crash never leaves a half-written status. */
export function writeStatus(s: GuardStatus, file = statusFile()) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export function updateStatus(change: (s: GuardStatus) => void, file = statusFile()): GuardStatus {
  const s = readStatus(file);
  change(s);
  writeStatus(s, file);
  return s;
}
