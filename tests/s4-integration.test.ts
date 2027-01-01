import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase, setDbForTests, getDb } from "@/lib/db";
import { createMemory, setMemoryShare, deleteMemory } from "@/lib/s4/memory/memories";
import { createConnection, setScope } from "@/lib/s4/bridge/connections";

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
});
