// Sprint 05 — Ecosystem Bridge: permission enforcement, acknowledgements, change-log feeds,
// relay prevention, Ash HQ leisure → planner (Workflow F), Specular HQ research (Workflow G),
// revocation with pending events (Workflow I), interruption/resume (Workflow H).
// ALL DATA IS FICTIONAL. Counterparts are synthetic (src/lib/s5/bridge/counterpart.ts); nothing real is contacted.
import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase, setDbForTests, type DB } from "@/lib/db";
import { createMedia, getMedia, updateMedia } from "@/lib/repo/media";
import { createFranchise } from "@/lib/repo/eco/franchises";
import { arrangeQueue, dequeue, enqueue } from "@/lib/repo/eco/queue";
import { createConnection, disconnect, setOutboundToken, setPaused, setScope, setWatchlistSelection } from "@/lib/s4/bridge/connections";
import { handleEvents, handleFeed, handleFeedAck } from "@/lib/s4/bridge/http";
import { MockCounterpart } from "@/lib/s4/bridge/mock";
import { resetRateLimits } from "@/lib/s4/bridge/auth";
import { deliverPending, memoryShareChanged, queueChange } from "@/lib/s4/bridge/outbox";
import { leisureWindows } from "@/lib/s4/bridge/suggestions";
import { bridgeStatus, history } from "@/lib/s4/bridge/status";
import { authorizedBridgeRecords, copiesWithState, relayAllowed, setRetention } from "@/lib/s5/bridge/permissions";
import { SyntheticMirror, SyntheticReceiver, type FeedPageLike } from "@/lib/s5/bridge/counterpart";
import { noteBridgeChange } from "@/lib/s5/bridge/changes";
import { activeLeisureWindows, leisureHint } from "@/lib/s5/bridge/leisure";
import { approveResearch, specularWorkItems, unapproveResearch } from "@/lib/s5/bridge/research";
import { plan } from "@/lib/intel/planner";
import { runAction } from "@/lib/eco/actions";
import { approveJournalExcerpt, createJournalEntry, deleteJournalEntry } from "@/lib/s5/journal/entries";
import { undoDelete } from "@/lib/repo/eco/exactDelete";

const KEY = { BRIDGE_SECRET_KEY: "k".repeat(40) };
const PUBLIC = (async () => [{ address: "93.184.216.34", family: 4 }]) as never;
let db: DB;
beforeEach(() => {
  db = openDatabase(":memory:");
  setDbForTests(db);
  resetRateLimits();
});
const count = (sql: string, ...a: unknown[]) => (db.prepare(sql).get(...a) as { n: number }).n;
function connect(app: "ash_hq" | "specular_hq", scopes: string[] = [], baseUrl?: string) {
  const { connection, token } = createConnection({ app, baseUrl }, db);
  for (const s of scopes) setScope(connection.id, s, true, db);
  return { id: connection.id, token, m: new MockCounterpart(app, token) };
}
/** A connection with outbound delivery configured to an in-process synthetic receiver. */
function outbound(app: "ash_hq" | "specular_hq", scopes: string[]) {
  const c = connect(app, scopes, `https://${app.replace("_", "-")}.example.com`);
  const issued = `${app}-issued-token-abcdefghijkl`;
  setOutboundToken(c.id, issued, db, KEY);
  const rx = new SyntheticReceiver(app, issued);
  const deliver = (over: { now?: number } = {}) => deliverPending(c.id, { db, env: KEY, transport: rx.transport(), lookup: PUBLIC, ...over });
  return { ...c, rx, deliver };
}
const send = async (m: MockCounterpart, events: unknown[], over = {}) => {
  const res = await handleEvents(m.eventsRequest(events, over), db);
  return { status: res.status, body: await res.json() };
};
const memory = (uid: string, title: string, share: number) =>
  db.prepare(`INSERT INTO memory (uid, title, body, kind, date_precision, on_day, place, share_ash, created_at, updated_at) VALUES (?,?,?, 'cinema', 'day', '2026-05-01', 'Fictional Place', ?, '2026-05-02T00:00:00.000Z', '2026-05-02T00:00:00.000Z')`).run(uid, title, `Body of ${title}`, share);
const outEvents = (id: number) => db.prepare(`SELECT status, error, scope FROM bridge_event WHERE connection_id = ? AND direction = 'out' AND type IN ('upsert','delete') ORDER BY id`).all(id) as { status: string; error: string | null; scope: string | null }[];

