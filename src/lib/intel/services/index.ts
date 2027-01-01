import { getDb, nowIso, type DB } from "../../db";
import { RepoError } from "../../errors";
import { listServices, type Billing, type Service } from "../../repo/eco/services";
import { deleteUndoable, type Undoable } from "../../repo/eco/exactDelete";
import { timeZoneOf } from "../../analytics/ledger";
import { addDays, localDay, todayIn } from "../../analytics/time";
import { mediaHref } from "../../domain/links";
import type { MediaType } from "../../domain/types";
import type { Evidence, ServicesInsight } from "../contracts";

/**
 * Services intelligence. Read-only: it never signs up, cancels, renews or buys anything, and it
 * never contacts a service. Rules it keeps:
 *
 *  - Money is per currency. A combined total appears only when you've set an exchange rate for
 *    every currency involved (currency_rate), and it says which rates it used.
 *  - Usage is RECORDED time only (timed or logged sessions), and only where the title is linked
 *    to exactly one service through your access records, within the access dates when given.
 *    Nothing is estimated, and a title reachable through several services isn't attributed.
 *  - Cost per recorded hour only when both a recurring cost and attributed recorded time exist.
 *  - Missing records ≠ unused: no recorded time never means you don't use it.
 *  - Suggestions are words, never actions.
 */

const PER_MONTH: Record<Billing, number> = { weekly: 52 / 12, monthly: 1, quarterly: 1 / 3, yearly: 1 / 12, once: 0, free: 0 };
const PER_YEAR: Record<Billing, number> = { weekly: 52, monthly: 12, quarterly: 4, yearly: 1, once: 0, free: 0 };
const WINDOW_DAYS = 90;

export interface Rate {
  currency: string;
  base: string;
  rate: number;
  updatedAt: string;
}
export interface QueuedTitle {
  mediaId: number;
  title: string;
  type: MediaType;
  href: string;
  /** "access" = your own access record links it; "availability" = a provider listed it (with date). */
  via: "access" | "availability";
  verifiedAt: string | null;
}
export interface ServiceDetail {
  serviceId: number;
  name: string;
  status: Service["status"];
  access: Service["access"];
  monthlyCents: number | null;
  annualCents: number | null;
  currency: string | null;
  recordedMin: number;
  sessions: number;
  costPerHourCents: number | null;
  ambiguousTitles: number;
  queuedTitles: QueuedTitle[];
  owned: number;
  note: string;
}
export interface LifeServicesInsight extends ServicesInsight {
  rates: Rate[];
  /** Currencies with spend but no rate (why there's no combined figure). */
  missingRates: string[];
  staleRenewals: { serviceId: number; name: string; on: string }[];
  access: { subscription: number; owned: number; shared: number; free: number };
  ownedTitles: number;
  details: ServiceDetail[];
  suggestions: Evidence[];
  windowDays: number;
  today: string;
}

// ---- exchange rates you set ---------------------------------------------------------------------

const CODE = /^[A-Z]{3}$/;
export const listRates = (db: DB = getDb()): Rate[] =>
  (db.prepare(`SELECT currency, base, rate, updated_at FROM currency_rate ORDER BY currency`).all() as { currency: string; base: string; rate: number; updated_at: string }[]).map((r) => ({ currency: r.currency, base: r.base, rate: r.rate, updatedAt: r.updated_at }));

