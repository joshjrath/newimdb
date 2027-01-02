import crypto from "node:crypto";
import { challengeReminders } from "../../s4/track/challenges";
import { getDb, nowIso, type DB } from "../../db";
import { RepoError } from "../../errors";
import { timeZoneOf } from "../../analytics/ledger";
import { addDays } from "../../analytics/time";
import { dataFreezeActive } from "../../freeze";
import { backgroundJobsOff } from "../../jobs";
import { mediaHref } from "../../domain/links";
import type { MediaType } from "../../domain/types";
import type { Briefing, Evidence, NotificationItem } from "../contracts";
import { plan } from "../planner";
import { hhmm, listSlots } from "../together/slots";
import { CATEGORY_LABEL, getNotifyPrefs, inQuietHours, localClock, type NotifyCategory, type NotifyPrefs } from "./prefs";

/**
 * Notifications and briefings. Opt-in (off by default) and in-app only: the inbox at
 * /notifications and the bell. Each notification names the records it came from (`sources`),
 * and `dedup_key` (UNIQUE) makes sure the same reminder is never created twice, even if you
 * dismissed it. Generating them is the only write, and the background job never does it while
 * the data freeze is on, when background jobs are off, during quiet hours or when you haven't
 * opted in.
 */

export { CATEGORY_LABEL, NOTIFY_CATEGORIES, getNotifyPrefs, setNotifyPrefs } from "./prefs";

interface Candidate {
  category: NotifyCategory;
  key: string;
  title: string;
  body: string;
  href: string | null;
  sources: Evidence[];
}

const RELEASE_WORD: Record<string, string> = { release: "releases", cinema: "opens in cinemas", digital: "is out digitally", premiere: "premieres", episode: "has a new episode", finale: "has its finale", launch: "launches", dlc: "gets DLC", publication: "is published", volume: "has a new volume", chapter: "has a new chapter", issue: "has a new issue", other: "has a release" };
const when = (day: string, today: string) => (day === today ? "today" : day === addDays(today, 1) ? "tomorrow" : `on ${day}`);

