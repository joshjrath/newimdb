import { nowIso } from "../db";

/**
 * A timestamp for a save that is strictly later than the record's previous one. Edit-conflict checks
 * compare `updated_at`, so two saves within the same millisecond must never share a stamp.
 */
export function nextStamp(prev: string | null | undefined): string {
  const now = nowIso();
  if (!prev || now > prev) return now;
  const t = Date.parse(prev);
  return Number.isFinite(t) ? new Date(t + 1).toISOString() : now;
}