// ------------------------------------------------------------------------------------------------
describe("1.2 permission enforcement — Workflow I: revocation with pending events", () => {
  it("revoking a scope cancels its queued events; they are never sent", async () => {
    const a = outbound("ash_hq", ["entertainment.memories.read", "entertainment.stats.read"]);
    memory("m-1", "Fictional premiere", 1);
    memoryShareChanged(db, "m-1", true);
    expect(outEvents(a.id)).toEqual([{ status: "pending", error: null, scope: "entertainment.memories.read" }]);
    const r = setScope(a.id, "entertainment.memories.read", false, db);
    expect(r.effects.cancelled).toBe(1);
    expect(outEvents(a.id)[0]).toMatchObject({ status: "cancelled" });
    expect(outEvents(a.id)[0].error).toMatch(/revoked before delivery/);
    const d = await a.deliver();
    expect(d.delivered).toBe(0);
    expect(a.rx.requests).toBe(0);
    // Re-granting does not resurrect cancelled events.
    setScope(a.id, "entertainment.memories.read", true, db);
    await a.deliver();
    expect(a.rx.requests).toBe(0);
    // It shows in history with a plain explanation.
    const h = history(a.id, 1, db, "cancelled");
    expect(h.items[0]).toMatchObject({ status: "cancelled" });
    expect(h.items[0].explained).toMatch(/Never sent/);
    expect(bridgeStatus(db, KEY).connections[0].queue.cancelled).toBe(1);
  });
  it("permissions are rechecked in the claim transaction, even if a revoke bypassed the normal path", async () => {
    const a = outbound("ash_hq", ["entertainment.memories.read"]);
    memoryShareChanged(db, "m-2", true);
    db.prepare(`UPDATE bridge_scope SET revoked_at = ? WHERE connection_id = ?`).run(new Date().toISOString(), a.id); // raw revoke: no hook ran
    expect(outEvents(a.id)[0].status).toBe("pending");
    const d = await a.deliver();
    expect(d).toMatchObject({ delivered: 0, cancelled: 1 });
    expect(a.rx.requests).toBe(0);
    expect(outEvents(a.id)[0].status).toBe("cancelled");
  });
  it("pausing suspends; resuming releases (or cancels if the scope went meanwhile)", async () => {
    const a = outbound("ash_hq", ["entertainment.memories.read", "entertainment.recommendations.read"]);
    memoryShareChanged(db, "m-3", true);
    queueChange(db, "recommendations", "eos:recommendation:x", "upsert", { title: "Fictional" });
    expect(setPaused(a.id, true, db).effects.suspended).toBe(2);
    expect((await a.deliver()).state).toBe("paused");
    expect(a.rx.requests).toBe(0);
    // The scope for one of them is revoked while paused.
    setScope(a.id, "entertainment.recommendations.read", false, db);
    const res = setPaused(a.id, false, db).effects;
    expect(res).toMatchObject({ released: 1 });
    expect(outEvents(a.id).map((e) => e.status)).toEqual(["pending", "cancelled"]);
    expect((await a.deliver()).delivered).toBe(1);
    expect(a.rx.applied).toHaveLength(1);
  });
  it("disconnect cancels everything queued and the connection never syncs again", async () => {
    const a = outbound("ash_hq", ["entertainment.memories.read", "entertainment.stats.read"]);
    memoryShareChanged(db, "m-4", true);
    const r = disconnect(a.id, true, db);
    expect(r.cancelledEvents).toBe(1);
    expect((await a.deliver()).state).toBe("inactive");
    expect(handleFeed(a.m.feedRequest("stats"), "stats", db).status).toBe(401);
    expect((await send(a.m, [a.m.event("interest", "i-1", { name: "X" })])).status).toBe(401);
  });
});

describe("1.2 imported copies: actively authorised vs retained historical", () => {
  it("revoking one scope withdraws only its copies, immediately; retention decides what stays", async () => {
    const a = connect("ash_hq", ["life.leisure_windows.read", "life.vacations.read"]);
    await send(a.m, [a.m.event("leisure_window", "lw-1", { weekday: 5, start: "19:00", end: "22:00", tz: "UTC" }), a.m.event("vacation", "v-1", { from: "2027-07-01", to: "2027-07-10" })]);
    expect(authorizedBridgeRecords("leisure_window", db)).toHaveLength(1);
    expect(leisureWindows(db)).toHaveLength(1);
    setScope(a.id, "life.leisure_windows.read", false, db);
    expect(authorizedBridgeRecords("leisure_window", db)).toEqual([]);
    expect(leisureWindows(db)).toEqual([]);
    expect(authorizedBridgeRecords("vacation", db)).toHaveLength(1); // independent of the other scope
    const st = copiesWithState(a.id, db);
    expect(st.counts).toMatchObject({ active: 1, retained: 1 });
    expect(st.items.find((x) => x.kind === "leisure_window")!.state).toBe("retained");
    // Hide, then delete.
    setRetention(a.id, "hide", db);
    expect(copiesWithState(a.id, db).counts).toMatchObject({ active: 1, hidden: 1, retained: 0 });
    expect(copiesWithState(a.id, db).items.some((x) => x.kind === "leisure_window")).toBe(false);
    setRetention(a.id, "delete", db);
    expect(count(`SELECT COUNT(*) n FROM bridge_record WHERE kind = 'leisure_window'`)).toBe(0);
    // With 'delete' chosen, a later revoke removes copies at once.
    setScope(a.id, "life.vacations.read", false, db);
    expect(count(`SELECT COUNT(*) n FROM bridge_record`)).toBe(0);
  });
  it("re-granting doesn't reactivate withdrawn copies until the other app sends them again; paused connections' copies aren't used", async () => {
    const a = connect("ash_hq", ["life.interests.read"]);
    await send(a.m, [a.m.event("interest", "i-1", { name: "Noir" }, { version: "2027-01-01T00:00:00Z" })]);
    setScope(a.id, "life.interests.read", false, db);
    setScope(a.id, "life.interests.read", true, db);
    expect(authorizedBridgeRecords("interest", db)).toEqual([]);
    await send(a.m, [a.m.event("interest", "i-1", { name: "Noir" }, { version: "2027-01-02T00:00:00Z" })]);
    expect(authorizedBridgeRecords("interest", db)).toHaveLength(1);
    setPaused(a.id, true, db);
    expect(authorizedBridgeRecords("interest", db)).toEqual([]);
  });
  it("even a copy whose flag is stale is refused by the live scope check", async () => {
    const a = connect("ash_hq", ["life.interests.read"]);
    await send(a.m, [a.m.event("interest", "i-1", { name: "Noir" })]);
    db.prepare(`UPDATE bridge_scope SET revoked_at = 'x' WHERE connection_id = ?`).run(a.id); // raw revoke, flag left at 1
    expect(count(`SELECT COUNT(*) n FROM bridge_record WHERE authorized = 1`)).toBe(1);
    expect(authorizedBridgeRecords("interest", db)).toEqual([]);
  });
});

