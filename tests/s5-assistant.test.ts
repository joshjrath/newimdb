import { beforeEach, describe, expect, it, vi } from "vitest";

// Leisure windows come from the Ecosystem Bridge (Ash HQ). Controlled here so the test can grant
// a window and then withdraw the permission.
const leisure = vi.hoisted(() => ({ windows: [] as Record<string, unknown>[] }));
vi.mock("@/lib/s5/bridge/leisure", async (orig) => ({ ...(await orig<object>()), activeLeisureWindows: () => leisure.windows }));

import { openDatabase, setDbForTests, type DB } from "@/lib/db";
import { createMedia, getMedia } from "@/lib/repo/media";
import { createFranchise } from "@/lib/repo/eco/franchises";
import { addCharacter, updateCharacter } from "@/lib/repo/eco/ratings";
import { setExternalRating } from "@/lib/s5/intel/audience";
import { recordHistory } from "@/lib/s5/history/record";
import { ask } from "@/lib/intel/assistant";
import { parse } from "@/lib/intel/assistant/parse";
import { HELP_EXAMPLES } from "@/lib/intel/assistant/answers";
import { S5_ROUTES } from "@/lib/s5/contracts";

/** Fictional library only. */
let db: DB;
const ids: Record<string, number> = {};
beforeEach(() => {
  db = openDatabase(":memory:");
  setDbForTests(db);
  leisure.windows = [];
  const mk = (k: string, type: "movie" | "anime" | "game", title: string, o: { rating?: number | null; status?: string; genres?: string[]; watchedOn?: string | null; runtime?: number } = {}) =>
    (ids[k] = createMedia({ type, metadata: { title, year: 2021, runtimeMin: o.runtime ?? (type === "movie" ? 95 : 24), genres: o.genres ?? [] } as never, review: { status: o.status ?? (o.rating != null ? "completed" : "plan"), rating: o.rating ?? null, watchedOn: o.watchedOn ?? null } as never }).id);
  mk("a", "anime", "Star Drift", { rating: 5, genres: ["Sci-Fi", "Drama"], watchedOn: "2025-03-01" });
  mk("b", "anime", "Comet Song", { rating: 4.5, genres: ["Sci-Fi"], watchedOn: "2025-04-01" });
  mk("c", "movie", "Night Bus", { rating: 4, genres: ["Thriller"], watchedOn: "2025-05-01" });
  mk("d", "movie", "Slow Rain", { rating: 2, genres: ["Romance"], watchedOn: "2025-06-01" });
  mk("e", "movie", "Grey Letters", { rating: 2.5, genres: ["Romance"], watchedOn: "2025-07-01" });
  mk("g", "anime", "Nebula Road", { genres: ["Sci-Fi", "Drama"] });
  mk("h", "movie", "Short Orbit", { genres: ["Sci-Fi"], runtime: 80 });
  mk("q", "game", "Void Quest", { status: "watching", genres: ["Sci-Fi"] });
});

const reviews = () => JSON.stringify(db.prepare(`SELECT media_id, rating, status FROM review ORDER BY media_id`).all());

describe("parsing", () => {
  it.each([
    ["What am I likely to enjoy next?", "likely-enjoy"],
    ["What should I revisit?", "revisit"],
    ["Which franchise should I continue next?", "franchise-next"],
    ["Which characters do I consistently rate highly?", "character-consistency"],
    ["Which titles did I rate lower than the audience?", "vs-audience"],
    ["Recommend something I can finish in my approved free time", "leisure-fit"],
    ["Which franchises have upcoming releases?", "upcoming-franchise"],
    ["Suggest research opportunities for Specular HQ", "research-opportunities"],
    ["What memories did I create this year?", "period-memories"],
    ["What was I watching this time last year?", "on-this-day"],
    ["Help me build a spoiler-safe tournament", "tournament-help"],
    ["Which unfinished games align with my current interests?", "unfinished-aligned"],
  ])("%s → %s", (q, kind) => {
    expect(parse(db, q).kind).toBe(kind);
  });

  it("every new help example routes to a real handler", () => {
    for (const q of HELP_EXAMPLES) expect(ask(q).intent).not.toBe("unknown");
  });
});