/** What's worth knowing today, from your own records. Read-only. */
function gather(db: DB, today: string, prefs: NotifyPrefs): Candidate[] {
  const out: Candidate[] = [];
  // Plans on the calendar today (yours or a space's), not yet done.
  for (const p of db.prepare(`SELECT p.id, p.title, p.start_time t, p.target, p.starts_on, p.space_id, s.name space FROM plan_event p LEFT JOIN space s ON s.id = p.space_id WHERE p.starts_on = ? AND p.done_at IS NULL ORDER BY p.start_time IS NULL, p.start_time`).all(today) as { id: number; title: string; t: string | null; target: string | null; starts_on: string; space_id: number | null; space: string | null }[])
    out.push({ category: "plan", key: `plan:${p.id}:${p.starts_on}`, title: `Today${p.t ? ` at ${p.t}` : ""}: ${p.title}`, body: [p.target, p.space ? `With ${p.space}` : null].filter(Boolean).join(" · "), href: "/calendar", sources: [{ text: "A plan on your calendar", href: "/calendar" }] });

  // Releases in the next 2 days for titles you follow (queued, in progress, planned, or in a space). Titles of episodes are never shown.
  for (const r of db
    .prepare(
      `SELECT e.id, e.kind, e.date, e.source, m.id mid, m.title, m.type FROM release_event e JOIN media m ON m.id = e.media_id WHERE e.precision = 'day' AND e.status IN ('scheduled','delayed') AND e.date BETWEEN ? AND ?
       AND (m.id IN (SELECT media_id FROM queue_item) OR m.id IN (SELECT media_id FROM review WHERE status IN ('watching','plan','on_hold')) OR m.id IN (SELECT media_id FROM space_item WHERE list <> 'done')) ORDER BY e.date LIMIT 20`,
    )
    .all(today, addDays(today, 2)) as { id: number; kind: string; date: string; source: string; mid: number; title: string; type: MediaType }[])
    out.push({ category: "release", key: `release:${r.id}:${r.date}`, title: `${r.title} ${RELEASE_WORD[r.kind] ?? "has a release"} ${when(r.date, today)}`, body: "", href: mediaHref({ id: r.mid, type: r.type, title: r.title }), sources: [{ text: r.source === "manual" ? "A release date you entered" : `Release date from ${r.source}`, href: "/calendar" }] });

  // Renewals within your reminder window. A reminder only: nothing is renewed or cancelled.
  for (const s of db.prepare(`SELECT id, name, renews_on, cost_cents, currency FROM service WHERE status IN ('active','trial') AND renews_on BETWEEN ? AND ? ORDER BY renews_on`).all(today, addDays(today, prefs.renewalDays)) as { id: number; name: string; renews_on: string; cost_cents: number | null; currency: string | null }[])
    out.push({ category: "renewal", key: `renewal:${s.id}:${s.renews_on}`, title: `${s.name} renews ${when(s.renews_on, today)}`, body: `${s.cost_cents != null ? `${(s.cost_cents / 100).toFixed(2)} ${s.currency ?? ""}`.trim() + ". " : ""}Specular never renews, cancels or buys anything.`, href: "/services", sources: [{ text: "The renewal date you recorded for this service", href: "/services" }] });

  // Your usual time together today.
  const wd = new Date(`${today}T12:00:00Z`).getUTCDay();
  for (const sp of db.prepare(`SELECT id, name FROM space WHERE archived = 0`).all() as { id: number; name: string }[]) {
    const slot = listSlots(sp.id, db).find((s) => s.weekday === wd);
    if (!slot) continue;
    const p = plan("together", { spaceId: sp.id, from: today }, db);
    const first = p.steps[0];
    out.push({ category: "together", key: `together:${sp.id}:${today}`, title: `${sp.name}: usually free ${hhmm(slot.startMin)}–${hhmm(slot.endMin)} today`, body: first ? `Next up together: ${first.card.title}, ${first.what}.` : "Nothing in progress or planned in this space yet.", href: `/together/${sp.id}`, sources: [{ text: "Free time you entered for this space", href: `/together/${sp.id}` }, ...(first ? [{ text: "Shared progress and the space's lists" }] : [])] });
  }

  // Stalled: in progress, untouched for 60+ days. Once per stall (keyed by the last activity).
  for (const m of db.prepare(`SELECT m.id, m.title, m.type, r.last_watched_at last FROM media m JOIN review r ON r.media_id = m.id WHERE r.status = 'watching' AND r.last_watched_at IS NOT NULL AND r.last_watched_at < ? ORDER BY r.last_watched_at DESC LIMIT 3`).all(addDays(today, -60)) as { id: number; title: string; type: MediaType; last: string }[]) {
    const days = Math.floor((Date.parse(`${today}T12:00:00Z`) - Date.parse(m.last)) / 86_400_000);
    out.push({ category: "stalled", key: `stalled:${m.id}:${m.last.slice(0, 10)}`, title: `${m.title}: no activity for ${days} days`, body: "Still in progress? Pick it up, or set it on hold yourself. Nothing changes automatically.", href: mediaHref(m), sources: [{ text: `Last activity recorded ${m.last.slice(0, 10)}` }] });
  }
  // Challenges you switched reminders on for, ending within a week and not yet reached.
  for (const c of challengeReminders(db, 7))
    out.push({ category: "challenge", key: c.key, title: c.title, body: "A reminder you asked for on this challenge. Nothing changes automatically.", href: c.href, sources: [{ text: "Your challenge's dates and progress", href: "/challenges" }] });
  return out;
}

/** The briefing for today: the same facts, as one short summary. Read-only; null when there's nothing to say. */
export function getBriefing(db: DB = getDb(), now = new Date()): Briefing | null {
  const tz = timeZoneOf(db);
  const { day } = localClock(tz, now);
  const prefs = getNotifyPrefs(db);
  const c = gather(db, day, { ...prefs, renewalDays: Math.max(7, prefs.renewalDays) });
  const lines: Briefing["lines"] = c.map((x) => ({ text: x.body && x.category !== "renewal" ? `${x.title}. ${x.body}` : `${x.title}.`, href: x.href ?? undefined, category: x.category }));
  // A "tonight" idea only when nothing is on the calendar for today already (no doubling up on your own plans).
  const plannedToday = !!db.prepare(`SELECT 1 FROM plan_event WHERE starts_on = ? AND done_at IS NULL AND space_id IS NULL`).get(day);
  const tonight = plannedToday ? { state: "insufficient" as const, note: "" } : plan("tonight", { from: day }, db);
  if (tonight.state === "ok" && tonight.note) lines.push({ text: `Tonight: ${tonight.note.split(". ")[0].replace(/\.$/, "")}.`, href: "/queue", category: "plan" });
  if (!lines.length) return null;
  const seen = new Set<string>();
  const sources = [...c.flatMap((x) => x.sources), ...(tonight.state === "ok" ? [{ text: "Your queue and what you're in the middle of", href: "/queue" }] : [])].filter((s) => (seen.has(s.text) ? false : (seen.add(s.text), true)));
  return { date: day, lines, sources };
}