// ------------------------------------------------------------------------------------------------
describe("1.3 acknowledgements: a 2xx or 409 is not delivery", () => {
  const setup = () => {
    const a = outbound("ash_hq", ["entertainment.memories.read"]);
    memoryShareChanged(db, "m-ack", true);
    return a;
  };
  for (const b of ["bare200", "bare409", "wrong-hash", "wrong-id", "error500"] as const) {
    it(`${b} → failed with a retry scheduled`, async () => {
      const a = setup();
      a.rx.behaviour = b;
      const now = Date.now();
      const r = await a.deliver({ now });
      expect(r).toMatchObject({ delivered: 0, failed: 1 });
      const e = db.prepare(`SELECT status, attempts, next_attempt_at, error FROM bridge_event WHERE connection_id = ? AND direction = 'out'`).get(a.id) as { status: string; attempts: number; next_attempt_at: string; error: string };
      expect(e.status).toBe("failed");
      expect(e.attempts).toBe(1);
      expect(Date.parse(e.next_attempt_at)).toBe(now + 60_000);
      // Not retried before it is due; retried after.
      expect((await a.deliver({ now: now + 1000 })).failed).toBe(0);
      a.rx.behaviour = "ack";
      expect((await a.deliver({ now: now + 61_000 })).delivered).toBe(1);
      expect((db.prepare(`SELECT status, ack FROM bridge_event WHERE connection_id = ? AND direction = 'out'`).get(a.id) as { status: string; ack: string }).status).toBe("acknowledged");
    });
  }
  it("rejected and conflict outcomes are final (not retried), and visible", async () => {
    const a = setup();
    a.rx.behaviour = "reject";
    expect((await a.deliver()).rejected).toBe(1);
    expect(outEvents(a.id)[0]).toMatchObject({ status: "rejected", error: "synthetic rejection" });
    a.rx.behaviour = "ack";
    expect((await a.deliver({ now: Date.now() + 10 * 3_600_000 })).delivered).toBe(0);
    const b = outbound("ash_hq", ["entertainment.memories.read"]);
    memoryShareChanged(db, "m-c", true);
    b.rx.behaviour = "conflict";
    expect((await b.deliver()).conflicts).toBeGreaterThanOrEqual(1);
  });
  it("a crash after sending is safe: the retry is acknowledged as already_applied, processed once", async () => {
    const a = setup();
    await a.deliver();
    db.prepare(`UPDATE bridge_event SET status = 'pending', next_attempt_at = NULL WHERE connection_id = ?`).run(a.id); // simulate lost ack bookkeeping
    const r = await a.deliver();
    expect(r.delivered).toBe(1);
    expect(outEvents(a.id)[0].status).toBe("already_applied");
    expect(a.rx.applied).toHaveLength(1);
  });
  it("gives up after the maximum attempts and says so", async () => {
    const a = setup();
    a.rx.behaviour = "bare200";
    let t = Date.now();
    for (let i = 0; i < 8; i++) {
      await a.deliver({ now: t });
      t += 7 * 3_600_000;
    }
    const e = db.prepare(`SELECT attempts, next_attempt_at, error FROM bridge_event WHERE connection_id = ? AND direction = 'out'`).get(a.id) as { attempts: number; next_attempt_at: string | null; error: string };
    expect(e.attempts).toBe(8);
    expect(e.next_attempt_at).toBeNull();
    expect(e.error).toMatch(/Gave up after 8 attempts/);
  });
});