describe("answers", () => {
  it("likely-enjoy gives forecasts and never saves them as ratings", () => {
    const before = reviews();
    const a = ask("What am I likely to enjoy next?");
    expect(a.state).toBe("ok");
    expect(a.cards[0].mediaId).toBe(ids.g);
    expect(JSON.stringify(a)).toMatch(/forecast|estimate/i);
    expect(reviews()).toBe(before);
    expect(getMedia(ids.g)!.review.rating).toBeNull();
  });

  it("taste since a year uses recorded dates and says what's unknown", () => {
    const a = ask("How has my taste changed since 2024?");
    expect(a.intent).toBe("taste-change");
    expect(a.text + (a.interpretation ?? "")).toMatch(/2025|recorded|before/);
  });

  it("vs-audience uses only provenance-known scores, one provider at a time", () => {
    expect(ask("Which titles did I rate lower than the audience?").state).toBe("insufficient");
    setExternalRating({ mediaId: ids.d, provider: "AniList", value: 85, scaleMax: 100, provenance: "file", retrievedAt: "2026-01-01T00:00:00Z" });
    setExternalRating({ mediaId: ids.e, provider: "Fixture", value: 95, scaleMax: 100, provenance: "fixture" });
    const a = ask("Which titles did I rate lower than the audience?");
    expect(a.state).toBe("ok");
    const s = JSON.stringify(a);
    expect(s).toContain("Slow Rain");
    expect(s).not.toContain("Grey Letters"); // fixture data never treated as real audience data
    expect(s).toContain("AniList");
  });

  it("opinion changes and revisits only use recorded history", () => {
    recordHistory({ kind: "rating_changed", subject: "media", subjectId: ids.c, mediaId: ids.c, before: { rating: 3 }, after: { rating: 4 }, occurredAt: "2026-02-01T10:00:00Z" });
    const a = ask("What should I revisit?");
    expect(["ok", "insufficient", "empty"]).toContain(a.state);
    expect(JSON.stringify(a)).not.toMatch(/you rated it \d(\.5)?★ in 20(1|2[0-4])/i);
  });

  it("character consistency stays within your progress", () => {
    const fid = createFranchise({ name: "Drift Saga", mediaIds: [ids.a, ids.g] }).id;
    void fid;
    const c1 = addCharacter({ name: "Captain Vale", mediaId: ids.a });
    updateCharacter(c1.id, { rating: 5 });
    addCharacter({ name: "Hidden Heir", mediaId: ids.g });
    const a = ask("Which characters do I consistently rate highly?");
    expect(JSON.stringify(a)).not.toContain("Hidden Heir");
  });

  it("tournament help is a reversible proposal linking to Tournaments", () => {
    const before = db.prepare(`SELECT COUNT(*) n FROM tournament`).get();
    const a = ask("Help me build a spoiler-safe tournament");
    expect(a.state).toBe("ok");
    const link = a.links.find((l) => l.href.startsWith(S5_ROUTES.tournaments))!;
    expect(link.href).toContain("new=1");
    expect(a.interpretation).toMatch(/proposal only/i);
    expect(db.prepare(`SELECT COUNT(*) n FROM tournament`).get()).toEqual(before);
  });

  it("Specular HQ research is a proposal only", () => {
    db.prepare(`INSERT INTO release_event (uid, media_id, kind, date, precision, status, created_at, updated_at) VALUES ('rel-test-1', ?, 'premiere', '2027-09-01', 'day', 'scheduled', datetime('now'), datetime('now'))`).run(ids.g);
    createFranchise({ name: "Drift Saga", mediaIds: [ids.a, ids.g] });
    const up = ask("Which franchises have upcoming releases?");
    expect(up.state).toBe("ok");
    expect(up.text).toContain("Drift Saga");
    const r = ask("Suggest research opportunities for Specular HQ");
    expect(r.state).toBe("ok");
    expect(r.interpretation).toMatch(/proposal only/i);
    expect(r.interpretation).toMatch(/Nothing is sent/);
  });
});

describe("leisure windows from Ash HQ", () => {
  it("uses an approved window, and stops the moment the permission is revoked", () => {
    leisure.windows = [{ id: "w1", origin: "ash-hq", provenance: "live", weekday: null, date: null, start: "19:00", end: "21:00", tz: "UTC", note: null, validUntil: null, receivedAt: "2026-12-31T10:00:00Z", startsAt: "2027-01-01T19:00:00Z", endsAt: "2027-01-01T21:00:00Z", minutes: 120, activeNow: true, usableMinutes: 100 }];
    const a = ask("Recommend something I can finish in my approved free time");
    expect(a.state).toBe("ok");
    expect(a.stats.some((s) => s.label === "Approved window")).toBe(true);
    expect(a.cards.map((c) => c.mediaId)).toContain(ids.h);
    expect(a.offers[0]?.action).toBe("plan.create"); // offered, not done
    expect(db.prepare(`SELECT COUNT(*) n FROM plan_event`).get()).toEqual({ n: 0 });
    // Permission withdrawn: the bridge returns no windows, so nothing is assumed.
    leisure.windows = [];
    const b = ask("Recommend something I can finish in my approved free time");
    expect(b.state).toBe("insufficient");
    expect(b.cards).toEqual([]);
    expect(b.text).toMatch(/won't assume/);
  });
});
