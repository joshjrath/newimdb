import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase, setDbForTests, type DB } from "@/lib/db";
import { createMedia } from "@/lib/repo/media";
import { applyBatch, receiptStatus, recordVersion, resolveOp } from "@/lib/s4/device/sync";
import { runAction } from "@/lib/eco/actions";
import { createQueue, isUnresolved, stateText, type QueuedOp, type QueueStore, type Transport } from "@/lib/s4/device/client/queueCore";

/**
 * The device queue's rules, with storage and network faked: a Map stands in for IndexedDB (a new
 * queue over the same Map = the browser restarted) and the transport calls the real server-side
 * sync functions against an in-memory database, with switches for offline, lost replies and an
 * expired session.
 */
let db: DB;
beforeEach(() => {
  db = openDatabase(":memory:");
  setDbForTests(db);
});

const json = <T,>(v: T): T => JSON.parse(JSON.stringify(v));
function memStore(map = new Map<string, QueuedOp>()): QueueStore & { map: Map<string, QueuedOp> } {
  return {
    map,
    all: async () => [...map.values()].map(json),
    get: async (id) => (map.has(id) ? json(map.get(id)!) : undefined),
    put: async (op) => void map.set(op.opId, json(op)),
    del: async (id) => void map.delete(id),
    clear: async () => map.clear(),
  };
}
type Mode = "ok" | "offline" | "lost" | "401" | "500";
function serverTransport() {
  const t = { mode: "ok" as Mode, calls: 0 };
  const guard = <T,>(fn: () => T) => {
    t.calls++;
    if (t.mode === "offline") throw new TypeError("Failed to fetch");
    if (t.mode === "401") return { status: 401 };
    if (t.mode === "500") return { status: 500 };
    const body = json(fn());
    if (t.mode === "lost") throw new TypeError("network connection was lost"); // applied, reply lost
    return { status: 200, body };
  };
  const transport: Transport = {
    send: async (ops) => guard(() => ({ outcomes: applyBatch(json(ops), runAction) })),
    status: async (opIds) => guard(() => ({ outcomes: receiptStatus(opIds) })),
    resolve: async (body) => guard(() => ({ outcome: resolveOp(json(body) as never, runAction) })),
  };
  return Object.assign(t, { transport });
}
function device(name: string, store = memStore(), net = serverTransport(), clock = { t: Date.parse("2027-01-01T10:00:00Z") }) {
  let i = 0;
  const events: string[] = [];
  const q = createQueue(store, net.transport, { now: () => clock.t, online: () => net.mode !== "offline", newId: () => `${name}_op_${++i}_xxxxxxxx`, deviceId: async () => `${name}_dev`, emit: (e) => void events.push(e) });
  return { q, store, net, clock, events };
}
function show(eps: number) {
  const m = createMedia({
    type: "tv",
    metadata: { title: "Fictional Queue Show" },
    segments: [{ kind: "season" as const, label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: eps, episodes: Array.from({ length: eps }, (_, k) => ({ number: k + 1, title: null, airDate: null, overview: null, providerRef: null })) }],
  });
  const ids = (db.prepare(`SELECT e.id FROM episode e JOIN segment s ON s.id = e.segment_id WHERE s.media_id = ? ORDER BY e.number`).all(m.id) as { id: number }[]).map((e) => e.id);
  return { id: m.id, eps: ids };
}
const epRows = (id: number) => (db.prepare(`SELECT COUNT(*) n FROM episode_assessment WHERE episode_id = ? AND state = 'watched'`).get(id) as { n: number }).n;
const DAY = 86400_000;