describe("1.3 event-id reuse and inbound acknowledgements", () => {
  it("inbound: same id + same content = already_applied; same id + different content = rejected", async () => {
    const a = connect("ash_hq", ["life.interests.read"]);
    const ev = a.m.event("interest", "i-1", { name: "Mecha" }, { eventId: "ash-fixed-reuse-1", version: "2027-01-01T00:00:00Z" });
    const r1 = await send(a.m, [ev]);
    expect(r1.body.results[0].ack).toEqual({ eventId: "ash-fixed-reuse-1", payloadHash: createHash("sha256").update(JSON.stringify(ev)).digest("hex"), outcome: "accepted" });
    const r2 = await send(a.m, [ev]);
    expect(r2.body.results[0].ack.outcome).toBe("already_applied");
    const changed = { ...ev, data: { name: "Different" } };
    const r3 = await send(a.m, [changed]);
    expect(r3.body.results[0]).toMatchObject({ status: "rejected", code: "event_id_reuse" });
    expect(r3.body.results[0].ack.outcome).toBe("rejected");
    expect(JSON.parse((db.prepare(`SELECT data FROM bridge_record`).get() as { data: string }).data).name).toBe("Mecha");
  });
  it("a single-event POST carries its acknowledgement at the top level", async () => {
    const a = connect("ash_hq", ["life.interests.read"]);
    const ev = a.m.event("interest", "i-2", { name: "Jazz" });
    const res = await handleEvents(a.m.eventsRequest(ev), db);
    const body = await res.json();
    expect(body).toMatchObject({ eventId: ev.event_id, outcome: "accepted" });
    expect(body.payloadHash).toBe(createHash("sha256").update(JSON.stringify(ev)).digest("hex"));
  });
  it("outbound: the counterpart detects reuse of an event id with different content", async () => {
    const a = outbound("ash_hq", ["entertainment.memories.read"]);
    memoryShareChanged(db, "m-r", true);
    await a.deliver();
    const e = db.prepare(`SELECT id FROM bridge_event WHERE connection_id = ? AND direction = 'out'`).get(a.id) as { id: number };
    db.prepare(`UPDATE bridge_event SET status = 'pending', payload = '{"id":"tampered"}', next_attempt_at = NULL WHERE id = ?`).run(e.id);
    const r = await a.deliver();
    expect(r.rejected).toBe(1);
    expect(outEvents(a.id)[0].error).toMatch(/reused/);
  });
  it("inbound rate limiting applies to events too", async () => {
    const a = connect("ash_hq", ["life.interests.read"]);
    let last = 0;
    for (let i = 0; i < 121; i++) last = (await handleEvents(a.m.eventsRequest([a.m.event("interest", `i-${i}`, { name: "N" })]), db)).status;
    expect(last).toBe(429);
  });
});

