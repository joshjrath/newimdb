import { getDb } from "../../db";
import { RepoError } from "../../errors";
import { audit } from "../audit";
import { all, camel, day, newUid, now, one, type Row } from "./util";
import { deleteUndoable } from "./exactDelete";

/**
 * Services you pay for or use: streaming, game subscriptions, stores/platforms, reading apps,
 * cinema passes. This is YOUR record: Specular never signs up, cancels, renews or buys anything,
 * and never contacts a service. Costs are in the currency you enter (never converted).
 */
export type ServiceCategory = "streaming" | "gaming" | "platform" | "reading" | "cinema" | "music" | "other";
export type Billing = "weekly" | "monthly" | "quarterly" | "yearly" | "once" | "free";
export interface Service {
  id: number;
  uid: string;
  name: string;
  category: ServiceCategory;
  costCents: number | null;
  currency: string | null;
  billing: Billing | null;
  renewsOn: string | null;
  status: "active" | "trial" | "paused" | "cancelled";
  access: "subscription" | "owned" | "shared" | "free";
  sharedWith: string | null;
  region: string | null;
  color: string | null;
  note: string;
  /** Titles you have access to through it (from media_access). */
  titles: number;
  /** Titles in your queue or in progress that it offers, as last verified by a provider. */
  availableQueued: number;
}
const map = (r: Row): Service => {
  const c = camel(r) as unknown as Service & { createdAt?: string; updatedAt?: string };
  delete c.createdAt;
  delete c.updatedAt;
  return { ...c, titles: Number(r.titles ?? 0), availableQueued: Number(r.available_queued ?? 0) };
};
const SQL = `SELECT s.*, (SELECT COUNT(DISTINCT media_id) FROM media_access a WHERE a.service_id = s.id) AS titles,
  (SELECT COUNT(DISTINCT av.media_id) FROM availability av WHERE lower(av.service_name) = lower(s.name) AND (av.media_id IN (SELECT media_id FROM queue_item) OR av.media_id IN (SELECT media_id FROM review WHERE status IN ('watching', 'plan')))) AS available_queued FROM service s`;
export const listServices = (db = getDb()): Service[] => all(db, `${SQL} ORDER BY s.status = 'cancelled', s.category, s.name COLLATE NOCASE`).map(map);
export function getService(id: number, db = getDb()): Service {
  const r = one(db, `${SQL} WHERE s.id = ?`, id);
  if (!r) throw new RepoError("not_found", "That service no longer exists.");
  return map(r);
}
export interface ServiceInput {
  name: string;
  category: ServiceCategory;
  costCents?: number | null;
  currency?: string | null;
  billing?: Billing | null;
  renewsOn?: string | null;
  status?: Service["status"];
  access?: Service["access"];
  sharedWith?: string | null;
  region?: string | null;
  color?: string | null;
  note?: string;
}
const COLS: Record<keyof ServiceInput, string> = { name: "name", category: "category", costCents: "cost_cents", currency: "currency", billing: "billing", renewsOn: "renews_on", status: "status", access: "access", sharedWith: "shared_with", region: "region", color: "color", note: "note" };
export function saveService(input: ServiceInput & { id?: number }, db = getDb()): Service {
  if (!input.name?.trim() && !input.id) throw new RepoError("invalid", "Give the service a name.");
  if (input.costCents != null && (input.costCents < 0 || !Number.isInteger(input.costCents))) throw new RepoError("invalid", "Cost must be a positive amount.");
  if (input.currency != null && !/^[A-Z]{3}$/.test(input.currency)) throw new RepoError("invalid", "Currency is a 3-letter code like USD or EUR.");
  const vals = (k: keyof ServiceInput, v: unknown) => (k === "renewsOn" ? day(v as string) : k === "name" ? String(v).trim().slice(0, 100) : v);
  if (input.id) {
    getService(input.id, db);
    const ent = (Object.entries(input) as [keyof ServiceInput, unknown][]).filter(([k, v]) => k in COLS && v !== undefined);
    if (ent.length) db.prepare(`UPDATE service SET ${ent.map(([k]) => `${COLS[k]} = ?`).join(", ")}, updated_at = ? WHERE id = ?`).run(...ent.map(([k, v]) => vals(k, v)), now(), input.id);
    audit(db, "update_service", "service", input.id, Object.keys(input));
    return getService(input.id, db);
  }
  const { id } = db
    .prepare(`INSERT INTO service (uid, name, category, cost_cents, currency, billing, renews_on, status, access, shared_with, region, color, note, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id`)
    .get(newUid(), vals("name", input.name), input.category, input.costCents ?? null, input.currency ?? null, input.billing ?? null, day(input.renewsOn), input.status ?? "active", input.access ?? "subscription", input.sharedWith ?? null, input.region ?? null, input.color ?? null, input.note ?? "", now(), now()) as { id: number };
  audit(db, "create_service", "service", id, { name: input.name });
  return getService(id, db);
}
/** Removing a service from your records leaves the titles' access entries, just unlinked. */
/** Deletes a service; titles linked to it keep their access records (unlinked). Undo re-links them. */
export function deleteService(id: number, db = getDb()) {
  const r = deleteUndoable(db, "service", { id }, "service");
  audit(db, "delete_service", "service", id, null);
  return r;
}

