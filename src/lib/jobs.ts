import { getDb, nowIso } from "./db";
import { dataFreezeActive } from "./freeze";

/**
 * Background jobs, each with its own on/off switch (Settings → System) and a status line.
 *
 * Every job has a class (Sprint 04):
 *  - "metadata":    refreshes provider data shown on titles (posters, ratings, episode lists).
 *  - "notify":      safe, opt-in: only adds rows to your own in-app inbox, never edits records.
 *                   It needs you to turn notifications on, and it does NOT need (or enable) any
 *                   maintenance automation.
 *  - "maintenance": can merge, delete or rewrite personal records (`destructive`). While the
 *                   data freeze is on (the default) these never run, whatever their switch says.
 *
 * Kill switches, strongest first: BACKGROUND_JOBS=off stops every scheduled job; DATA_FREEZE
 * (on by default) stops maintenance, and the notification job too unless you explicitly allow
 * inbox-only notifications during the freeze; each job's own switch.
 */
import { JOB_CLASS_LABEL, type JobClass } from "./jobClasses";
export { JOB_CLASS_LABEL, type JobClass };
export interface JobDef {
  key: string;
  label: string;
  /** What it changes, in plain words. */
  touches: string;
  destructive: boolean;
  jobClass: JobClass;
  /** Needs an external service to do anything. */
  provider?: string;
}

export const JOBS: JobDef[] = [
  { key: "episodes", label: "New episodes", touches: "Adds newly announced episodes and refreshes episode titles and air dates.", jobClass: "metadata", destructive: false, provider: "TVmaze / TMDB" },
  { key: "posters", label: "Posters", touches: "Finds posters for titles that have none.", jobClass: "metadata", destructive: false, provider: "TMDB" },
  { key: "imdb", label: "IMDb ratings", touches: "Refreshes the IMDb rating shown on each title.", jobClass: "metadata", destructive: false, provider: "IMDb datasets" },
  { key: "keywords", label: "Keyword genres", touches: "Fetches keywords used by genre filters such as Superhero.", jobClass: "metadata", destructive: false, provider: "TMDB" },
  { key: "recommendations", label: "Recommendations", touches: "Rebuilds your Recommended picks daily.", jobClass: "metadata", destructive: false, provider: "TMDB" },
  { key: "catalog", label: "Anime catalogue", touches: "Refreshes the local AniList catalogue behind Discover weekly.", jobClass: "metadata", destructive: false, provider: "AniList" },
  { key: "duplicates", label: "Duplicate merging", touches: "Merges titles that share an IMDb/TMDB id or Letterboxd link (name-only matches are never merged automatically).", jobClass: "maintenance", destructive: true },
  { key: "franchise", label: "Anime franchise grouping", touches: "Folds anime films, OVAs and extra seasons into their series.", jobClass: "maintenance", destructive: true },
  { key: "cleanup", label: "Episode clean-up", touches: "Removes untouched placeholder seasons and leftover episodes (never ones you've marked).", jobClass: "maintenance", destructive: true },
  { key: "status", label: "Automatic status", touches: "Sets Watching/Completed/On hold/Dropped from your progress (never over a status you picked).", jobClass: "maintenance", destructive: true },
  { key: "category", label: "Category moves", touches: "Moves anime filed under TV Shows or Movies to Anime.", jobClass: "maintenance", destructive: true, provider: "AniList" },
  { key: "notifications", label: "Notifications & briefing", touches: "Adds reminders and your briefing to the in-app inbox, only if you've turned notifications on. Writes nothing while the data freeze is on or during quiet hours; never sends email, SMS or push.", jobClass: "notify", destructive: false },
  { key: "filler", label: "Filler marking", touches: "Marks filler episodes from animefillerlist.com.", jobClass: "maintenance", destructive: true, provider: "animefillerlist.com" },
];

const byKey = new Map(JOBS.map((j) => [j.key, j]));

/** Your switch for a job (default on), without the freeze. */
export function jobSwitch(key: string, db = getDb()): boolean {
  try {
    const r = db.prepare(`SELECT enabled FROM job_setting WHERE key = ?`).get(key) as { enabled: number } | undefined;
    return r ? r.enabled === 1 : true;
  } catch {
    return true; // table not there yet (very old database mid-upgrade)
  }
}