// ------------------------------------------------------------------------------------------------
describe("1.3 change-log feeds — Workflow H: interruption, resume, old edits, removals, reorders", () => {
  function mirrorFor(m: MockCounterpart, resource: string) {
    const fetchPage = async (q: Record<string, string>) => {
      const res = handleFeed(m.feedRequest(resource, null, undefined, q), resource, db);
      const body = await res.json();
      if (res.status !== 200) throw new Error(`${res.status} ${JSON.stringify(body)}`);
      return body as FeedPageLike;
    };
    const ack = async (checkpoint: string) => {
      const res = await handleFeedAck(m.ackRequest(resource, checkpoint), resource, db);
      if (res.status !== 200) throw new Error(`ack ${res.status}`);
    };
    return new SyntheticMirror(fetchPage, ack);
  }
  const noDupes = (xs: string[]) => expect(new Set(xs).size).toBe(xs.length);

  it("watchlist: snapshot interrupted → resumed; reorder, removal and a renamed old title sync once each", async () => {
    const a = connect("ash_hq", ["entertainment.watchlist.read"]);
    setWatchlistSelection(a.id, { queue: true, lists: [] }, db);
    const ids = ["Alpha", "Bravo", "Charlie", "Delta", "Echo"].map((t) => createMedia({ type: "movie", metadata: { title: `Fictional ${t}` } }).id);
    for (const id of ids) enqueue(id, "normal", {}, db);
    const mirror = mirrorFor(a.m, "watchlist");
    await expect(mirror.sync({ limit: 2, interruptAfterPages: 1 })).rejects.toThrow(/interruption/);
    expect(mirror.checkpoint).toBeNull(); // page cursors are never stored as checkpoints
    expect(await mirror.sync({ limit: 2 })).toMatchObject({ mode: "snapshot", pages: 3 });
    expect(mirror.items.size).toBe(5);
    noDupes(mirror.processed);

    // Changes: reorder, remove one, rename an OLD title (created long ago, edited today).
    db.prepare(`UPDATE media SET created_at = '2019-01-01T00:00:00.000Z', updated_at = '2019-01-01T00:00:00.000Z' WHERE id = ?`).run(ids[0]);
    db.prepare(`UPDATE queue_item SET updated_at = '2019-01-01T00:00:00.000Z' WHERE media_id = ?`).run(ids[0]);
    await new Promise((r) => setTimeout(r, 5));
    arrangeQueue({ lanes: { normal: [ids[4], ids[3], ids[2], ids[1], ids[0]] } }, null, db);
    dequeue(ids[2], null, db);
    updateMedia(ids[0], { version: getMedia(ids[0], db)!.version, metadata: { title: "Fictional Alpha (Director's Cut)" } }, db);
    const before = mirror.processed.length;
    await expect(mirror.sync({ limit: 2, interruptAfterPages: 1 })).rejects.toThrow();
    const cp = mirror.checkpoint;
    await mirror.sync({ limit: 2 }); // resumes from the acknowledged checkpoint
    expect(mirror.checkpoint).not.toBe(cp);
    const delta = mirror.processed.slice(before);
    noDupes(delta);
    expect(delta.filter((x) => x.startsWith("delete"))).toHaveLength(1);
    expect(mirror.items.size).toBe(4);
    const alpha = [...mirror.items.values()].find((i) => (i.data as { title: { title: string } }).title.title.startsWith("Fictional Alpha"))!;
    expect((alpha.data as { title: { title: string }; position: number }).title.title).toBe("Fictional Alpha (Director's Cut)");
    // Reorder reached the mirror: Echo is first now.
    const echo = [...mirror.items.values()].find((i) => (i.data as { title: { title: string } }).title.title === "Fictional Echo")!;
    expect((echo.data as { position: number }).position).toBe(0);
    // A quiet round processes nothing (idempotent).
    const n = mirror.processed.length;
    await mirror.sync();
    expect(mirror.processed.length).toBe(n);
    // The mirror equals a fresh snapshot.
    const fresh = mirrorFor(a.m, "watchlist");
    await fresh.sync();
    expect([...mirror.items.keys()].sort()).toEqual([...fresh.items.keys()].sort());
    expect([...mirror.items.values()].map((i) => i.version).sort()).toEqual([...fresh.items.values()].map((i) => i.version).sort());
    // The owner's acknowledged checkpoint is visible.
    expect(bridgeStatus(db, {}).connections[0].checkpoints[0]).toMatchObject({ resource: "watchlist", snapshotComplete: true });
  });

  it("unsharing a watchlist sends removals only for that connection, never revealing unshared lists", async () => {
    const a = connect("ash_hq", ["entertainment.watchlist.read"]);
    const b = connect("ash_hq", ["entertainment.watchlist.read"]);
    setWatchlistSelection(a.id, { queue: true, lists: [] }, db);
    const t = createMedia({ type: "movie", metadata: { title: "Fictional Queue Film" } }).id;
    enqueue(t, "normal", {}, db);
    const ma = mirrorFor(a.m, "watchlist"), mb = mirrorFor(b.m, "watchlist");
    await ma.sync();
    await mb.sync();
    expect(ma.items.size).toBe(1);
    expect(mb.items.size).toBe(0);
    setWatchlistSelection(a.id, { queue: false, lists: [] }, db);
    dequeue(t, null, db);
    const pageB = await (handleFeed(b.m.feedRequest("watchlist", null, undefined, { mode: "changes", since: mb.checkpoint! }), "watchlist", db)).json();
    expect(pageB.tombstones).toEqual([]); // b never saw it: nothing revealed
    await ma.sync();
    expect(ma.items.size).toBe(0);
  });

  it("memories and journal excerpts: withdrawn approval → tombstone; only the excerpt ever leaves", async () => {
    const a = connect("ash_hq", ["entertainment.memories.read", "entertainment.journal_excerpts.read"]);
    memory("mem-1", "Fictional night", 1);
    const now = new Date().toISOString();
    const ins = db.prepare(`INSERT INTO journal_entry (uid, title, body, entry_date, share_excerpt, share_approved_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?) RETURNING id`);
    const j1 = (ins.get("je-1", "SECRET TITLE", "SECRET BODY never shared", "2026-12-24", "Fictional: the finale made me cry.", now, now, now) as { id: number }).id;
    ins.get("je-2", "Private", "Private body", "2026-12-25", "Not approved excerpt", null, now, now);
    const mm = mirrorFor(a.m, "memories"), mj = mirrorFor(a.m, "journal_excerpt");
    await mm.sync();
    await mj.sync();
    expect(mm.items.size).toBe(1);
    expect([...mj.items.values()].map((i) => i.data)).toEqual([{ excerpt: "Fictional: the finale made me cry.", entry_date: "2026-12-24", date_precision: "day", approved_at: now, titles: [] }]);
    const txt = JSON.stringify([...mj.items.values()]);
    expect(txt).not.toMatch(/SECRET|Not approved/);
    // Withdraw both (the JOURNAL area calls noteBridgeChange exactly like this).
    db.prepare(`UPDATE memory SET share_ash = 0 WHERE uid = 'mem-1'`).run();
    memoryShareChanged(db, "mem-1", false);
    db.prepare(`UPDATE journal_entry SET share_approved_at = NULL WHERE id = ?`).run(j1);
    noteBridgeChange("journal_excerpt", j1, "delete", db);
    await mm.sync();
    await mj.sync();
    expect(mm.items.size).toBe(0);
    expect(mj.items.size).toBe(0);
    expect(mj.processed.at(-1)).toBe("delete eos:journal_excerpt:je-1");
  });

  it("journal (real JOURNAL functions): delete → tombstone; restore from Recently Deleted → excerpt returns", async () => {
    const a = connect("ash_hq", ["entertainment.journal_excerpts.read"]);
    const e = createJournalEntry({ title: "Fictional evening", body: "Private words. The finale was wonderful.", entryDate: "2026-12-30", datePrecision: "day" }, db);
    approveJournalExcerpt(e.id, "The finale was wonderful.", true, db);
    const m = mirrorFor(a.m, "journal_excerpt");
    await m.sync();
    expect([...m.items.values()].map((i) => (i.data as { excerpt: string }).excerpt)).toEqual(["The finale was wonderful."]);
    const { undoToken } = deleteJournalEntry(e.id, db);
    await m.sync();
    expect(m.items.size).toBe(0);
    await new Promise((r) => setTimeout(r, 5));
    undoDelete(db, undoToken!); // exact restore: same id, same timestamps, no change-log row
    await m.sync();
    expect(m.items.size).toBe(1);
    expect(JSON.stringify([...m.items.values()])).not.toContain("Private words");
  });

  it("completions: an old record edited today syncs today; un-completing becomes a tombstone", async () => {
    const a = connect("ash_hq", ["entertainment.completed.read"]);
    const t = createMedia({ type: "movie", metadata: { title: "Fictional Old Film" }, review: { status: "completed" } });
    db.prepare(`UPDATE review SET updated_at = '2018-01-01T00:00:00.000Z' WHERE media_id = ?`).run(t.id);
    db.prepare(`UPDATE media SET updated_at = '2018-01-01T00:00:00.000Z' WHERE id = ?`).run(t.id);
    const m = mirrorFor(a.m, "completions");
    await m.sync();
    updateMedia(t.id, { version: getMedia(t.id, db)!.version, review: { watchedOn: "2018-03-04" } }, db);
    await m.sync();
    expect((m.items.get(`eos:completion:${t.uid}`)!.data as { completed_on: string }).completed_on).toBe("2018-03-04");
    updateMedia(t.id, { version: getMedia(t.id, db)!.version, review: { status: "watching" } }, db);
    await m.sync();
    expect(m.items.size).toBe(0);
  });

  it("cursors and checkpoints: bound to the connection, tamper-evident, short-lived; since=acked", async () => {
    const a = connect("ash_hq", ["entertainment.completed.read"]);
    const b = connect("ash_hq", ["entertainment.completed.read"]);
    for (let i = 0; i < 3; i++) createMedia({ type: "movie", metadata: { title: `Fictional ${i}` }, review: { status: "completed" } });
    const get = async (m: MockCounterpart, q: Record<string, string>) => {
      const r = handleFeed(m.feedRequest("completions", null, undefined, q), "completions", db);
      return { status: r.status, body: await r.json() };
    };
    expect((await get(a.m, { mode: "changes" })).body.code).toBe("no_checkpoint");
    const p1 = await get(a.m, { mode: "snapshot", limit: "2" });
    expect(p1.body.end_of_feed).toBe(false);
    expect(p1.body.checkpoint).toBeNull();
    expect((await get(b.m, { mode: "snapshot", cursor: p1.body.next_cursor })).status).toBe(400); // another connection's cursor
    const p2 = await get(a.m, { mode: "snapshot", cursor: p1.body.next_cursor, limit: "2" });
    expect(p2.body.end_of_feed).toBe(true);
    const cp: string = p2.body.checkpoint;
    expect((await get(a.m, { mode: "changes", since: cp.replace(/.$/, (c) => (c === "0" ? "1" : "0")) })).status).toBe(400); // tampered
    expect((await get(b.m, { mode: "changes", since: cp })).status).toBe(400); // another connection's checkpoint
    expect((await handleFeedAck(a.m.ackRequest("completions", cp), "completions", db)).status).toBe(200);
    // Nothing new since the checkpoint: only (possibly) the same versions again inside the 2 s overlap window — never anything unseen.
    const seen = new Map([...p1.body.items, ...p2.body.items].map((i: { id: string; version: string }) => [i.id, i.version]));
    const again = (await get(a.m, { mode: "changes", since: "acked" })).body;
    expect(again.end_of_feed).toBe(true);
    for (const i of again.items) expect(seen.get(i.id)).toBe(i.version);
    // Replay of the signed ack is refused.
    const nonce = "z".repeat(20);
    await handleFeedAck(a.m.ackRequest("completions", cp, { nonce }), "completions", db);
    expect((await handleFeedAck(a.m.ackRequest("completions", cp, { nonce }), "completions", db)).status).toBe(409);
    // Expired page cursor → 410 with an explanation.
    const { readFeedV2 } = await import("@/lib/s5/bridge/feeds");
    const page = readFeedV2("completions", { app: "ash_hq", connectionId: a.id, mode: "snapshot", limit: 1 }, db);
    expect(() => readFeedV2("completions", { app: "ash_hq", connectionId: a.id, mode: "snapshot", cursor: page.next_cursor, now: Date.now() + 16 * 60_000 }, db)).toThrow(/expired/);
  });

  it("goals are a snapshot-only feed; mode must be valid", async () => {
    const a = connect("ash_hq", ["entertainment.goals.read", "entertainment.completed.read"]);
    runAction("challenge.create", { kind: "range", title: "Fictional 12 films", metric: "titles", target: 12, startsOn: "2027-01-01", endsOn: "2027-12-31" });
    const r = await handleFeed(a.m.feedRequest("goals"), "goals", db).json();
    expect(r.snapshot).toBe(true);
    expect(JSON.stringify(r)).toContain("Fictional 12 films");
    expect(handleFeed(a.m.feedRequest("completions", null, undefined, { mode: "everything" }), "completions", db).status).toBe(400);
  });
});

