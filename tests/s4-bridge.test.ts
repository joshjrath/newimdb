import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase, setDbForTests, type DB } from "@/lib/db";
import { createMedia } from "@/lib/repo/media";
import { createFranchise } from "@/lib/repo/eco/franchises";
import { createConnection, disconnect, rotateToken, setPaused, setScope, setWatchlistSelection, setOutboundToken } from "@/lib/s4/bridge/connections";
import { handleEvents, handleFeed, handleHello, handleDisconnect } from "@/lib/s4/bridge/http";
import { MockCounterpart, runSyntheticSync } from "@/lib/s4/bridge/mock";
import { resetRateLimits } from "@/lib/s4/bridge/auth";
import { researchSuggestions, leisureWindows } from "@/lib/s4/bridge/suggestions";
import { memoryShareChanged, deliverPending } from "@/lib/s4/bridge/outbox";
import { assertPublicHost, validateBaseUrl } from "@/lib/s4/bridge/urls";
import { decryptSecret, encryptSecret, hashToken, sign } from "@/lib/s4/bridge/tokens";
import { allowedScopes, negotiate } from "@/lib/s4/bridge/protocol";
import { bridgeStatus, history } from "@/lib/s4/bridge/status";
import { runAction } from "@/lib/eco/actions";

const fx = (f: string) => JSON.parse(readFileSync(path.join(__dirname, "fixtures/bridge", f), "utf8"));
const KEY = { BRIDGE_SECRET_KEY: "k".repeat(40) };
let db: DB;
beforeEach(() => {
  db = openDatabase(":memory:");
  setDbForTests(db);
  resetRateLimits();
});
function connect(app: "ash_hq" | "specular_hq" | "mock", scopes: string[] = []) {
  const { connection, token } = createConnection({ app }, db);
  for (const s of scopes) setScope(connection.id, s, true, db);
  return { id: connection.id, token, m: new MockCounterpart(app, token) };
}
const feed = async (m: MockCounterpart, r: string, cursor?: string | null, limit?: number) => {
  const res = handleFeed(m.feedRequest(r, cursor, limit), r, db);
  return { status: res.status, body: await res.json() };
};
const send = async (m: MockCounterpart, events: unknown[], over = {}) => {
  const res = await handleEvents(m.eventsRequest(events, over), db);
  return { status: res.status, body: await res.json() };
};
const count = (t: string) => (db.prepare(`SELECT COUNT(*) n FROM ${t}`).get() as { n: number }).n;
const memory = (uid: string, title: string, share: number) =>
  db.prepare(`INSERT INTO memory (uid, title, body, kind, date_precision, on_day, place, share_ash, created_at, updated_at) VALUES (?,?,?, 'cinema', 'day', '2026-05-01', 'Fictional Cinema, Secret Street 1', ?, '2026-05-02T00:00:00.000Z', '2026-05-02T00:00:00.000Z')`).run(uid, title, `Body of ${title}`, share);