/** May this job run now? Destructive jobs never run while the freeze is on. */
export function jobAllowed(key: string, db = getDb()): boolean {
  const def = byKey.get(key);
  if (!def) return false;
  if (def.destructive && dataFreezeActive()) return false;
  if (envOff(key)) return false;
  return jobSwitch(key, db);
}

/**
 * Everything currently stopping a job from running on its schedule, in plain words (empty = it
 * runs). `extra` lets a caller add its own conditions (e.g. notifications turned off).
 */
export function jobBlockers(key: string, db = getDb(), extra: string[] = []): string[] {
  const def = byKey.get(key);
  if (!def) return ["Unknown job."];
  const out: string[] = [];
  if (backgroundJobsOff()) out.push("BACKGROUND_JOBS=off on the server stops every scheduled job.");
  if (def.destructive && dataFreezeActive()) out.push("The data freeze is on (DATA_FREEZE): maintenance that edits records is paused.");
  if (def.jobClass === "notify" && dataFreezeActive() && !notifyDuringFreeze(db)) out.push("The data freeze is on: inbox notifications are paused unless you allow them during the freeze (Settings → Notifications).");
  if (envOff(key)) out.push("EPISODE_SYNC=off on the server.");
  if (!jobSwitch(key, db)) out.push("Its switch is off.");
  return [...out, ...extra];
}

/** You allowed inbox-only notifications while the data freeze is on (app_setting notify.duringFreeze). */
export function notifyDuringFreeze(db = getDb()): boolean {
  try {
    const r = db.prepare(`SELECT value FROM app_setting WHERE key = 'notify.duringFreeze'`).get() as { value: string } | undefined;
    return r ? JSON.parse(r.value) === true : false;
  } catch {
    return false;
  }
}

export function setJobSwitch(key: string, enabled: boolean, db = getDb()) {
  if (!byKey.has(key)) throw new Error(`Unknown job ${key}.`);
  db.prepare(`INSERT INTO job_setting (key, enabled, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at`).run(key, enabled ? 1 : 0, nowIso());
}

// ---- environment switches -------------------------------------------------------------
// BACKGROUND_JOBS=off stops the whole background schedule. EPISODE_SYNC=off now stops only
// the new-episode check (it used to stop everything; see docs/recovery/RECOVERY.md §10).
export const backgroundJobsOff = () => (process.env.BACKGROUND_JOBS ?? "").trim().toLowerCase() === "off";
const envOff = (key: string) => key === "episodes" && (process.env.EPISODE_SYNC ?? "").trim().toLowerCase() === "off";

// ---- status (persisted in job_run, so it survives restarts) ----------------------------

export type JobOutcome = "running" | "ok" | "nothing_to_do" | "failed" | "stalled";

interface RunState {
  lastStart: string | null;
  lastEnd: string | null;
  lastOk: string | null;
  lastError: string | null;
  outcome: JobOutcome | null;
  runs: number;
  failures: number;
}
const g = globalThis as unknown as { __jobStatus?: Map<string, RunState>; __jobSteps?: Map<string, () => unknown>; __jobRunning?: Set<string> };
const status = () => (g.__jobStatus ??= new Map());
const running = () => (g.__jobRunning ??= new Set());
const steps = () => (g.__jobSteps ??= new Map());
const blankState = (): RunState => ({ lastStart: null, lastEnd: null, lastOk: null, lastError: null, outcome: null, runs: 0, failures: 0 });

function st(key: string, db = getDb()): RunState {
  let s = status().get(key);
  if (!s) {
    s = blankState();
    try {
      const r = db.prepare(`SELECT * FROM job_run WHERE key = ?`).get(key) as Record<string, unknown> | undefined;
      if (r) s = { lastStart: r.last_start as string, lastEnd: r.last_end as string, lastOk: r.last_ok as string, lastError: r.last_error as string, outcome: r.outcome as JobOutcome, runs: Number(r.runs), failures: Number(r.failures) };
      // A run that was in progress when the server stopped didn't finish.
      if (s.outcome === "running") s.outcome = "stalled";
    } catch {}
    status().set(key, s);
  }
  return s;
}
function persist(key: string, s: RunState) {
  try {
    getDb()
      .prepare(
        `INSERT INTO job_run (key, last_start, last_end, last_ok, last_error, outcome, runs, failures) VALUES (?,?,?,?,?,?,?,?)
         ON CONFLICT(key) DO UPDATE SET last_start = excluded.last_start, last_end = excluded.last_end, last_ok = excluded.last_ok, last_error = excluded.last_error, outcome = excluded.outcome, runs = excluded.runs, failures = excluded.failures`,
      )
      .run(key, s.lastStart, s.lastEnd, s.lastOk, s.lastError, s.outcome, s.runs, s.failures);
  } catch {}
}