// ------------------------------------------------------------------------------------------------
describe("No implicit relay (Ash HQ ↔ Specular HQ)", () => {
  it("nothing received from Ash HQ reaches Specular HQ, by feed or by event", async () => {
    const ash = connect("ash_hq", ["life.interests.read", "life.leisure_windows.read", "life.shared_interests.read"]);
    await send(ash.m, [
      ash.m.event("interest", "i-1", { name: "ASHSECRET Starfall Saga" }),
      ash.m.event("shared_interest", "si-1", { name: "ASHSECRET movie nights", people: ["ASHSECRET Sam"] }),
      ash.m.event("leisure_window", "lw-1", { weekday: 1, start: "18:00", end: "19:00", tz: "UTC" }),
    ]);
    const t = createMedia({ type: "movie", metadata: { title: "Fictional Starfall Rising" } });
    createFranchise({ name: "Starfall Saga", mediaIds: [t.id] });
    db.prepare(`INSERT INTO release_event (uid, media_id, kind, title, date, precision, status, created_at, updated_at) VALUES ('rel-x', ?, 'cinema', 'Cinema', '2099-01-01', 'day', 'scheduled', 'x', 'x')`).run(t.id);
    const shq = outbound("specular_hq", ["entertainment.research.read", "entertainment.franchises.read", "entertainment.releases.read"]);
    const bodies: string[] = [];
    for (const r of ["research", "franchises", "releases"]) for (const mode of ["", "snapshot"]) bodies.push(await handleFeed(shq.m.feedRequest(r, null, undefined, mode ? { mode } : {}), r, db).text());
    for (const b of bodies) expect(b).not.toContain("ASHSECRET");
    // An event derived from Ash data is never queued for Specular HQ…
    expect(queueChange(db, "research", "eos:research:x", "upsert", { title: "x" }, { derivedFrom: ["ash_hq"] })).toBe(0);
    // …and one forced into the queue is cancelled at delivery.
    db.prepare(`INSERT INTO bridge_event (event_id, connection_id, direction, type, resource, resource_id, origin_app, lineage, payload, payload_hash, status, attempts, created_at, scope) VALUES ('eos-forced-relay-1', ?, 'out', 'upsert', 'research', 'eos:research:y', 'entertainment_os', '["entertainment_os"]', '{"derived_from":["ash_hq"]}', 'h', 'pending', 0, ?, 'entertainment.research.read')`).run(shq.id, new Date().toISOString());
    const d = await shq.deliver();
    expect(d.cancelled).toBe(1);
    expect(shq.rx.requests).toBe(0);
    expect(relayAllowed("specular_hq", ["entertainment_os"], ["specular_hq"])).toBe(true);
    expect(relayAllowed("specular_hq", ["entertainment_os", "ash_hq"])).toBe(false);
    expect(relayAllowed("ash_hq", ["entertainment_os"], ["specular_hq"])).toBe(false);
  });
});