describe("protocol basics (PROVISIONAL v0.1)", () => {
  it("negotiates versions and says it is provisional", async () => {
    expect(negotiate(["0.2", "0.1"])).toBe("0.1");
    expect(negotiate("9.9")).toBeNull();
    const ok = await handleHello(new Request("https://x.example/api/bridge/v1/hello?versions=0.1")).json();
    expect(ok).toMatchObject({ app: "entertainment_os", protocol: { chosen: "0.1", status: "provisional" } });
    expect(handleHello(new Request("https://x.example/api/bridge/v1/hello?versions=2.0")).status).toBe(406);
  });
  it("stores only the token hash; shows the token once", () => {
    const { token, id } = connect("ash_hq");
    const row = db.prepare(`SELECT * FROM bridge_connection WHERE id = ?`).get(id) as Record<string, unknown>;
    expect(JSON.stringify(row)).not.toContain(token);
    expect(row.inbound_token_hash).toBe(hashToken(token));
  });
  it("enforces the permission matrix: Specular HQ can never get memories, Ash HQ never research", () => {
    const shq = connect("specular_hq");
    expect(() => setScope(shq.id, "entertainment.memories.read", true, db)).toThrow(/can't be given/);
    const ash = connect("ash_hq");
    expect(() => setScope(ash.id, "entertainment.research.read", true, db)).toThrow(/can't be given/);
    // Sprint 05 (intentional): the matrix gained Specular HQ work-item imports (research_request, content_context).
    expect(allowedScopes("specular_hq").map((s) => s.resource).sort()).toEqual(["availability", "content_context", "franchises", "releases", "research", "research_priority", "research_request"]);
  });
  it("encrypts outbound tokens at rest and refuses without a key", () => {
    const e = encryptSecret("their-token-value-123456", KEY);
    expect(e).not.toContain("their-token");
    expect(decryptSecret(e, KEY)).toBe("their-token-value-123456");
    const { id } = connect("ash_hq");
    expect(() => setOutboundToken(id, "their-token-value-123456", db, {})).toThrow(/BRIDGE_SECRET_KEY/);
  });
});

describe("authorization", () => {
  it("scope enforcement: no scope → 403; granted → 200; revoked scope → 403 again", async () => {
    const { id, m } = connect("ash_hq");
    expect((await feed(m, "stats")).status).toBe(403);
    setScope(id, "entertainment.stats.read", true, db);
    expect((await feed(m, "stats")).status).toBe(200);
    setScope(id, "entertainment.stats.read", false, db);
    expect((await feed(m, "stats")).status).toBe(403);
    expect((await feed(m, "research")).status).toBe(403); // not an Ash resource at all
    expect((await feed(m, "arbitrary_sql")).status).toBe(404);
  });
  it("revocation, rotation, pausing and expiry take effect on the very next request", async () => {
    const a = connect("ash_hq", ["entertainment.stats.read"]);
    expect((await feed(a.m, "stats")).status).toBe(200);
    setPaused(a.id, true, db);
    expect((await feed(a.m, "stats")).status).toBe(403);
    setPaused(a.id, false, db);
    const { token } = rotateToken(a.id, db);
    expect((await feed(a.m, "stats")).body.code).toBe("unauthenticated");
    const fresh = new MockCounterpart("ash_hq", token);
    expect((await feed(fresh, "stats")).status).toBe(200);
    db.prepare(`UPDATE bridge_connection SET token_expires_at = '2000-01-01T00:00:00.000Z' WHERE id = ?`).run(a.id);
    expect((await feed(fresh, "stats")).body.code).toBe("expired");
    db.prepare(`UPDATE bridge_connection SET token_expires_at = NULL WHERE id = ?`).run(a.id);
    disconnect(a.id, true, db);
    expect((await feed(fresh, "stats")).status).toBe(401);
  });
  it("rate limits per connection", async () => {
    const a = connect("ash_hq", ["entertainment.stats.read"]);
    let last = 0;
    for (let i = 0; i < 121; i++) last = handleFeed(a.m.feedRequest("stats"), "stats", db).status;
    expect(last).toBe(429);
  });
});

describe("signed events: replay, idempotency, loops, conflicts, validation", () => {
  it("applies Ash HQ fixture events into separate imported copies only", async () => {
    const a = connect("ash_hq", ["life.leisure_windows.read", "life.vacations.read", "life.goals.entertainment.read"]);
    const before = { goal: count("goal"), plan: count("plan_event") };
    const r = await send(a.m, fx("ash-hq-events.json").events);
    expect(r.body.results.map((x: { status: string }) => x.status)).toEqual(["applied", "applied", "applied"]);
    expect(count("bridge_record")).toBe(3);
    expect({ goal: count("goal"), plan: count("plan_event") }).toEqual(before); // never written into your own records
    expect(leisureWindows(db)[0]).toMatchObject({ start: "19:00", end: "22:00", origin: "ash_hq" });
  });
  it("rejects forbidden resources and unexpected fields (imports are untrusted)", async () => {
    const a = connect("ash_hq", ["life.interests.read"]);
    const r = await send(a.m, fx("ash-hq-events.json").forbidden.map((f: { event: unknown }) => f.event));
    expect(r.body.results.map((x: { status: string; code: string }) => [x.status, x.code])).toEqual([["rejected", "resource"], ["rejected", "invalid"]]);
    expect(count("bridge_record")).toBe(0);
  });
  it("replay is rejected; stale timestamps and bad signatures too", async () => {
    const a = connect("ash_hq", ["life.interests.read"]);
    const ev = [a.m.event("interest", "i-1", { name: "Mecha" })];
    expect((await send(a.m, ev, { nonce: "n".repeat(20) })).status).toBe(200);
    expect((await send(a.m, ev, { nonce: "n".repeat(20) })).body.code).toBe("replay");
    expect((await send(a.m, ev, { ts: Date.now() - 10 * 60_000 })).body.code).toBe("stale");
    expect((await send(a.m, ev, { sig: sign("wrong", "1", "2", "3") })).body.code).toBe("signature");
  });
  it("idempotent re-delivery and stale-version conflicts", async () => {
    const a = connect("ash_hq", ["life.interests.read"]);
    const e1 = a.m.event("interest", "i-1", { name: "Mecha" }, { eventId: "ash-fixed-0001", version: "2027-01-02T00:00:00Z" });
    expect((await send(a.m, [e1])).body.results[0].status).toBe("applied");
    expect((await send(a.m, [e1])).body.results[0].status).toBe("duplicate");
    const old = a.m.event("interest", "i-1", { name: "Old" }, { version: "2026-01-01T00:00:00Z" });
    expect((await send(a.m, [old])).body.results[0].status).toBe("conflict");
    expect(JSON.parse((db.prepare(`SELECT data FROM bridge_record`).get() as { data: string }).data).name).toBe("Mecha");
    const del = a.m.event("interest", "i-1", null, { type: "delete", version: "2027-02-01T00:00:00Z" });
    expect((await send(a.m, [del])).body.results[0].status).toBe("applied");
    expect((db.prepare(`SELECT deleted_at FROM bridge_record`).get() as { deleted_at: string | null }).deleted_at).not.toBeNull();
  });
  it("loop prevention: events that already passed through this app are dropped", async () => {
    const a = connect("ash_hq", ["life.interests.read"]);
    const r = await send(a.m, [a.m.event("interest", "i-9", { name: "Echo" }, { lineage: ["ash_hq", "entertainment_os"] })]);
    expect(r.body.results[0].status).toBe("skipped");
    expect(count("bridge_record")).toBe(0);
  });
  it("an app can't relay another app's data or use scopes it lacks", async () => {
    const a = connect("ash_hq", ["life.interests.read"]);
    const r = await send(a.m, [a.m.event("interest", "i-2", { name: "X" }, { origin: "specular_hq" }), a.m.event("vacation", "v-1", { from: "2027-01-01", to: "2027-01-02" })]);
    expect(r.body.results.map((x: { code: string }) => x.code)).toEqual(["origin", "scope"]);
  });
});

describe("workflow: memory approved for sharing with Ash", () => {
  it("exports only approved memories, with minimal fields, and tombstones un-approval", async () => {
    const a = connect("ash_hq", ["entertainment.memories.read"]);
    memory("mem-approved", "Premiere night", 1);
    memory("mem-private", "Private memory", 0);
    const r = await feed(a.m, "memories");
    expect(r.body.items.map((i: { data: { title: string } }) => i.data.title)).toEqual(["Premiere night"]);
    const s = JSON.stringify(r.body);
    expect(s).not.toContain("Private memory");
    expect(s).not.toContain("Secret Street"); // places never leave
    db.prepare(`UPDATE memory SET share_ash = 0 WHERE uid = 'mem-approved'`).run();
    memoryShareChanged(db, "mem-approved", false);
    const r2 = await feed(a.m, "memories");
    expect(r2.body.items).toEqual([]);
    expect(r2.body.tombstones.map((t: { id: string }) => t.id)).toEqual(["eos:memory:mem-approved"]);
    // Specular HQ can't even be granted the scope.
    const shq = connect("specular_hq");
    expect((await feed(shq.m, "memories")).status).toBe(403);
  });
  it("never exports review text, ratings or shared-space sessions", async () => {
    const a = connect("ash_hq", ["entertainment.completed.read", "entertainment.activity.read"]);
    const t = createMedia({ type: "movie", metadata: { title: "Quiet Lantern" }, review: { status: "completed", rating: 2, body: "SECRET REVIEW TEXT" } });
    const sp = db.prepare(`INSERT INTO space (uid, name, created_at, updated_at) VALUES ('sp1', 'Movie night', 'x', 'x') RETURNING id`).get() as { id: number };
    db.prepare(`INSERT INTO activity_session (uid, media_id, kind, started_at, duration_min, note, space_id, also_personal, created_at, updated_at) VALUES ('s-shared', ?, 'watch', '2026-01-01T20:00:00Z', 100, 'with friends', ?, 0, 'x', '2026-01-01T22:00:00Z')`).run(t.id, sp.id);
    const c = JSON.stringify((await feed(a.m, "completions")).body);
    expect(c).toContain("Quiet Lantern");
    expect(c).not.toContain("SECRET REVIEW TEXT");
    expect(c).not.toMatch(/"rating"/);
    const act = JSON.stringify((await feed(a.m, "activity")).body);
    expect(act).not.toContain("s-shared");
    expect(act).not.toContain("with friends");
  });
  it("watchlists are exported only when you select them; cursors paginate", async () => {
    const a = connect("ash_hq", ["entertainment.watchlist.read", "entertainment.completed.read"]);
    expect((await feed(a.m, "watchlist")).body.notice).toMatch(/No watchlists/);
    for (let i = 0; i < 5; i++) createMedia({ type: "movie", metadata: { title: `Film ${i}` }, review: { status: "completed" } });
    const p1 = await feed(a.m, "completions", null, 2);
    const p2 = await feed(a.m, "completions", p1.body.next_cursor, 2);
    const p3 = await feed(a.m, "completions", p2.body.next_cursor, 2);
    const all = [...p1.body.items, ...p2.body.items, ...p3.body.items].map((i: { id: string }) => i.id);
    expect(new Set(all).size).toBe(5);
    expect(p3.body.next_cursor).toBeNull();
    expect((await feed(a.m, "completions", "garbage!!", 2)).status).toBe(400);
    setWatchlistSelection(a.id, { queue: true, lists: [] }, db);
    expect((await feed(a.m, "watchlist")).body.notice).toBeUndefined();
  });
});

describe("workflow: franchise release → research suggestion with no assignment", () => {
  it("suggests research and never assigns, schedules or notifies", async () => {
    const t = createMedia({ type: "movie", metadata: { title: "Starfall: Ember Tide" } });
    createFranchise({ name: "Starfall Saga", mediaIds: [t.id] });
    db.prepare(`INSERT INTO release_event (uid, media_id, kind, title, date, precision, status, created_at, updated_at) VALUES ('rel-1', ?, 'cinema', 'Cinema release', '2099-05-01', 'day', 'scheduled', 'x', 'x')`).run(t.id);
    const shq = connect("specular_hq", ["business.research_priorities.read", "entertainment.research.read"]);
    const before = { plan: count("plan_event"), queue: count("queue_item"), notif: count("notification"), goal: count("goal") };
    await send(shq.m, fx("specular-hq-events.json").events.slice(0, 1));
    const s = researchSuggestions(db);
    expect(s).toEqual([expect.objectContaining({ franchise: "Starfall Saga", title: "Starfall: Ember Tide", release: "2099-05-01", assignment: null })]);
    const r = await feed(shq.m, "research");
    const sug = r.body.items.filter((i: { type: string }) => i.type === "research_suggestion");
    expect(sug).toHaveLength(1);
    expect(sug[0].data).toMatchObject({ assignment: null, action: "none" });
    expect({ plan: count("plan_event"), queue: count("queue_item"), notif: count("notification"), goal: count("goal") }).toEqual(before);
  });
});

describe("SSRF and outbound delivery", () => {
  it("rejects non-HTTPS, private, metadata and credentialed URLs", async () => {
    for (const u of ["http://example.com", "https://10.0.0.5", "https://169.254.169.254/latest", "https://localhost:3000", "https://user:pw@example.com", "https://intranet", "https://[::1]/", "https://box.internal"]) expect(() => validateBaseUrl(u, {}), u).toThrow();
    expect(validateBaseUrl("https://ash.example.com/", {})).toBe("https://ash.example.com");
    expect(validateBaseUrl("http://localhost:4010", { BRIDGE_ALLOW_LOCALHOST: "1", NODE_ENV: "test" })).toBe("http://localhost:4010");
    expect(() => validateBaseUrl("http://localhost:4010", { BRIDGE_ALLOW_LOCALHOST: "1", NODE_ENV: "production" })).toThrow();
    const priv = (async () => [{ address: "192.168.1.9", family: 4 }]) as never;
    await expect(assertPublicHost("https://ash.example.com", {}, priv)).rejects.toThrow(/private network/);
    const pub = (async () => [{ address: "93.184.216.34", family: 4 }]) as never;
    await expect(assertPublicHost("https://ash.example.com", {}, pub)).resolves.toBeUndefined();
  });
  it("outbound is honestly unconfigured without a key, and delivers signed webhooks when configured", async () => {
    const { connection } = createConnection({ app: "ash_hq", baseUrl: "https://ash.example.com" }, db);
    setScope(connection.id, "entertainment.memories.read", true, db);
    memoryShareChanged(db, "m-1", true);
    expect((await deliverPending(connection.id, { db, env: {} })).state).toBe("unconfigured");
    setOutboundToken(connection.id, "ash-issued-token-abcdefghijkl", db, KEY);
    const calls: { url: string; headers: Record<string, string>; body: string }[] = [];
    // Sprint 05 (intentional): a bare 2xx is no longer delivery; the receiver must acknowledge the event
    // (event id + hash of what it received + outcome). The fake counterpart now answers with that ack.
    const fake = (async (url: string, init: RequestInit) => {
      calls.push({ url, headers: init.headers as Record<string, string>, body: String(init.body) });
      const ev = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ eventId: ev.event_id, payloadHash: createHash("sha256").update(String(init.body)).digest("hex"), outcome: "accepted" }), { status: 200 });
    }) as unknown as typeof fetch;
    const pub = (async () => [{ address: "93.184.216.34", family: 4 }]) as never;
    const r = await deliverPending(connection.id, { db, env: KEY, fetchImpl: fake, lookup: pub });
    expect(r).toMatchObject({ delivered: 1, state: "ok" });
    const h = calls[0].headers;
    expect(calls[0].url).toBe("https://ash.example.com/bridge/v1/events");
    expect(h["x-bridge-signature"]).toBe(sign(hashToken("ash-issued-token-abcdefghijkl"), h["x-bridge-timestamp"], h["x-bridge-nonce"], calls[0].body));
    expect(JSON.parse(calls[0].body).lineage).toEqual(["entertainment_os"]);
    expect((await deliverPending(connection.id, { db, env: KEY, fetchImpl: fake, lookup: pub })).delivered).toBe(0); // not sent twice
    const blocked = await deliverPending(connection.id, { db, env: KEY, fetchImpl: fake, lookup: (async () => [{ address: "10.1.1.1", family: 4 }]) as never });
    expect(blocked.state).toBe("blocked");
  });
});