/** Register what a job does, so it can be retried on demand ("Run now"). */
export function registerJobStep(key: string, fn: () => unknown) {
  steps().set(key, fn);
}

/** A background job object that reports its own state (posters, keywords). */
type Tracked = { state?: string; error?: string; failed?: number };
const isTracked = (r: unknown): r is Tracked => Boolean(r && typeof r === "object" && typeof (r as Tracked).state === "string");

/** Resolve when a self-reporting job object leaves "running" (checked every 2 s, gives up after 6 h). */
function settle(job: Tracked): Promise<Tracked> {
  return new Promise((resolve) => {
    const started = Date.now();
    const t = setInterval(() => {
      if (job.state !== "running" || Date.now() - started > 6 * 3600_000) {
        clearInterval(t);
        resolve(job);
      }
    }, 2000);
    t.unref?.();
  });
}

/**
 * Run one job step if it's allowed, recording what really happened. A step that launches
 * work in the background is "running" until that work settles; only then is it "ok" or
 * "failed" (no more reporting success the moment it was launched). A step with nothing to
 * do says so. A failing job never stops the others, and one job never runs twice at once.
 */
export function runJob(key: string, fn?: () => unknown, opts: { force?: boolean } = {}): JobOutcome | "not_allowed" | "busy" {
  if (!jobAllowed(key) && !(opts.force && jobRunnableNow(key))) return "not_allowed";
  const step = fn ?? steps().get(key);
  if (!step) return "not_allowed";
  if (running().has(key)) return "busy";
  const s = st(key);
  s.lastStart = nowIso();
  s.runs++;
  s.outcome = "running";
  running().add(key);
  persist(key, s);
  const finish = (outcome: JobOutcome, err?: unknown) => {
    running().delete(key);
    s.lastEnd = nowIso();
    s.outcome = outcome;
    if (outcome === "failed") {
      s.failures++;
      s.lastError = `${nowIso()}: ${String((err as Error)?.message ?? err).slice(0, 300)}`;
      console.error(`[job:${key}] failed:`, err);
    } else s.lastOk = s.lastEnd;
    persist(key, s);
  };
  try {
    const r = step();
    if (r && typeof (r as Promise<unknown>).then === "function") {
      (r as Promise<unknown>).then((v) => finish(v == null || v === false || v === 0 ? "nothing_to_do" : "ok"), (e) => finish("failed", e));
      return "running";
    }
    if (isTracked(r)) {
      if (r.state !== "running") finish(r.state === "error" ? "failed" : "ok", r.error);
      else void settle(r).then((j) => finish(j.state === "error" ? "failed" : j.state === "running" ? "stalled" : "ok", j.error));
      return s.outcome ?? "running";
    }
    finish(r == null || r === false ? "nothing_to_do" : "ok");
  } catch (e) {
    finish("failed", e);
  }
  return s.outcome ?? "ok";
}

/** Allowed to run on demand? Same rules as the schedule, minus your off switch. */
function jobRunnableNow(key: string) {
  const def = byKey.get(key);
  if (!def || envOff(key)) return false;
  return !(def.destructive && dataFreezeActive());
}

export interface JobView extends JobDef, RunState {
  /** Plain reasons it won't run on schedule right now (empty = runs). */
  blockedBy: string[];
  enabled: boolean;
  allowed: boolean;
  frozen: boolean;
  envDisabled: boolean;
  canRunNow: boolean;
}

export function listJobs(db = getDb()): JobView[] {
  const frozen = dataFreezeActive();
  return JOBS.map((j) => {
    const s = st(j.key, db);
    // Running for over two hours without settling: show it as stalled, so a retry is offered.
    const outcome = s.outcome === "running" && s.lastStart && Date.now() - Date.parse(s.lastStart) > 2 * 3600_000 ? "stalled" : s.outcome;
    return { ...j, ...s, outcome, blockedBy: jobBlockers(j.key, db), enabled: jobSwitch(j.key, db), allowed: jobAllowed(j.key, db), frozen: j.destructive && frozen, envDisabled: envOff(j.key) || backgroundJobsOff(), canRunNow: jobRunnableNow(j.key) && steps().has(j.key) && !running().has(j.key) };
  });
}
