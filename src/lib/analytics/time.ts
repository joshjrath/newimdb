/**
 * Dates and time zones for analytics.
 *
 * Records keep what was entered: calendar dates (YYYY-MM-DD, e.g. a film's watch date) are
 * already local days and are never shifted; timestamps (ISO instants, e.g. when an episode was
 * marked) are converted to a local day in the configured time zone. Anything that isn't a real
 * calendar date (2026-02-30, "2026-13-01", free text) is reported as undated, never guessed.
 */

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A real calendar date in YYYY-MM-DD form (leap years respected). */
export function isCalendarDate(s: unknown): s is string {
  if (typeof s !== "string") return false;
  const m = DAY.exec(s);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (y < 1870 || mo < 1 || mo > 12 || d < 1) return false;
  return d <= new Date(Date.UTC(y, mo, 0)).getUTCDate();
}

export function isTimeZone(tz: unknown): tz is string {
  if (typeof tz !== "string" || !tz || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string) {
  let f = fmtCache.get(tz);
  if (!f) fmtCache.set(tz, (f = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" })));
  return f;
}

/**
 * The local day something happened on. A calendar date is returned as-is (validated);
 * a timestamp is converted to `tz`. Returns null when it can't be known.
 */
export function localDay(value: unknown, tz: string): string | null {
  if (value == null || value === "") return null;
  const s = String(value);
  if (DAY.test(s)) return isCalendarDate(s) ? s : null;
  // Timestamps: require a date part that is itself a real date, then an instant that parses.
  const datePart = s.slice(0, 10);
  if (!isCalendarDate(datePart) || !/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(s)) return null;
  const hasZone = /(Z|[+-]\d{2}:?\d{2})$/.test(s);
  const t = Date.parse(hasZone ? s : `${s.replace(" ", "T")}Z`); // stored timestamps without a zone are UTC
  if (Number.isNaN(t)) return null;
  if (tz === "UTC" || tz === "Etc/UTC") return new Date(t).toISOString().slice(0, 10);
  // The zone's offset is constant within a UTC hour (transitions happen on the hour), so it's
  // computed once per hour and reused: exact, and fast for tens of thousands of records.
  const hour = Math.floor(t / 3_600_000);
  const key = `${tz}|${hour}`;
  let off = offsetCache.get(key);
  if (off === undefined) {
    const probe = new Date(hour * 3_600_000);
    const local = fmtFull(tz).formatToParts(probe);
    const v = (k: string) => Number(local.find((p) => p.type === k)?.value);
    const asUtc = Date.UTC(v("year"), v("month") - 1, v("day"), v("hour") % 24, v("minute"), v("second"));
    off = asUtc - probe.getTime();
    if (offsetCache.size > 200_000) offsetCache.clear();
    offsetCache.set(key, off);
  }
  return new Date(t + off).toISOString().slice(0, 10);
}
const offsetCache = new Map<string, number>();
const fullCache = new Map<string, Intl.DateTimeFormat>();
function fmtFull(tz: string) {
  let f = fullCache.get(tz);
  if (!f) fullCache.set(tz, (f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })));
  return f;
}

/** Today in the given zone. */
export const todayIn = (tz: string, now = new Date()) => fmt(tz).format(now);

export const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** Inclusive local-day range; `null` means lifetime. */
export interface DayRange {
  from: string;
  to: string;
}
export const inRange = (day: string | null, r: DayRange | null) => (r ? day != null && day >= r.from && day <= r.to : true);
