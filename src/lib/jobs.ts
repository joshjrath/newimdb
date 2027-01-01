import { getDb, nowIso } from "./db";
import { dataFreezeActive } from "./freeze";

/**
 * Background jobs, each with its own on/off switch (Settings → System) and a status line.
 * Jobs that can merge, delete or rewrite personal records are `destructive`: while the data
 * freeze is on (the default) they never run, whatever their switch says.
 */
export interface JobDef {
  key: string;
  label: string;
  /** What it changes, in plain words. */
  touches: string;
  destructive: boolean;
  /** Needs an external service to do anything. */
  provider?: string;
}

export const JOBS: JobDef[] = [
  { key: "episodes", label: "New episodes", touches: "Adds newly announced episodes and refreshes episode titles and air dates.", destructive: false, provider: "TVmaze / TMDB" },
  { key: "posters", label: "Posters", touches: "Finds posters for titles that have none.", destructive: false, provider: "TMDB" },
  { key: "imdb", label: "IMDb ratings", touches: "Refreshes the IMDb rating shown on each title.", destructive: false, provider: "IMDb datasets" },
  { key: "keywords", label: "Keyword genres", touches: "Fetches keywords used by genre filters such as Superhero.", destructive: false, provider: "TMDB" },
  { key: "recommendations", label: "Recommendations", touches: "Rebuilds your Recommended picks daily.", destructive: false, provider: "TMDB" },
  { key: "catalog", label: "Anime catalogue", touches: "Refreshes the local AniList catalogue behind Discover weekly.", destructive: false, provider: "AniList" },
  { key: "duplicates", label: "Duplicate merging", touches: "Merges titles that share an IMDb/TMDB id or Letterboxd link (name-only matches are never merged automatically).", destructive: true },
  { key: "franchise", label: "Anime franchise grouping", touches: "Folds anime films, OVAs and extra seasons into their series.", destructive: true },
  { key: "cleanup", label: "Episode clean-up", touches: "Removes untouched placeholder seasons and leftover episodes (never ones you've marked).", destructive: true },
  { key: "status", label: "Automatic status", touches: "Sets Watching/Completed/On hold/Dropped from your progress (never over a status you picked).", destructive: true },
  { key: "category", label: "Category moves", touches: "Moves anime filed under TV Shows or Movies to Anime.", destructive: true, provider: "AniList" },
  { key: "filler", label: "Filler marking", touches: "Marks filler episodes from animefillerlist.com.", destructive: true, provider: "animefillerlist.com" },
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
  return jobSwitch(key, db);
}

export function setJobSwitch(key: string, enabled: boolean, db = getDb()) {
  if (!byKey.has(key)) throw new Error(`Unknown job ${key}.`);
  db.prepare(`INSERT INTO job_setting (key, enabled, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at`).run(key, enabled ? 1 : 0, nowIso());
}

// ---- status (per process) ----------------------------------------------------------

interface RunState {
  lastStart: string | null;
  lastEnd: string | null;
  lastOk: string | null;
  lastError: string | null;
  runs: number;
  failures: number;
}
const g = globalThis as unknown as { __jobStatus?: Map<string, RunState> };
const status = () => (g.__jobStatus ??= new Map());
const st = (key: string): RunState => {
  let s = status().get(key);
  if (!s) status().set(key, (s = { lastStart: null, lastEnd: null, lastOk: null, lastError: null, runs: 0, failures: 0 }));
  return s;
};

/**
 * Run one job step if it's allowed, recording success or failure. A failing job never
 * stops the others. Async results are tracked when they settle.
 */
export function runJob(key: string, fn: () => unknown): void {
  if (!jobAllowed(key)) return;
  const s = st(key);
  s.lastStart = nowIso();
  s.runs++;
  const fail = (e: unknown) => {
    s.failures++;
    s.lastError = `${nowIso()}: ${String((e as Error)?.message ?? e).slice(0, 300)}`;
    s.lastEnd = nowIso();
    console.error(`[job:${key}] failed:`, e);
  };
  const ok = () => {
    s.lastOk = s.lastEnd = nowIso();
  };
  try {
    const r = fn();
    if (r && typeof (r as Promise<unknown>).then === "function") (r as Promise<unknown>).then(ok, fail);
    else ok();
  } catch (e) {
    fail(e);
  }
}

export interface JobView extends JobDef, RunState {
  enabled: boolean;
  allowed: boolean;
  frozen: boolean;
}

export function listJobs(db = getDb()): JobView[] {
  const frozen = dataFreezeActive();
  return JOBS.map((j) => ({ ...j, ...st(j.key), enabled: jobSwitch(j.key, db), allowed: jobAllowed(j.key, db), frozen: j.destructive && frozen }));
}
