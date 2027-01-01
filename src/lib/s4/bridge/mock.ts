import crypto from "node:crypto";
import { getDb, type DB } from "../../db";
import { createConnection, disconnect, setScope } from "./connections";
import { handleEvents, handleFeed } from "./http";
import { allowedScopes, PROTOCOL_VERSION, type CounterpartApp } from "./protocol";
import { hashToken, sign } from "./tokens";

/**
 * Synthetic counterpart apps (MOCK). They build exactly the requests a real Ash HQ or Specular HQ
 * would send under the provisional protocol, so contract tests and the "synthetic test" button
 * exercise the real handlers. Nothing here contacts another app, and its data is fictional.
 */
export class MockCounterpart {
  constructor(public app: CounterpartApp, private token: string, private origin = "https://entertainment.example") {}
  private key = () => hashToken(this.token);
  headers(body: string, over: { ts?: number; nonce?: string; sig?: string } = {}) {
    const ts = String(Math.floor((over.ts ?? Date.now()) / 1000));
    const nonce = over.nonce ?? crypto.randomBytes(16).toString("base64url");
    return { "content-type": "application/json", authorization: `Bearer ${this.token}`, "x-bridge-protocol": PROTOCOL_VERSION, "x-bridge-timestamp": ts, "x-bridge-nonce": nonce, "x-bridge-signature": over.sig ?? sign(this.key(), ts, nonce, body) };
  }
  eventsRequest(events: unknown[] | unknown, over: Parameters<MockCounterpart["headers"]>[1] = {}) {
    const body = JSON.stringify(Array.isArray(events) ? { events } : events);
    return new Request(`${this.origin}/api/bridge/v1/events`, { method: "POST", headers: this.headers(body, over), body });
  }
  feedRequest(resource: string, cursor?: string | null, limit?: number, extra: Record<string, string> = {}) {
    const q = new URLSearchParams(extra);
    if (cursor) q.set("cursor", cursor);
    if (limit) q.set("limit", String(limit));
    return new Request(`${this.origin}/api/bridge/v1/feeds/${resource}?${q}`, { headers: { authorization: `Bearer ${this.token}`, "x-bridge-protocol": PROTOCOL_VERSION } });
  }
  /** Sprint 05: confirm a durable feed checkpoint (signed). */
  ackRequest(resource: string, checkpoint: string, over: Parameters<MockCounterpart["headers"]>[1] = {}) {
    const body = JSON.stringify({ checkpoint });
    return new Request(`${this.origin}/api/bridge/v1/feeds/${resource}/ack`, { method: "POST", headers: this.headers(body, over), body });
  }
  event(resource: string, id: string, data: unknown, o: { type?: "upsert" | "delete"; version?: string; lineage?: string[]; eventId?: string; origin?: string } = {}) {
    return {
      protocol: PROTOCOL_VERSION, event_id: o.eventId ?? `${this.app}-${crypto.randomUUID()}`, type: o.type ?? "upsert", resource, resource_id: id,
      origin_app: o.origin ?? this.app, lineage: o.lineage ?? [this.app], occurred_at: new Date().toISOString(), tz: "UTC", schema_version: "1", version: o.version ?? new Date().toISOString(), ...(o.type === "delete" ? {} : { data }),
    };
  }
}

/** Fictional sample data a mock Ash HQ / Specular HQ sends. */
export const MOCK_EVENTS = {
  leisure_window: [{ id: "ash-lw-1", data: { weekday: 5, start: "19:30", end: "22:30", tz: "UTC", note: "Fictional: Friday evening" } }, { id: "ash-lw-2", data: { weekday: 6, start: "14:00", end: "18:00", tz: "UTC" } }],
  vacation: [{ id: "ash-vac-1", data: { from: "2027-07-01", to: "2027-07-14", label: "Fictional summer break" } }],
  interest: [{ id: "ash-int-1", data: { name: "Space opera", weight: 0.8 } }],
  research_priority: [{ id: "shq-rp-1", data: { topic: "Fictional Saga", priority: "high", note: "Synthetic research topic" } }],
  availability: [{ id: "shq-av-1", data: { from: "2027-02-01T09:00:00Z", to: "2027-02-01T12:00:00Z", tz: "UTC" } }],
};

/** Fictional Sprint 05 sample data. */
export const MOCK_EVENTS_S5 = {
  shared_interest: [{ id: "ash-si-1", data: { name: "Fictional space opera nights", people: ["Sam"] } }],
  time_constraint: [{ id: "ash-tc-1", data: { kind: "no_sessions_after", time: "23:30", tz: "UTC", note: "Fictional: early start tomorrow" } }],
  research_request: [{ id: "shq-rr-1", data: { topic: "Fictional Saga audience", franchise: "Fictional Saga", priority: "medium", detail: "Synthetic request: what do fans rate highest?" } }],
  content_context: [{ id: "shq-cc-1", data: { topic: "Fictional Saga explainer", summary: "Synthetic context: a possible explainer series." } }],
};

/**
 * "Run synthetic test": creates a clearly labelled MOCK connection, grants it the scopes it needs,
 * sends fictional events through the real signed endpoint and pulls one feed. Leaves an honest trail
 * in sync history. Never contacts anything outside this process.
 */
export async function runSyntheticSync(db: DB = getDb()) {
  // One synthetic connection at a time: retire earlier ones (their fictional copies are removed).
  for (const { id } of db.prepare(`SELECT id FROM bridge_connection WHERE app = 'mock' AND status <> 'revoked'`).all() as { id: number }[]) disconnect(id, false, db);
  const { connection, token } = createConnection({ app: "mock", label: "Synthetic counterpart (mock)" }, db);
  for (const s of allowedScopes("mock").filter((s) => s.direction === "import" || s.resource === "stats")) setScope(connection.id, s.scope, true, db);
  const m = new MockCounterpart("mock", token);
  const events = Object.entries(MOCK_EVENTS).flatMap(([res, list]) => list.map((e) => m.event(res, e.id, e.data)));
  const loop = m.event("interest", "ash-int-echo", { name: "Echo" }, { lineage: ["mock", "entertainment_os"] });
  const sent = await (await handleEvents(m.eventsRequest([...events, loop]), db)).json();
  const feed = await (await handleFeed(m.feedRequest("stats"), "stats", db)).json();
  // Sprint 05 resources (fictional): shared interests (names only), a time constraint, Specular work items.
  const s5 = Object.entries(MOCK_EVENTS_S5).flatMap(([res, list]) => list.map((e) => m.event(res, e.id, e.data)));
  const sent5 = await (await handleEvents(m.eventsRequest(s5), db)).json();
  return { connectionId: connection.id, label: "mock", results: sent.results, sprint05Results: sent5.results, statsFeed: feed };
}