describe("device queue: nothing unsaved is lost or described as saved", () => {
  it("offline capture stays 'Saved on this device (not yet on the server)'; never expires, even after a month", async () => {
    const s = show(2);
    const d = device("phone");
    d.net.mode = "offline";
    const op = await d.q.enqueue("capture.nextEpisode", { mediaId: s.id, episodeId: s.eps[0] }, { label: "E1" });
    expect(stateText(op)).toBe("Saved on this device (not yet on the server)");
    const r = await d.q.flush(true);
    expect(r).toMatchObject({ failed: 1, offline: true, applied: 0 });
    const [held] = await d.q.list();
    expect(held.state).toBe("failed");
    expect(stateText(held)).toMatch(/^Saved on this device \(not yet on the server\)/);
    d.clock.t += 45 * DAY;
    expect(await d.q.prune()).toBe(0);
    expect(await d.q.unresolved()).toHaveLength(1);
    expect(epRows(s.eps[0])).toBe(0);
  });

  it("interrupted sync (server applied, reply lost): the retry gets 'duplicate', marks it saved, exactly one record", async () => {
    const s = show(2);
    const d = device("phone");
    d.net.mode = "offline";
    await d.q.enqueue("capture.nextEpisode", { mediaId: s.id, episodeId: s.eps[0] }, { label: "E1" });
    d.net.mode = "lost";
    await d.q.flush(true);
    expect((await d.q.list())[0].state).toBe("failed"); // the device doesn't know it reached the server
    expect(epRows(s.eps[0])).toBe(1);
    d.net.mode = "ok";
    const r = await d.q.flush(true);
    expect(r.applied).toBe(1);
    const [op] = await d.q.list();
    expect(op.state).toBe("synced");
    expect(stateText(op)).toBe("Saved to the server");
    expect(epRows(s.eps[0])).toBe(1);
    expect((db.prepare(`SELECT COUNT(*) n FROM sync_receipt`).get() as { n: number }).n).toBe(1);
  });

  it("a browser restart keeps the queue; the new session finishes sending it", async () => {
    const s = show(3);
    const store = memStore();
    const a = device("phone", store);
    a.net.mode = "offline";
    await a.q.enqueue("capture.nextEpisode", { mediaId: s.id, episodeId: s.eps[0] }, { label: "E1" });
    await a.q.enqueue("capture.nextEpisode", { mediaId: s.id, episodeId: s.eps[1] }, { label: "E2" });
    const b = device("phone", store); // same storage, fresh page
    expect((await b.q.list()).map((o) => o.label)).toEqual(["E1", "E2"]);
    await b.q.flush(true);
    expect((await b.q.list()).map((o) => o.state)).toEqual(["synced", "synced"]);
    expect([epRows(s.eps[0]), epRows(s.eps[1]), epRows(s.eps[2])]).toEqual([1, 1, 0]);
  });

  it("an expired session (401) keeps every op as it is and asks to sign in; after signing in it completes", async () => {
    const s = show(1);
    const d = device("phone");
    d.net.mode = "offline";
    await d.q.enqueue("capture.nextEpisode", { mediaId: s.id, episodeId: s.eps[0] }, { label: "E1" });
    d.net.mode = "401";
    const r = await d.q.flush(true);
    expect(r.auth).toBe(true);
    expect(d.events).toContain("auth");
    expect((await d.q.list())[0].state).toBe("pending");
    expect(epRows(s.eps[0])).toBe(0);
    d.net.mode = "ok";
    await d.q.flush(true);
    expect((await d.q.list())[0].state).toBe("synced");
    expect(epRows(s.eps[0])).toBe(1);
  });

  it("server errors (500) keep the op and back off", async () => {
    const d = device("phone");
    const m = createMedia({ type: "movie", metadata: { title: "F" } });
    d.net.mode = "offline";
    await d.q.enqueue("capture.logMovie", { mediaId: m.id, watchedOn: "2026-12-31" }, { label: "Film" });
    d.net.mode = "500";
    await d.q.flush(true);
    const [op] = await d.q.list();
    expect(op).toMatchObject({ state: "failed", attempts: 1 });
    expect(op.nextAttemptAt).toBeGreaterThan(d.clock.t);
    d.net.mode = "ok";
    expect((await d.q.flush()).sent).toBe(0); // not due yet
    d.clock.t += 10_000;
    expect((await d.q.flush()).applied).toBe(1);
  });

  it("a rejected op stays rejected (kept, never pruned) until you dismiss it with confirmation", async () => {
    const d = device("phone");
    const m = createMedia({ type: "movie", metadata: { title: "F" } });
    await d.q.enqueue("capture.note", { mediaId: m.id, text: "  " }, { label: "Empty note" });
    await d.q.flush(true);
    let [op] = await d.q.list();
    expect(op.state).toBe("rejected");
    expect(isUnresolved(op)).toBe(true);
    // resending (e.g. after a reload) doesn't turn it into "saved"
    await d.q.refresh();
    [op] = await d.q.list();
    expect(op.state).toBe("rejected");
    d.clock.t += 60 * DAY;
    await d.q.prune();
    expect(await d.q.list()).toHaveLength(1);
    await expect(d.q.discard(op.opId)).rejects.toThrow(/Confirm/);
    const exp = await d.q.exportUnresolved();
    expect(exp.ops.map((o) => o.opId)).toEqual([op.opId]);
    expect(await d.q.discard(op.opId, { confirmed: true })).toBe(true);
    expect(await d.q.list()).toEqual([]);
    // the server keeps the receipt, marked acknowledged
    expect(db.prepare(`SELECT status, resolution FROM sync_receipt WHERE op_id = ?`).get(op.opId)).toEqual({ status: "rejected", resolution: "acknowledged" });
  });

  it("only confirmed history is pruned, after 7 days", async () => {
    const d = device("phone");
    const m = createMedia({ type: "movie", metadata: { title: "F" } });
    await d.q.enqueue("capture.logMovie", { mediaId: m.id, watchedOn: "2026-12-31" }, { label: "Film" });
    await d.q.flush(true);
    d.clock.t += 6 * DAY;
    expect(await d.q.prune()).toBe(0);
    d.clock.t += 2 * DAY;
    expect(await d.q.prune()).toBe(1);
  });
});

