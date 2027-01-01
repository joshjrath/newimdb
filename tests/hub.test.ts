import { describe, expect, it } from "vitest";
import { editionPercent, formatElapsed, idsBetween, idsInRange, moveCriterion } from "@/components/eco/hub/logic";

describe("hub helpers", () => {
  it("moves a criterion one place and returns only changed positions", () => {
    const list = [{ key: "a", position: 0 }, { key: "b", position: 1 }, { key: "c", position: 2 }];
    expect(moveCriterion(list, "c", -1)).toEqual([{ key: "c", position: 1 }, { key: "b", position: 2 }]);
    expect(moveCriterion(list, "a", -1)).toEqual([]);
    expect(moveCriterion(list, "c", 1)).toEqual([]);
    expect(moveCriterion(list, "zz", 1)).toEqual([]);
  });
  it("normalises gappy positions when moving", () => {
    const list = [{ key: "a", position: 5 }, { key: "b", position: 9 }];
    expect(moveCriterion(list, "a", 1)).toEqual([{ key: "b", position: 0 }, { key: "a", position: 1 }]);
  });
  it("selects units by reading-order range either way round, including half chapters", () => {
    const units = [1, 2, 3, 12, 12.5, 13].map((k, i) => ({ id: i + 1, sortKey: k }));
    expect(idsInRange(units, 12, 13)).toEqual([4, 5, 6]);
    expect(idsInRange(units, 3, 1)).toEqual([1, 2, 3]);
    expect(idsInRange(units, 12.5)).toEqual([5]);
  });
  it("shift-click selects inclusively in display order", () => {
    expect(idsBetween([10, 11, 12, 13], 13, 11)).toEqual([11, 12, 13]);
    expect(idsBetween([10, 11], 99, 11)).toEqual([11]);
  });
  it("formats a running timer", () => {
    expect(formatElapsed(0)).toBe("0:00");
    expect(formatElapsed(65_000)).toBe("1:05");
    expect(formatElapsed(3_723_000)).toBe("1:02:03");
    expect(formatElapsed(-5)).toBe("0:00");
  });
  it("gives the share of an edition, or null when its length is unknown", () => {
    expect(editionPercent(150, 300)).toBe(50);
    expect(editionPercent(1, 3)).toBe(33.3);
    expect(editionPercent(400, 300)).toBe(100);
    expect(editionPercent(10, null)).toBeNull();
    expect(editionPercent(10, 0)).toBeNull();
  });
});

describe("exact undo for editions and milestones", () => {
  it("restores a removed edition with its links, and a deleted milestone with the same uid", async () => {
    const { openDatabase, setDbForTests } = await import("@/lib/db");
    const { createMedia } = await import("@/lib/repo/media");
    const works = await import("@/lib/repo/eco/works");
    const runs = await import("@/lib/repo/eco/runs");
    const ms = await import("@/lib/repo/eco/milestones");
    const db = openDatabase(":memory:");
    setDbForTests(db);
    const b = createMedia({ type: "book", metadata: { title: "Undo Book" } });
    const ed = works.addEdition(b.id, { label: "Paperback", format: "paperback", pageCount: 200 });
    const r = runs.startRun(b.id, { editionId: ed.id });
    const removed = works.removeEdition(ed.id)!;
    expect(db.prepare(`SELECT edition_id FROM run WHERE id = ?`).get(r.id)).toEqual({ edition_id: null });
    works.restoreEdition(removed);
    expect(db.prepare(`SELECT edition_id FROM run WHERE id = ?`).get(r.id)).toEqual({ edition_id: ed.id });
    expect(works.editionsFor(b.id)[0].pageCount).toBe(200);
    const g = createMedia({ type: "game", metadata: { title: "Undo Game" } });
    const [m] = ms.addMilestones(g.id, [{ kind: "milestone", title: "Gate" }]);
    const before = db.prepare(`SELECT * FROM milestone WHERE id = ?`).get(m.id);
    ms.undeleteMilestone(ms.deleteMilestone(m.id)!);
    expect(db.prepare(`SELECT * FROM milestone WHERE id = ?`).get(m.id)).toEqual(before);
  });
});