// ---- generation -------------------------------------------------------------------------------------

export type GenerateStatus = "created" | "nothing-new" | "disabled" | "frozen" | "jobs-off" | "quiet-hours";
export interface GenerateResult {
  status: GenerateStatus;
  created: number;
  checked: number;
  message: string;
}

/**
 * Create today's notifications (deduplicated). `trigger: "job"` is the background schedule: it
 * does nothing while the data freeze is on, when BACKGROUND_JOBS=off, or in quiet hours.
 * `trigger: "manual"` is you pressing "Check now": it still needs notifications turned on.
 */
export function generateNotifications(opts: { trigger: "job" | "manual"; now?: Date } = { trigger: "manual" }, db: DB = getDb()): GenerateResult {
  const prefs = getNotifyPrefs(db);
  const res = (status: GenerateStatus, message: string, created = 0, checked = 0): GenerateResult => ({ status, created, checked, message });
  if (!prefs.enabled) return res("disabled", "Notifications are off. Turn them on in Settings.");
  if (opts.trigger === "job") {
    if (backgroundJobsOff()) return res("jobs-off", "Background jobs are off (BACKGROUND_JOBS=off).");
    // The notification job is classed "notify" (inbox-only, opt-in), not maintenance: it may run
    // during the freeze only if you explicitly allowed that; it never needs maintenance jobs on.
    if (dataFreezeActive() && !prefs.duringFreeze) return res("frozen", "The data freeze is on, so background checks don't write anything. Use Check now, or allow inbox notifications during the freeze in Settings.");
  }
  const tz = timeZoneOf(db);
  const clock = localClock(tz, opts.now ?? new Date());
  if (opts.trigger === "job" && inQuietHours(prefs, clock.minutes)) return res("quiet-hours", `Quiet hours (${prefs.quietStart}–${prefs.quietEnd}): checking later.`);
  const enabled = new Set(prefs.categories);
  const cands = gather(db, clock.day, prefs).filter((c) => enabled.has(c.category));
  if (enabled.has("briefing")) {
    const weekStart = (() => {
      try {
        const r = db.prepare(`SELECT value FROM app_setting WHERE key = 'weekStart'`).get() as { value: string } | undefined;
        return r && JSON.parse(r.value) === "sun" ? 0 : 1;
      } catch {
        return 1;
      }
    })();
    const due = prefs.frequency === "daily" || clock.weekday === weekStart;
    const b = due ? getBriefing(db, opts.now ?? new Date()) : null;
    if (b) cands.push({ category: "briefing", key: `briefing:${prefs.frequency}:${b.date}`, title: prefs.frequency === "daily" ? `Your briefing for ${b.date}` : `Your week ahead, from ${b.date}`, body: b.lines.map((l) => `• ${l.text}`).join("\n"), href: "/notifications", sources: b.sources });
  }
  const ins = db.prepare(`INSERT OR IGNORE INTO notification (uid, category, dedup_key, title, body, href, sources, created_at, due_at) VALUES (?,?,?,?,?,?,?,?,?)`);
  let created = 0;
  db.transaction(() => {
    const at = nowIso();
    for (const c of cands) created += ins.run(crypto.randomUUID(), c.category, c.key, c.title.slice(0, 300), c.body.slice(0, 4000), c.href, JSON.stringify(c.sources.slice(0, 10)), at, at).changes;
  })();
  return res(created ? "created" : "nothing-new", created ? `${created} new notification${created === 1 ? "" : "s"}.` : "Nothing new.", created, cands.length);
}

/** The background step (registered as the "notifications" job). Null when it didn't write (job health: "nothing to do"). */
export function runNotificationJob(db: DB = getDb()): number | null {
  return generateNotifications({ trigger: "job" }, db).created || null;
}

// ---- inbox ------------------------------------------------------------------------------------------

