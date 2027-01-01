/**
 * Pure calendar helpers shared by the planner UI, the ICS route and tests.
 * Plan dates are local calendar days (YYYY-MM-DD) and are never shifted across time zones.
 * Release dates keep their precision; fuzzy dates are described, never turned into an invented day.
 */
import type { Plan, ReleaseEvent, Precision } from "@/lib/repo/eco/plans";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export const pad = (n: number) => String(n).padStart(2, "0");
/** Local calendar day for a Date, with no UTC conversion. */
export const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
/** Parse YYYY-MM-DD as a local date at noon (DST-safe arithmetic). */
export const parseDay = (s: string) => new Date(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10)), 12);
export const addDays = (s: string, n: number) => {
  const d = parseDay(s);
  d.setDate(d.getDate() + n);
  return ymd(d);
};
export const monthKey = (s: string) => s.slice(0, 7);
export const addMonths = (key: string, n: number) => {
  const d = new Date(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 1 + n, 1, 12);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
};
export const monthName = (key: string) => `${MONTHS[Number(key.slice(5, 7)) - 1]} ${key.slice(0, 4)}`;
export const lastDayOfMonth = (key: string) => ymd(new Date(Number(key.slice(0, 4)), Number(key.slice(5, 7)), 0, 12));

/** Monday- or Sunday-started week containing `day`. */
export function weekStartOf(day: string, weekStart: "mon" | "sun" = "mon") {
  const d = parseDay(day);
  const dow = d.getDay();
  const back = weekStart === "mon" ? (dow + 6) % 7 : dow;
  return addDays(day, -back);
}

/** Days shown for a month grid: whole weeks covering the month. */
export function monthGrid(key: string, weekStart: "mon" | "sun" = "mon"): string[] {
  const first = `${key}-01`;
  const start = weekStartOf(first, weekStart);
  const last = lastDayOfMonth(key);
  const out: string[] = [];
  for (let d = start; d <= last || out.length % 7; d = addDays(d, 1)) out.push(d);
  return out;
}

/** Span [first, last] a release could fall in. */
export function releaseSpan(e: Pick<ReleaseEvent, "date" | "precision">): [string, string] | null {
  if (!e.date || e.precision === "unknown") return null;
  const y = e.date.slice(0, 4);
  if (e.precision === "day") return [e.date, e.date];
  if (e.precision === "month") return [`${e.date}-01`, lastDayOfMonth(e.date)];
  if (e.precision === "quarter") {
    const q = Number(e.date.slice(6));
    const m1 = `${y}-${pad((q - 1) * 3 + 1)}`;
    return [`${m1}-01`, lastDayOfMonth(`${y}-${pad(q * 3)}`)];
  }
  return [`${y}-01-01`, `${y}-12-31`];
}

/** Human wording that honours precision: "12 March 2027", "sometime in March 2027", "sometime in Q2 2027". */
export function describeReleaseDate(date: string | null, precision: Precision): string {
  if (!date || precision === "unknown") return "Date not announced";
  if (precision === "day") return `${Number(date.slice(8, 10))} ${MONTHS[Number(date.slice(5, 7)) - 1]} ${date.slice(0, 4)}`;
  if (precision === "month") return `sometime in ${monthName(date)}`;
  if (precision === "quarter") return `sometime in ${date.slice(5)} ${date.slice(0, 4)}`;
  return `sometime in ${date}`;
}

/**
 * How sure a release date is: confirmed (an exact day, on schedule or out), a range (month,
 * quarter or year precision) or uncertain (TBA, delayed, or no date). Drawn three different ways.
 */
export type Certainty = "confirmed" | "range" | "uncertain";
export function certaintyOf(e: Pick<ReleaseEvent, "date" | "precision" | "status">): Certainty {
  if (!e.date || e.precision === "unknown" || e.status === "tba" || e.status === "delayed" || e.status === "cancelled") return "uncertain";
  return e.precision === "day" ? "confirmed" : "range";
}
export const CERTAINTY_LABEL: Record<Certainty, string> = { confirmed: "Confirmed date", range: "Date range", uncertain: "Uncertain" };

export const RELEASE_STATUS_LABEL: Record<ReleaseEvent["status"], string> = { scheduled: "Scheduled", delayed: "Delayed", released: "Released", cancelled: "Cancelled", tba: "TBA" };

export interface DayLayers {
  releases: ReleaseEvent[];
  plans: Plan[];
}

