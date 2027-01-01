import { getDb, nowIso, type DB } from "../../db";
import { RepoError } from "../../errors";

/**
 * Notification preferences, stored in app_setting under "notify.*" keys (JSON values, like every
 * other setting). Everything is OFF until you turn it on. Nothing is ever sent outside the app:
 * there is no email, SMS or push, only the inbox and the bell.
 */
import { CATEGORY_LABEL, NOTIFY_CATEGORIES, NOTIFY_DEFAULTS, type NotifyCategory, type NotifyPrefs } from "./categories";
export { CATEGORY_LABEL, NOTIFY_CATEGORIES, NOTIFY_DEFAULTS, type NotifyCategory, type NotifyPrefs };

const KEY = (k: keyof NotifyPrefs) => `notify.${k}`;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

export function getNotifyPrefs(db: DB = getDb()): NotifyPrefs {
  const out: NotifyPrefs = { ...NOTIFY_DEFAULTS, categories: [...NOTIFY_DEFAULTS.categories] };
  let rows: { key: string; value: string }[] = [];
  try {
    rows = db.prepare(`SELECT key, value FROM app_setting WHERE key LIKE 'notify.%'`).all() as { key: string; value: string }[];
  } catch {
    return out;
  }
  for (const r of rows) {
    let v: unknown;
    try {
      v = JSON.parse(r.value);
    } catch {
      continue;
    }
    const k = r.key.slice(7) as keyof NotifyPrefs;
    if ((k === "enabled" || k === "duringFreeze") && typeof v === "boolean") out[k] = v;
    else if (k === "categories" && Array.isArray(v)) out.categories = v.filter((c): c is NotifyCategory => (NOTIFY_CATEGORIES as readonly string[]).includes(c as string));
    else if (k === "frequency" && (v === "daily" || v === "weekly")) out.frequency = v;
    else if ((k === "quietStart" || k === "quietEnd") && typeof v === "string" && HHMM.test(v)) out[k] = v;
    else if (k === "renewalDays" && typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 60) out.renewalDays = v;
  }
  return out;
}

/** Save some preferences. Returns the previous values so the change can be undone exactly. */
export function setNotifyPrefs(patch: Partial<NotifyPrefs>, db: DB = getDb()): { before: NotifyPrefs; after: NotifyPrefs } {
  const before = getNotifyPrefs(db);
  const put = db.prepare(`INSERT INTO app_setting (key, value, updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`);
  db.transaction(() => {
    for (const [k, v] of Object.entries(patch) as [keyof NotifyPrefs, unknown][]) {
      if (v === undefined) continue;
      if ((k === "enabled" || k === "duringFreeze") && typeof v !== "boolean") throw new RepoError("invalid", `Bad setting: ${k}.`);
      if (k === "categories" && (!Array.isArray(v) || v.some((c) => !(NOTIFY_CATEGORIES as readonly string[]).includes(c)))) throw new RepoError("invalid", "Unknown notification category.");
      if (k === "frequency" && v !== "daily" && v !== "weekly") throw new RepoError("invalid", "Briefings are daily or weekly.");
      if ((k === "quietStart" || k === "quietEnd") && (typeof v !== "string" || !HHMM.test(v))) throw new RepoError("invalid", "Quiet hours use HH:MM.");
      if (k === "renewalDays" && (typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > 60)) throw new RepoError("invalid", "Renewal reminders are 1–60 days ahead.");
      if (!(k in NOTIFY_DEFAULTS)) throw new RepoError("invalid", `Bad setting: ${k}.`);
      put.run(KEY(k), JSON.stringify(k === "categories" ? [...new Set(v as string[])] : v), nowIso());
    }
  })();
  return { before, after: getNotifyPrefs(db) };
}

/** Is local time `min` (minutes from midnight) inside quiet hours? Handles ranges over midnight. */
export function inQuietHours(prefs: Pick<NotifyPrefs, "quietStart" | "quietEnd">, min: number): boolean {
  const toMin = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
  const a = toMin(prefs.quietStart);
  const b = toMin(prefs.quietEnd);
  if (a === b) return false;
  return a < b ? min >= a && min < b : min >= a || min < b;
}

/** Local day, minutes from midnight and weekday (0 = Sunday) in a time zone. */
export function localClock(tz: string, now = new Date()): { day: string; minutes: number; weekday: number } {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23", weekday: "short" }).formatToParts(now).map((p) => [p.type, p.value]));
  const day = `${parts.year}-${parts.month}-${parts.day}`;
  return { day, minutes: Number(parts.hour) * 60 + Number(parts.minute), weekday: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(parts.weekday) };
}