/** Set "1 currency = rate × base". All rates must share one base so totals are unambiguous. */
export function setRate(input: { currency: string; base: string; rate: number }, db: DB = getDb()): { before: Rate | null; rates: Rate[] } {
  const currency = input.currency.trim().toUpperCase();
  const base = input.base.trim().toUpperCase();
  if (!CODE.test(currency) || !CODE.test(base)) throw new RepoError("invalid", "Currencies are 3-letter codes like USD or EUR.");
  if (currency === base) throw new RepoError("invalid", "A currency doesn't need a rate to itself.");
  if (!(input.rate > 0) || !Number.isFinite(input.rate) || input.rate > 1e6) throw new RepoError("invalid", "The rate must be a positive number.");
  const others = listRates(db).filter((r) => r.currency !== currency);
  if (others.some((r) => r.base !== base)) throw new RepoError("conflict", `Your other rates are into ${others[0].base}. Use ${others[0].base} as the base too, or remove them first.`);
  if (others.some((r) => r.currency === base)) throw new RepoError("conflict", `${base} already has a rate of its own; pick a base without one.`);
  const before = listRates(db).find((r) => r.currency === currency) ?? null;
  db.prepare(`INSERT INTO currency_rate (currency, base, rate, updated_at) VALUES (?,?,?,?) ON CONFLICT(currency) DO UPDATE SET base = excluded.base, rate = excluded.rate, updated_at = excluded.updated_at`).run(currency, base, input.rate, nowIso());
  return { before, rates: listRates(db) };
}
export function restoreRate(currency: string, before: Rate | null, db: DB = getDb()): Rate[] {
  if (!before) db.prepare(`DELETE FROM currency_rate WHERE currency = ?`).run(currency);
  else db.prepare(`INSERT INTO currency_rate (currency, base, rate, updated_at) VALUES (?,?,?,?) ON CONFLICT(currency) DO UPDATE SET base = excluded.base, rate = excluded.rate, updated_at = excluded.updated_at`).run(before.currency, before.base, before.rate, before.updatedAt);
  return listRates(db);
}
export function removeRate(currency: string, db: DB = getDb()): Undoable {
  if (!db.prepare(`SELECT 1 FROM currency_rate WHERE currency = ?`).get(currency)) throw new RepoError("not_found", "That rate no longer exists.");
  return deleteUndoable(db, "currency_rate", { currency }, "exchange rate");
}

/** Combine per-currency amounts, or null when any currency lacks a rate. Never a partial sum. */
export function combine(amounts: { currency: string; cents: number }[], rates: Rate[]): { base: string; cents: number; missing: string[] } | { base: null; cents: null; missing: string[] } {
  const spend = amounts.filter((a) => a.cents > 0);
  const currencies = [...new Set(spend.map((a) => a.currency))];
  if (!spend.length) return { base: null, cents: null, missing: [] };
  if (!rates.length) return { base: null, cents: null, missing: currencies.length > 1 ? currencies : [] };
  const base = rates[0].base;
  const byCur = new Map(rates.map((r) => [r.currency, r.rate]));
  const missing = [...new Set(spend.filter((a) => a.currency !== base && !byCur.has(a.currency)).map((a) => a.currency))];
  if (missing.length) return { base: null, cents: null, missing };
  return { base, cents: Math.round(spend.reduce((s, a) => s + (a.currency === base ? a.cents : a.cents * byCur.get(a.currency)!), 0)), missing: [] };
}

// ---- the insight ------------------------------------------------------------------------------------