interface Row {
  id: number;
  category: string;
  title: string;
  body: string;
  href: string | null;
  sources: string;
  created_at: string;
  read_at: string | null;
  dismissed_at: string | null;
  snoozed_until: string | null;
}
export interface InboxItem extends NotificationItem {
  dismissed: boolean;
  snoozedUntil: string | null;
  categoryLabel: string;
}
const toItem = (r: Row): InboxItem => {
  let sources: Evidence[] = [];
  try {
    sources = JSON.parse(r.sources);
  } catch {}
  return { id: r.id, category: r.category, title: r.title, body: r.body, href: r.href, createdAt: r.created_at, read: !!r.read_at, sources, dismissed: !!r.dismissed_at, snoozedUntil: r.snoozed_until, categoryLabel: CATEGORY_LABEL[r.category as NotifyCategory] ?? (r.category === "backup" ? "Backups" : r.category) };
};

export function listNotifications(opts: { limit?: number; includeRead?: boolean; includeDismissed?: boolean; includeSnoozed?: boolean; category?: string } = {}, db: DB = getDb()): InboxItem[] {
  const where: string[] = [];
  const args: unknown[] = [];
  if (!opts.includeDismissed) where.push("dismissed_at IS NULL");
  if (opts.includeRead === false) where.push("read_at IS NULL");
  if (!opts.includeSnoozed) (where.push("(snoozed_until IS NULL OR snoozed_until <= ?)"), args.push(nowIso()));
  if (opts.category) (where.push("category = ?"), args.push(opts.category));
  const limit = Math.max(1, Math.min(500, opts.limit ?? 100));
  try {
    return (db.prepare(`SELECT * FROM notification ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC, id DESC LIMIT ${limit}`).all(...(args as never[])) as Row[]).map(toItem);
  } catch {
    return [];
  }
}

/** Unread, not dismissed, not snoozed. 0 while notifications are off. */
export function unreadCount(db: DB = getDb()): number {
  try {
    if (!getNotifyPrefs(db).enabled) return 0;
    return (db.prepare(`SELECT COUNT(*) n FROM notification WHERE read_at IS NULL AND dismissed_at IS NULL AND (snoozed_until IS NULL OR snoozed_until <= ?)`).get(nowIso()) as { n: number }).n;
  } catch {
    return 0;
  }
}

export interface NotifState {
  id: number;
  readAt: string | null;
  dismissedAt: string | null;
  snoozedUntil: string | null;
}
function states(ids: number[], db: DB): NotifState[] {
  return ids.map((id) => {
    const r = db.prepare(`SELECT id, read_at, dismissed_at, snoozed_until FROM notification WHERE id = ?`).get(id) as { id: number; read_at: string | null; dismissed_at: string | null; snoozed_until: string | null } | undefined;
    if (!r) throw new RepoError("not_found", "That notification no longer exists.");
    return { id: r.id, readAt: r.read_at, dismissedAt: r.dismissed_at, snoozedUntil: r.snoozed_until };
  });
}

/** Change notification state. Returns the previous state for an exact Undo (restoreNotifications). */
export function updateNotifications(ids: number[], change: { read?: boolean; dismiss?: boolean; snoozeUntil?: string | null }, db: DB = getDb()): { before: NotifState[] } {
  if (!ids.length) return { before: [] };
  if (change.snoozeUntil && Number.isNaN(Date.parse(change.snoozeUntil))) throw new RepoError("invalid", "Bad snooze time.");
  const before = states(ids, db);
  const at = nowIso();
  db.transaction(() => {
    for (const id of ids) {
      if (change.read !== undefined) db.prepare(`UPDATE notification SET read_at = ? WHERE id = ?`).run(change.read ? at : null, id);
      if (change.dismiss !== undefined) db.prepare(`UPDATE notification SET dismissed_at = ? WHERE id = ?`).run(change.dismiss ? at : null, id);
      if (change.snoozeUntil !== undefined) db.prepare(`UPDATE notification SET snoozed_until = ? WHERE id = ?`).run(change.snoozeUntil, id);
    }
  })();
  return { before };
}
export function restoreNotifications(before: NotifState[], db: DB = getDb()) {
  db.transaction(() => {
    for (const s of before) db.prepare(`UPDATE notification SET read_at = ?, dismissed_at = ?, snoozed_until = ? WHERE id = ?`).run(s.readAt, s.dismissedAt, s.snoozedUntil, s.id);
  })();
  return { restored: before.length };
}
export function markAllRead(db: DB = getDb()) {
  const ids = (db.prepare(`SELECT id FROM notification WHERE read_at IS NULL AND dismissed_at IS NULL`).all() as { id: number }[]).map((r) => r.id);
  return updateNotifications(ids, { read: true }, db);
}
