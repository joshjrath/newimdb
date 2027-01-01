import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase, setDbForTests, getDb } from "@/lib/db";
import { createMemory, setMemoryShare, deleteMemory } from "@/lib/s4/memory/memories";
import { createConnection, setScope } from "@/lib/s4/bridge/connections";
import { runAction } from "@/lib/eco/actions";
import { applyBatch } from "@/lib/s4/device/sync";
import { createMedia } from "@/lib/repo/media";

beforeEach(() => setDbForTests(openDatabase(":memory:")));
const events = () => getDb().prepare(`SELECT type, resource, resource_id FROM bridge_event WHERE direction = 'out' AND type <> 'feed.pull' ORDER BY id`).all() as { type: string; resource: string; resource_id: string }[];

describe("Sprint 04 cross-area integration", () => {
  it("memory approved for Ash HQ: approval queues an upsert, withdrawal a deletion, repeats nothing", () => {
    const { connection } = createConnection({ app: "ash_hq" });
    setScope(connection.id, "entertainment.memories.read", true);
    const m = createMemory({ title: "First convention (fictional)" });
    expect(events()).toEqual([]); // creating never shares
    expect(() => setMemoryShare(m.id, true, false)).toThrow(); // approving needs confirmation
    setMemoryShare(m.id, true, true);
    setMemoryShare(m.id, true, true); // unchanged: no second notice
    setMemoryShare(m.id, false, false);
    setMemoryShare(m.id, false, false);
    expect(events().map((e) => e.type)).toEqual(["upsert", "delete"]);
    expect(events()[0].resource).toBe("memories");
  });

  it("deleting an approved memory sends a deletion; an unapproved one sends nothing", () => {
    const { connection } = createConnection({ app: "ash_hq" });
    setScope(connection.id, "entertainment.memories.read", true);
    const a = createMemory({ title: "Shared one" });
    const b = createMemory({ title: "Private one" });
    setMemoryShare(a.id, true, true);
    deleteMemory(b.id);
    expect(events().map((e) => e.type)).toEqual(["upsert"]);
    deleteMemory(a.id);
    expect(events().map((e) => e.type)).toEqual(["upsert", "delete"]);
  });

  it("offline Quick Capture: an online attempt that reached the server, then its offline replay, logs the film once", () => {
    const m = createMedia({ type: "movie", metadata: { title: "Offline Film (fictional)" } });
    const opId = "cap-0000-test-aaaa";
    runAction("capture.logMovie", { mediaId: m.id, watchedOn: "2026-12-01", rating: 4, opId, deviceId: "web-test", at: "2026-12-01T20:00:00.000Z" });
    const [o] = applyBatch([{ opId, deviceId: "web-test", action: "capture.logMovie", args: { mediaId: m.id, watchedOn: "2026-12-01", rating: 4 }, createdAt: "2026-12-01T20:00:00.000Z" }], runAction);
    expect(o.status).toBe("duplicate");
    const logs = getDb().prepare(`SELECT COUNT(*) n FROM watch_log WHERE media_id = ?`).get(m.id) as { n: number };
    const rev = getDb().prepare(`SELECT rating, watched_on FROM review WHERE media_id = ?`).get(m.id);
    expect(rev).toEqual({ rating: 4, watched_on: "2026-12-01" });
    expect(logs.n).toBe(0); // the first watch lives on the review, not as a rewatch
  });

  it("an op id first used online cannot be replayed offline with different details", () => {
    const m = createMedia({ type: "movie", metadata: { title: "Mismatch Film (fictional)" } });
    const opId = "cap-3333-test-dddd";
    runAction("capture.logMovie", { mediaId: m.id, watchedOn: "2026-12-03", opId, deviceId: "web-test" });
    const [o] = applyBatch([{ opId, deviceId: "web-test", action: "capture.logMovie", args: { mediaId: m.id, watchedOn: "2020-01-01" }, createdAt: "2026-12-03T20:00:00.000Z" }], runAction);
    expect(o.status).toBe("rejected");
    expect(getDb().prepare(`SELECT watched_on FROM review WHERE media_id = ?`).get(m.id)).toEqual({ watched_on: "2026-12-03" });
    expect(getDb().prepare(`SELECT COUNT(*) n FROM watch_log WHERE media_id = ?`).get(m.id)).toEqual({ n: 0 });
  });

  it("offline Quick Capture replayed twice through /api/sync applies once; a destructive action is refused", () => {
    const m = createMedia({ type: "movie", metadata: { title: "Queued Film (fictional)" } });
    const op = { opId: "cap-1111-test-bbbb", deviceId: "web-test", action: "capture.logMovie", args: { mediaId: m.id, watchedOn: "2026-12-02" }, createdAt: "2026-12-02T20:00:00.000Z" };
    const [a] = applyBatch([op], runAction);
    const [b] = applyBatch([op], runAction);
    expect([a.status, b.status]).toEqual(["applied", "duplicate"]);
    expect(getDb().prepare(`SELECT watched_on FROM review WHERE media_id = ?`).get(m.id)).toEqual({ watched_on: "2026-12-02" });
    const [c] = applyBatch([{ ...op, opId: "cap-2222-test-cccc", action: "media.delete", args: { id: m.id } }], runAction);
    expect(c.status).toBe("rejected");
    expect(getDb().prepare(`SELECT COUNT(*) n FROM media WHERE id = ?`).get(m.id)).toEqual({ n: 1 });
  });

  it("challenge reminders reach the notification inbox only for challenges you opted in to", async () => {
    const { generateNotifications } = await import("@/lib/intel/notify");
    const { setNotifyPrefs } = await import("@/lib/intel/notify/prefs");
    const today = new Date().toISOString().slice(0, 10);
    const soon = new Date(Date.now() + 3 * 86400_000).toISOString().slice(0, 10);
    const { createChallenge, setReminder } = await import("@/lib/s4/track/challenges");
    const a = createChallenge({ kind: "range", title: "Fifty films (fictional)", metric: "titles", target: 50, startsOn: today, endsOn: soon });
    createChallenge({ kind: "range", title: "Quiet challenge (fictional)", metric: "titles", target: 50, startsOn: today, endsOn: soon });
    setReminder(a.id, true);
    setNotifyPrefs({ enabled: true });
    generateNotifications({ trigger: "manual" });
    const rows = getDb().prepare(`SELECT title FROM notification WHERE category = 'challenge'`).pluck().all() as string[];
    expect(rows.some((t) => t.startsWith("Fifty films"))).toBe(true);
    expect(rows.some((t) => t.startsWith("Quiet challenge"))).toBe(false);
  });
});