// ------------------------------------------------------------------------------------------------
describe("Workflow F: authorised Ash HQ leisure windows shape planner suggestions; revoking stops it", () => {
  const hhmm = (d: Date) => `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
  async function setupWindow(minutes: number, extra: Record<string, unknown> = {}) {
    const a = connect("ash_hq", ["life.leisure_windows.read", "life.time_constraints.read"]);
    const now = new Date(Date.UTC(2027, 0, 6, 19, 0)); // Wednesday 19:00 UTC
    const end = new Date(now.getTime() + minutes * 60_000);
    await send(a.m, [a.m.event("leisure_window", `lw-${minutes}`, { date: "2027-01-06", start: hhmm(new Date(now.getTime() - 5 * 60_000)), end: hhmm(end), tz: "UTC", valid_until: "2027-01-07T00:00:00Z", ...extra })]);
    return { a, now };
  }
  function library() {
    const show = createMedia({ type: "tv", metadata: { title: "Fictional Short Show", runtimeMin: 24 }, review: { status: "watching" } });
    db.prepare(`INSERT INTO segment (media_id, label, position, kind, created_at, updated_at) VALUES (?, 'S1', 1, 'season', 'x', 'x')`).run(show.id);
    const seg = (db.prepare(`SELECT id FROM segment WHERE media_id = ?`).get(show.id) as { id: number }).id;
    db.prepare(`INSERT INTO episode (segment_id, number, air_date) VALUES (?, 1, '2020-01-01'), (?, 2, '2020-01-08')`).run(seg, seg);
    const film = createMedia({ type: "movie", metadata: { title: "Fictional Long Film", runtimeMin: 130 } });
    enqueue(film.id, "normal", {}, db);
    return { show, film };
  }
  it("a short window suggests an episode, a long one a film; nothing is written", async () => {
    const { show } = library();
    const { now } = await setupWindow(40);
    const before = count(`SELECT COUNT(*) n FROM plan_event`);
    const h = leisureHint(now, db)!;
    expect(h).toMatchObject({ size: "short", suggestionOnly: true });
    expect(h.suggestion).toMatchObject({ mediaId: show.id, what: "Next episode (S1 E1)" });
    const p = plan("tonight", {}, db, { now });
    expect(p.ecosystem?.suggestion?.title).toBe("Fictional Short Show");
    expect(count(`SELECT COUNT(*) n FROM plan_event`)).toBe(before);
  });
  it("long window → film; Ash time constraint clamps it", async () => {
    const { film } = library();
    const { a, now } = await setupWindow(180);
    expect(leisureHint(now, db)!.suggestion!.mediaId).toBe(film.id);
    await send(a.m, [a.m.event("time_constraint", "tc-1", { kind: "no_sessions_after", time: "20:00", tz: "UTC" })]);
    expect(leisureHint(now, db)!.size).toBe("short");
  });
  it("revoking the scope stops its influence immediately; stale windows are ignored", async () => {
    library();
    const { a, now } = await setupWindow(40);
    expect(plan("tonight", {}, db, { now }).ecosystem).toBeDefined();
    setScope(a.id, "life.leisure_windows.read", false, db);
    expect(activeLeisureWindows(now, db)).toEqual([]);
    expect(plan("tonight", {}, db, { now }).ecosystem).toBeUndefined();
    setScope(a.id, "life.leisure_windows.read", true, db);
    await send(a.m, [a.m.event("leisure_window", "lw-stale", { date: "2027-01-06", start: "18:00", end: "23:00", tz: "UTC", valid_until: "2027-01-06T18:30:00Z" })]);
    expect(activeLeisureWindows(now, db)).toEqual([]);
  });
  it("time zones: a window in another zone is placed correctly", async () => {
    const a = connect("ash_hq", ["life.leisure_windows.read"]);
    await send(a.m, [a.m.event("leisure_window", "lw-tz", { date: "2027-07-01", start: "20:00", end: "22:00", tz: "America/New_York", valid_until: "2027-07-03T00:00:00Z" })]);
    const w = activeLeisureWindows(new Date("2027-07-01T12:00:00Z"), db)[0];
    expect(w.startsAt).toBe("2027-07-02T00:00:00.000Z"); // 20:00 EDT = 00:00 UTC next day
    expect(w.minutes).toBe(120);
  });
});

// ------------------------------------------------------------------------------------------------
describe("Workflow G: approved research → Specular HQ, suggestions only", () => {
  it("approve → signed notice acknowledged by the synthetic counterpart; no assignment, nothing created here", async () => {
    const t = createMedia({ type: "movie", metadata: { title: "Fictional Ember Tide" } });
    createFranchise({ name: "Fictional Ember Saga", mediaIds: [t.id] });
    db.prepare(`INSERT INTO release_event (uid, media_id, kind, title, date, precision, status, created_at, updated_at) VALUES ('rel-g', ?, 'cinema', 'Cinema', '2099-05-01', 'day', 'scheduled', 'x', 'x')`).run(t.id);
    const shq = outbound("specular_hq", ["entertainment.research.read", "business.research_requests.read"]);
    await send(shq.m, [shq.m.event("research_request", "rr-1", { topic: "Fictional Ember Saga", priority: "high" })]);
    const snap = () => ({ plan: count(`SELECT COUNT(*) n FROM plan_event`), notif: count(`SELECT COUNT(*) n FROM notification`), queue: count(`SELECT COUNT(*) n FROM queue_item`), goal: count(`SELECT COUNT(*) n FROM goal`) });
    const before = snap();
    const sugg = runAction("bridge.research", {}) as { suggestions: { key: string }[] };
    expect(sugg.suggestions).toHaveLength(1);
    approveResearch(sugg.suggestions[0].key, "", db);
    expect((await shq.deliver()).delivered).toBe(1);
    const got = shq.rx.applied[0] as { resource: string; data: Record<string, unknown>; lineage: string[] };
    expect(got.resource).toBe("research");
    expect(got.data).toMatchObject({ franchise: "Fictional Ember Saga", assignment: null, deadline: null, schedule: null, action: "none" });
    expect(got.lineage).toEqual(["entertainment_os"]);
    expect(JSON.stringify(got)).not.toMatch(/rating|review|journal/i);
    expect(snap()).toEqual(before);
    // Work items stay separate and are labelled.
    expect(specularWorkItems(db).requests[0]).toMatchObject({ topic: "Fictional Ember Saga", provenance: "live" });
    // Withdraw → a delete notice.
    unapproveResearch(sugg.suggestions[0].key, db);
    await shq.deliver();
    expect((shq.rx.applied[1] as { type: string }).type).toBe("delete");
  });
});