/** Day-precision releases and plans bucketed by day; fuzzy releases are returned separately as bands. */
export function bucket(releases: ReleaseEvent[], plans: Plan[]) {
  const days = new Map<string, DayLayers>();
  const get = (d: string) => days.get(d) ?? (days.set(d, { releases: [], plans: [] }), days.get(d)!);
  const fuzzy: ReleaseEvent[] = [];
  for (const r of releases) {
    if (r.precision === "day" && r.date) get(r.date).releases.push(r);
    else fuzzy.push(r);
  }
  for (const p of plans) get(p.startsOn).plans.push(p);
  return { days, fuzzy };
}

// ── ICS ─────────────────────────────────────────────────────────────────────

const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
/** Fold lines at 75 octets as RFC 5545 asks. */
function fold(line: string) {
  const bytes = Buffer.from(line, "utf8");
  if (bytes.length <= 75) return line;
  const parts: string[] = [];
  let cur = "";
  for (const ch of line) {
    if (Buffer.byteLength(cur + ch, "utf8") > (parts.length ? 74 : 75)) {
      parts.push(cur);
      cur = "";
    }
    cur += ch;
  }
  parts.push(cur);
  return parts.join("\r\n ");
}
const compact = (day: string) => day.replace(/-/g, "");
const stamp = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");

/**
 * Build an iCalendar file. Timed plans use floating local time (no TZ shift); untimed plans and
 * releases are all-day. A fuzzy release goes on its first possible day and says how precise it is.
 * Private notes are included only when `includeNotes` is true.
 */
export function buildIcs({ plans, releases, includeNotes, now = new Date() }: { plans: Plan[]; releases: ReleaseEvent[]; includeNotes: boolean; now?: Date }): string {
  const L: string[] = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Specular Watch//Planner//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH", "X-WR-CALNAME:Specular plans and releases"];
  const dt = stamp(now);
  for (const p of plans) {
    const title = p.title || p.mediaTitle || "Plan";
    L.push("BEGIN:VEVENT", `UID:plan-${p.uid}@specular`, `DTSTAMP:${dt}`);
    if (p.startTime) {
      const [h, m] = p.startTime.split(":").map(Number);
      const start = `${compact(p.startsOn)}T${pad(h)}${pad(m)}00`;
      L.push(`DTSTART:${start}`);
      const dur = p.durationMin ?? 60;
      L.push(`DURATION:PT${Math.floor(dur / 60) ? `${Math.floor(dur / 60)}H` : ""}${dur % 60 ? `${dur % 60}M` : ""}${dur === 0 ? "0M" : ""}`);
    } else {
      L.push(`DTSTART;VALUE=DATE:${compact(p.startsOn)}`, `DTEND;VALUE=DATE:${compact(addDays(p.startsOn, 1))}`);
    }
    L.push(`SUMMARY:${esc(`Plan: ${title}`)}`, "CATEGORIES:Plan");
    const desc = [p.target ? `Target: ${p.target}` : "", p.doneAt ? "Done" : "", includeNotes && p.note ? p.note : ""].filter(Boolean).join("\n");
    if (desc) L.push(`DESCRIPTION:${esc(desc)}`);
    if (p.doneAt) L.push("STATUS:CONFIRMED");
    L.push("END:VEVENT");
  }
  for (const r of releases) {
    const span = releaseSpan(r);
    if (!span) continue;
    const title = `${r.mediaTitle}${r.title ? `: ${r.title}` : ""}`;
    L.push("BEGIN:VEVENT", `UID:release-${r.uid}@specular`, `DTSTAMP:${dt}`, `DTSTART;VALUE=DATE:${compact(span[0])}`, `DTEND;VALUE=DATE:${compact(addDays(span[0], 1))}`);
    L.push(`SUMMARY:${esc(`Release: ${title}`)}`, "CATEGORIES:Release", "TRANSP:TRANSPARENT");
    const desc = [
      r.precision !== "day" ? `Date precision: ${r.precision}. Expected ${describeReleaseDate(r.date, r.precision)}; placed on the first possible day.` : "",
      r.status !== "scheduled" ? `Status: ${RELEASE_STATUS_LABEL[r.status]}` : "",
      r.previousDate ? `Previously: ${r.previousDate}` : "",
      includeNotes && r.note ? r.note : "",
    ].filter(Boolean).join("\n");
    if (desc) L.push(`DESCRIPTION:${esc(desc)}`);
    if (r.status === "cancelled") L.push("STATUS:CANCELLED");
    else if (r.precision !== "day" || r.status === "tba") L.push("STATUS:TENTATIVE");
    L.push("END:VEVENT");
  }
  L.push("END:VCALENDAR");
  return L.map(fold).join("\r\n") + "\r\n";
}