const PER_MONTH: Record<Billing, number> = { weekly: 52 / 12, monthly: 1, quarterly: 1 / 3, yearly: 1 / 12, once: 0, free: 0 };
/** Monthly cost per currency (never added across currencies), from active and trial services. */
export function monthlyCost(db = getDb()): { currency: string; cents: number; services: number }[] {
  const by = new Map<string, { cents: number; services: number }>();
  for (const s of listServices(db)) {
    if (s.status === "cancelled" || s.status === "paused" || !s.costCents || !s.billing) continue;
    const k = s.currency ?? "—";
    const v = by.get(k) ?? { cents: 0, services: 0 };
    v.cents += Math.round(s.costCents * PER_MONTH[s.billing]);
    v.services++;
    by.set(k, v);
  }
  return [...by].map(([currency, v]) => ({ currency, ...v }));
}
/** Renewals coming up in the next `days` days (a reminder only; nothing is ever renewed or cancelled). */
export function upcomingRenewals(days = 30, db = getDb(), today = new Date().toISOString().slice(0, 10)) {
  const end = new Date(Date.parse(today) + days * 86_400_000).toISOString().slice(0, 10);
  return listServices(db).filter((s) => s.renewsOn && s.status !== "cancelled" && s.renewsOn >= today && s.renewsOn <= end).sort((a, b) => a.renewsOn!.localeCompare(b.renewsOn!));
}

export interface AvailabilityRow {
  source: string;
  serviceName: string;
  offer: string;
  region: string;
  url: string | null;
  verifiedAt: string;
  /** You've recorded this service as one you have (name match). */
  yours: boolean;
}
/** Where to get a title, as last verified, with the verification date always shown. */
export function availabilityFor(mediaId: number, db = getDb()): AvailabilityRow[] {
  const mine = new Set(listServices(db).filter((s) => s.status !== "cancelled").map((s) => s.name.toLowerCase()));
  return all<{ source: string; service_name: string; offer: string; region: string; url: string | null; verified_at: string }>(db, `SELECT * FROM availability WHERE media_id = ? ORDER BY offer, service_name`, mediaId).map((r) => ({
    source: r.source, serviceName: r.service_name, offer: r.offer, region: r.region, url: r.url, verifiedAt: r.verified_at, yours: mine.has(r.service_name.toLowerCase()),
  }));
}
export function recordAvailability(mediaId: number, source: string, rows: { serviceName: string; offer: string; region?: string; url?: string | null }[], db = getDb()) {
  db.transaction(() => {
    db.prepare(`DELETE FROM availability WHERE media_id = ? AND source = ?`).run(mediaId, source);
    const ins = db.prepare(`INSERT OR REPLACE INTO availability (media_id, source, service_name, offer, region, url, verified_at) VALUES (?,?,?,?,?,?,?)`);
    for (const r of rows) ins.run(mediaId, source, r.serviceName, r.offer, r.region ?? "", r.url ?? null, now());
  })();
}