describe("device queue: conflicts between devices", () => {
  it("two devices mark the same episode: one saves, the other shows a conflict; keep-server resolves it with one record", async () => {
    const s = show(2);
    const phone = device("phone");
    const ipad = device("ipad");
    phone.net.mode = ipad.net.mode = "offline";
    await phone.q.enqueue("capture.nextEpisode", { mediaId: s.id, episodeId: s.eps[0] }, { label: "E1 (phone)" });
    await ipad.q.enqueue("capture.nextEpisode", { mediaId: s.id, episodeId: s.eps[0] }, { label: "E1 (ipad)" });
    phone.net.mode = ipad.net.mode = "ok";
    await phone.q.flush(true);
    await ipad.q.flush(true);
    const [c] = await ipad.q.list();
    expect(c.state).toBe("conflict");
    expect(c.server).toMatchObject({ kind: "taken", canApplyMine: false });
    // the conflict survives replays and refreshes
    await ipad.q.refresh();
    expect((await ipad.q.list())[0].state).toBe("conflict");
    const r = await ipad.q.resolve(c.opId, "server");
    expect(r.state).toBe("resolved");
    expect(epRows(s.eps[0])).toBe(1);
    expect((db.prepare(`SELECT COUNT(*) n FROM episode_assessment WHERE episode_id = ?`).get(s.eps[0]) as { n: number }).n).toBe(1);
  });

  it("two ratings: the later device's 'apply mine' needs the version it looked at; a lost reply to it is safe", async () => {
    const m = createMedia({ type: "movie", metadata: { title: "Fictional Rated Film" } });
    const v0 = recordVersion(m.id)!;
    const phone = device("phone");
    const ipad = device("ipad");
    phone.net.mode = ipad.net.mode = "offline";
    await phone.q.enqueue("capture.rate", { mediaId: m.id, rating: 2 }, { label: "2★", baseVersion: v0 });
    await ipad.q.enqueue("capture.rate", { mediaId: m.id, rating: 5 }, { label: "5★", baseVersion: v0 });
    phone.net.mode = ipad.net.mode = "ok";
    await phone.q.flush(true);
    await ipad.q.flush(true);
    const [c] = await ipad.q.list();
    expect(c.state).toBe("conflict");
    // meanwhile the phone changes it again: the iPad's choice is based on a stale view
    await phone.q.enqueue("capture.rate", { mediaId: m.id, rating: 3 }, { label: "3★", baseVersion: recordVersion(m.id) });
    await phone.q.flush(true);
    const stale = await ipad.q.resolve(c.opId, "mine");
    expect(stale.state).toBe("conflict");
    expect(stale.server).toMatchObject({ rating: 3 });
    // now with the fresh view; the reply is lost, so the iPad tries again
    ipad.net.mode = "lost";
    await expect(ipad.q.resolve(c.opId, "mine")).rejects.toThrow(/offline/);
    expect(db.prepare(`SELECT rating FROM review WHERE media_id = ?`).get(m.id)).toEqual({ rating: 5 });
    ipad.net.mode = "ok";
    const again = await ipad.q.resolve(c.opId, "mine"); // the server already resolved it: recorded outcome, no second apply
    expect(again.state).toBe("synced");
    expect(db.prepare(`SELECT rating FROM review WHERE media_id = ?`).get(m.id)).toEqual({ rating: 5 });
  });

  it("a conflict settled on the server page is picked up by the device on its next sync", async () => {
    const m = createMedia({ type: "movie", metadata: { title: "F" } });
    const d = device("phone");
    await d.q.enqueue("capture.rate", { mediaId: m.id, rating: 4 }, { label: "4★" }); // no version → conflict
    await d.q.flush(true);
    const [c] = await d.q.list();
    expect(c.state).toBe("conflict");
    resolveOp({ opId: c.opId, choice: "server" }, runAction);
    await d.q.flush(true);
    expect((await d.q.list())[0].state).toBe("resolved");
  });

  it("an op the server has no receipt for (restored from an older backup) goes back to pending and is re-checked", async () => {
    const d = device("phone");
    const m = createMedia({ type: "movie", metadata: { title: "F" } });
    await d.q.enqueue("capture.rate", { mediaId: m.id, rating: 4 }, { label: "4★" });
    await d.q.flush(true);
    const [c] = await d.q.list();
    db.prepare(`DELETE FROM sync_receipt WHERE op_id = ?`).run(c.opId);
    await d.q.refresh();
    expect((await d.q.list())[0].state).toBe("pending");
    await d.q.flush(true);
    expect((await d.q.list())[0].state).toBe("conflict"); // checked again, still not applied blindly
  });

  it("sign-out: export holds every unsynced op exactly as queued; clearing then empties the queue", async () => {
    const d = device("phone");
    const m = createMedia({ type: "movie", metadata: { title: "F" } });
    d.net.mode = "offline";
    await d.q.enqueue("capture.logMovie", { mediaId: m.id, watchedOn: "2026-12-31" }, { label: "Film" });
    d.net.mode = "ok";
    await d.q.flush(true);
    d.net.mode = "offline";
    await d.q.enqueue("capture.note", { mediaId: m.id, text: "kept" }, { label: "Note" });
    const exp = await d.q.exportUnresolved();
    expect(exp.format).toBe("specular-unsynced-changes");
    expect(exp.ops.map((o) => [o.label, o.state, o.args.text])).toEqual([["Note", "pending", "kept"]]);
    await d.q.clearAll();
    expect(await d.q.list()).toEqual([]);
  });
});