export function servicesInsight(db: DB = getDb()): LifeServicesInsight {
  const tz = timeZoneOf(db);
  const today = todayIn(tz);
  const services = listServices(db);
  const rates = listRates(db);
  const base: LifeServicesInsight = {
    state: "empty", monthly: [], annual: [], combined: null, renewals: [], perService: [], rates, missingRates: [], staleRenewals: [],
    access: { subscription: 0, owned: 0, shared: 0, free: 0 }, ownedTitles: 0, details: [], suggestions: [], windowDays: WINDOW_DAYS, today,
  };
  if (!services.length) return base;

  const monthly = new Map<string, number>();
  const annual = new Map<string, number>();
  const live = (s: Service) => s.status === "active" || s.status === "trial";
  for (const s of services) {
    base.access[s.access]++;
    if (!live(s) || !s.costCents || !s.billing) continue;
    const cur = s.currency ?? "—";
    monthly.set(cur, (monthly.get(cur) ?? 0) + Math.round(s.costCents * PER_MONTH[s.billing]));
    annual.set(cur, (annual.get(cur) ?? 0) + Math.round(s.costCents * PER_YEAR[s.billing]));
  }
  base.monthly = [...monthly].map(([currency, cents]) => ({ currency, cents }));
  base.annual = [...annual].map(([currency, cents]) => ({ currency, cents }));
  const cm = combine(base.monthly, rates);
  const ca = combine(base.annual, rates);
  base.missingRates = cm.missing;
  // A single currency needs no rate; several need every rate. "—" (no currency entered) can never be combined.
  if (base.monthly.length > 1 && cm.base && ca.base) base.combined = { currency: cm.base, monthlyCents: cm.cents, annualCents: ca.cents };

  const horizon = addDays(today, 30);
  base.renewals = services
    .filter((s) => s.status !== "cancelled" && s.renewsOn && s.renewsOn >= today && s.renewsOn <= horizon)
    .sort((a, b) => a.renewsOn!.localeCompare(b.renewsOn!))
    .map((s) => ({ serviceId: s.id, name: s.name, on: s.renewsOn!, cents: s.costCents, currency: s.currency }));
  base.staleRenewals = services.filter((s) => live(s) && s.renewsOn && s.renewsOn < today && s.billing !== "once").map((s) => ({ serviceId: s.id, name: s.name, on: s.renewsOn! }));
  base.ownedTitles = (db.prepare(`SELECT COUNT(DISTINCT media_id) n FROM media_access WHERE access = 'owned'`).get() as { n: number }).n;

  // Recorded time per service: sessions for titles linked to exactly one service.
  const links = db.prepare(`SELECT media_id, service_id, since, until FROM media_access WHERE service_id IS NOT NULL`).all() as { media_id: number; service_id: number; since: string | null; until: string | null }[];
  const servicesPerTitle = new Map<number, Set<number>>();
  for (const l of links) (servicesPerTitle.get(l.media_id) ?? servicesPerTitle.set(l.media_id, new Set()).get(l.media_id)!).add(l.service_id);
  const from = addDays(today, -WINDOW_DAYS + 1);
  const sessions = db.prepare(`SELECT media_id, duration_min, COALESCE(ended_at, started_at) at FROM activity_session WHERE duration_min > 0 AND ended_at IS NOT NULL`).all() as { media_id: number; duration_min: number; at: string | null }[];
  const usage = new Map<number, { min: number; n: number }>();
  const ambiguous = new Map<number, Set<number>>();
  for (const s of sessions) {
    const d = localDay(s.at, tz);
    if (!d || d < from || d > today) continue;
    const svc = servicesPerTitle.get(s.media_id);
    if (!svc) continue;
    if (svc.size > 1) {
      for (const id of svc) (ambiguous.get(id) ?? ambiguous.set(id, new Set()).get(id)!).add(s.media_id);
      continue;
    }
    const sid = [...svc][0];
    const l = links.find((x) => x.media_id === s.media_id && x.service_id === sid)!;
    if ((l.since && d < l.since) || (l.until && d > l.until)) continue; // outside the access dates you recorded
    const u = usage.get(sid) ?? { min: 0, n: 0 };
    u.min += s.duration_min;
    u.n++;
    usage.set(sid, u);
  }

  const queued = new Set((db.prepare(`SELECT media_id FROM queue_item UNION SELECT media_id FROM review WHERE status IN ('watching','plan')`).all() as { media_id: number }[]).map((r) => r.media_id));
  const titleRows = new Map((db.prepare(`SELECT id, title, type FROM media`).all() as { id: number; title: string; type: MediaType }[]).map((m) => [m.id, m]));
  const avail = db.prepare(`SELECT media_id, service_name, verified_at FROM availability`).all() as { media_id: number; service_name: string; verified_at: string }[];

  for (const s of services) {
    const u = usage.get(s.id) ?? { min: 0, n: 0 };
    const mc = live(s) && s.costCents && s.billing ? Math.round(s.costCents * PER_MONTH[s.billing]) : null;
    const ac = live(s) && s.costCents && s.billing ? Math.round(s.costCents * PER_YEAR[s.billing]) : null;
    const windowCost = mc != null && mc > 0 ? (mc * WINDOW_DAYS) / (365 / 12) : null;
    const costPerHourCents = windowCost != null && u.min > 0 ? Math.round(windowCost / (u.min / 60)) : null;
    const qt = new Map<number, QueuedTitle>();
    for (const l of links) if (l.service_id === s.id && queued.has(l.media_id) && titleRows.has(l.media_id)) {
      const m = titleRows.get(l.media_id)!;
      qt.set(m.id, { mediaId: m.id, title: m.title, type: m.type, href: mediaHref(m), via: "access", verifiedAt: null });
    }
    for (const a of avail) if (a.service_name.toLowerCase() === s.name.toLowerCase() && queued.has(a.media_id) && !qt.has(a.media_id) && titleRows.has(a.media_id)) {
      const m = titleRows.get(a.media_id)!;
      qt.set(m.id, { mediaId: m.id, title: m.title, type: m.type, href: mediaHref(m), via: "availability", verifiedAt: a.verified_at });
    }
    const owned = links.filter((l) => l.service_id === s.id).length && (db.prepare(`SELECT COUNT(DISTINCT media_id) n FROM media_access WHERE service_id = ? AND access = 'owned'`).get(s.id) as { n: number }).n;
    const amb = ambiguous.get(s.id)?.size ?? 0;
    const note = u.min > 0
      ? `${Math.round(u.min / 6) / 10} h recorded in the last ${WINDOW_DAYS} days, from ${u.n} session${u.n === 1 ? "" : "s"} on titles linked only to ${s.name}.`
      : `No recorded time through ${s.name} in the last ${WINDOW_DAYS} days. Missing records ≠ unused: watching, playing or reading you didn't time isn't counted.`;
    base.details.push({ serviceId: s.id, name: s.name, status: s.status, access: s.access, monthlyCents: mc, annualCents: ac, currency: s.currency, recordedMin: Math.round(u.min), sessions: u.n, costPerHourCents, ambiguousTitles: amb, queuedTitles: [...qt.values()], owned: Number(owned) || 0, note });
    base.perService.push({ serviceId: s.id, name: s.name, recordedMin: Math.round(u.min), titles: s.titles, queued: qt.size, note });
  }

  // Suggestions: observations with their evidence. Never cancel/renew/buy buttons.
  const money = (c: number | null, cur: string | null) => (c == null ? "" : ` (${(c / 100).toFixed(2)} ${cur ?? ""})`.replace(" )", ")"));
  for (const r of base.renewals.slice(0, 5)) {
    const d = base.details.find((x) => x.serviceId === r.serviceId)!;
    const days = Math.round((Date.parse(r.on) - Date.parse(today)) / 86_400_000);
    base.suggestions.push({
      text: `${r.name} renews ${days === 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`}${money(r.cents, r.currency)}. ${d.queuedTitles.length ? `${d.queuedTitles.length} title${d.queuedTitles.length === 1 ? "" : "s"} you've queued or started ${d.queuedTitles.length === 1 ? "is" : "are"} on it.` : "Nothing you've queued is linked to it."} Worth a look before then; Specular won't change anything.`,
      href: "/services",
    });
  }
  for (const d of base.details) {
    if (d.status !== "active" && d.status !== "trial") continue;
    if (d.monthlyCents && d.recordedMin === 0 && d.queuedTitles.length === 0)
      base.suggestions.push({ text: `${d.name}: no recorded time in ${WINDOW_DAYS} days and nothing queued on it. Missing records ≠ unused, so only you can say whether it's still worth it.`, href: "/services" });
    if (d.status === "trial") base.suggestions.push({ text: `${d.name} is marked as a trial. Check when it turns into a paid plan.`, href: "/services" });
  }
  for (const s of base.staleRenewals) base.suggestions.push({ text: `${s.name}'s renewal date (${s.on}) has passed. Update it so reminders stay right.`, href: "/services" });
  if (base.monthly.length > 1 && !base.combined) base.suggestions.push({ text: `Spending is in ${base.monthly.map((m) => m.currency).join(", ")}. Set exchange rates to see one combined total; until then totals stay separate.` });
  base.state = "ok";
  return base;
}