describe("disconnect and history", () => {
  it("disconnect: you choose to keep or remove imported copies; your records untouched", async () => {
    const a = connect("ash_hq", ["life.interests.read"]);
    await send(a.m, [a.m.event("interest", "i-1", { name: "Noir" })]);
    const t = createMedia({ type: "movie", metadata: { title: "Mine" } });
    expect(disconnect(a.id, true, db)).toMatchObject({ keptCopies: 1, removedCopies: 0 });
    expect(count("bridge_record")).toBe(1);
    const b = connect("ash_hq", ["life.interests.read"]);
    await send(b.m, [b.m.event("interest", "i-2", { name: "Jazz" })]);
    expect(disconnect(b.id, false, db)).toMatchObject({ removedCopies: 1 });
    expect(db.prepare(`SELECT title FROM media WHERE id = ?`).get(t.id)).toEqual({ title: "Mine" });
  });
  it("the other app can disconnect from its side (signed), and it's in the history", async () => {
    const a = connect("ash_hq", ["entertainment.stats.read"]);
    await feed(a.m, "stats");
    const body = "{}";
    const res = await handleDisconnect(new Request("https://x.example/api/bridge/v1/disconnect", { method: "POST", headers: a.m.headers(body), body }), db);
    expect(res.status).toBe(200);
    expect((await feed(a.m, "stats")).status).toBe(401);
    const h = history(a.id, 1, db);
    expect(h.items.some((e) => (e as { type: string }).type === "feed.pull")).toBe(true);
    expect(bridgeStatus(db, {}).connections[0].state).toBe("revoked");
  });
  it("synthetic counterpart run is labelled mock and goes through the real handlers", async () => {
    const r = await runSyntheticSync(db);
    expect(r.label).toBe("mock");
    expect(r.results.filter((x: { status: string }) => x.status === "applied").length).toBe(6);
    expect(r.results.at(-1).status).toBe("skipped");
    expect(r.statsFeed.items[0].type).toBe("stats");
    expect(bridgeStatus(db, {}).connections[0].mock).toBe(true);
  });
  it("owner actions work through the action registry", () => {
    const c = runAction("bridge.create", { app: "specular_hq" }) as { token: string; connection: { id: number } };
    expect(c.token).toMatch(/^eosb_/);
    runAction("bridge.scope", { id: c.connection.id, scope: "entertainment.releases.read", granted: true });
    expect((runAction("bridge.status", {}) as { connections: { scopes: unknown[] }[] }).connections[0].scopes).toHaveLength(1);
    expect(() => runAction("bridge.create", { app: "evil_app" })).toThrow();
    expect(() => runAction("bridge.create", { app: "ash_hq", baseUrl: "http://10.0.0.1" })).toThrow(/HTTPS/);
  });
});
