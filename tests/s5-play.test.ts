import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase, setDbForTests, type DB } from "@/lib/db";
import { createMedia } from "@/lib/repo/media";
import { addCharacter } from "@/lib/repo/eco/ratings";
import { createFranchise } from "@/lib/repo/eco/franchises";
import { setFirstAppearance, characterRating } from "@/lib/s4/depth/characters";
import { addLore } from "@/lib/s4/depth/lore";
import { createCeremony } from "@/lib/s4/depth/awards";
import { createSubjectBoard, setSubjectEntries } from "@/lib/repo/eco/subjectBoards";
import { assignGroups, nextPow2, planBracket, roundRobin, seatFor, seedOrder } from "@/lib/s5/play/bracket";
import * as dr from "@/lib/s5/play/drafts";
import * as tn from "@/lib/s5/play/tournaments";
import * as mu from "@/lib/s5/play/matchups";
import { searchCandidates } from "@/lib/s5/play/entities";
import { ACTIONS_S5_PLAY } from "@/lib/intel/actions/s5-play";

// ALL DATA IS FICTIONAL test data in an in-memory database.
let db: DB;
beforeEach(() => {
  db = openDatabase(":memory:");
  setDbForTests(db);
});

/** A seeded random source so shuffles are reproducible. */
function rng(seed = 7) {
  let s = seed;
  return () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
}
function show(title: string, n = 12) {
  const m = createMedia({
    type: "anime",
    metadata: { title, year: 2020 },
    review: { rating: 4, status: "watching", watchedOn: null },
    segments: [{ kind: "season" as const, label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: n, episodes: Array.from({ length: n }, (_, i) => ({ number: i + 1, title: `Ep ${i + 1}`, airDate: null, overview: null, providerRef: null })) }],
  } as Parameters<typeof createMedia>[0]);
  const eps = (db.prepare(`SELECT e.id FROM episode e JOIN segment s ON s.id = e.segment_id WHERE s.media_id = ? ORDER BY e.number`).all(m.id) as { id: number }[]).map((e) => e.id);
  return { id: m.id, eps };
}
const watch = (epId: number) => db.prepare(`INSERT INTO episode_assessment (episode_id, state, watched_at, updated_at) VALUES (?, 'watched', ?, ?)`).run(epId, "2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z");
const film = (title: string, rating: number | null = 4) => createMedia({ type: "movie", metadata: { title, year: 2024 }, review: { rating, status: "completed", watchedOn: "2026-01-02" } } as Parameters<typeof createMedia>[0]).id;

/** A show where episode 1 is watched: characters first seen in ep 1 are visible, in ep 8 hidden. */
function cast() {
  const s = show("Fictional Lantern Academy");
  watch(s.eps[0]);
  const mk = (name: string, ep: number, role: "protagonist" | "antagonist" | "supporting" = "supporting") => {
    const c = addCharacter({ name, mediaId: s.id, role });
    setFirstAppearance(c.id, s.id, { episodeId: s.eps[ep] });
    return c.id;
  };
  return {
    show: s,
    hero: mk("Fictional Aster", 0, "protagonist"),
    rival: mk("Fictional Brin", 0, "antagonist"),
    friend: mk("Fictional Corra", 0),
    mentor: mk("Fictional Dace", 0),
    secret: mk("Fictional Twist Villain", 7, "antagonist"),
  };
}

/** Every table that isn't this area's own (or an append-only log) — must be byte-identical. */
function personalDigest() {
  const skip = new Set(["draft", "draft_participant", "draft_pick", "tournament", "tournament_entrant", "tournament_match", "tournament_log", "matchup", "audit_event", "history_event", "ranking_board", "board_entry", "board_top"]);
  const tables = (db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name`).all() as { name: string }[]).map((t) => t.name).filter((t) => !skip.has(t));
  return JSON.stringify(tables.map((t) => [t, (db.prepare(`SELECT * FROM "${t}"`).all() as unknown[]).map((r) => JSON.stringify(r)).sort()]));
}
const boardsDigest = () => JSON.stringify(["ranking_board", "board_entry", "board_top"].map((t) => db.prepare(`SELECT * FROM "${t}" ORDER BY rowid`).all()));

const chars = (n: number) => Array.from({ length: n }, (_, i) => addCharacter({ name: `Fictional Entrant ${i + 1}` }).id);
const refs = (ids: number[]) => ids.map((entityId) => ({ entity: "character" as const, entityId }));

describe("bracket maths", () => {
  it("standard seed order and sizes", () => {
    expect(seedOrder(8)).toEqual([1, 8, 4, 5, 2, 7, 3, 6]);
    expect(nextPow2(5)).toBe(8);
    expect(nextPow2(12)).toBe(16);
    expect(nextPow2(32)).toBe(32);
  });
  it.each([[8, 0], [16, 0], [32, 0], [5, 3], [12, 4], [64, 0], [4, 0], [2, 0], [3, 1]])("%i entrants → %i byes, never two byes together, top seeds get them", (n, byes) => {
    const p = planBracket(n);
    const r1 = p.matches.filter((m) => m.round === 1);
    expect(r1.length).toBe(p.size / 2);
    expect(r1.filter((m) => m.bSeed == null).length).toBe(byes);
    expect(r1.every((m) => m.aSeed != null)).toBe(true);
    const byeSeeds = r1.filter((m) => m.bSeed == null).map((m) => m.aSeed).sort((a, b) => a! - b!);
    expect(byeSeeds).toEqual(Array.from({ length: byes }, (_, i) => i + 1));
    // every seed appears exactly once
    const seen = r1.flatMap((m) => [m.aSeed, m.bSeed]).filter((x) => x != null).sort((a, b) => a! - b!);
    expect(seen).toEqual(Array.from({ length: n }, (_, i) => i + 1));
    expect(p.matches.length).toBe(p.size - 1);
  });
  it("groups are spread snake-wise and round robin covers every pair once", () => {
    expect(assignGroups(8, 2)).toEqual([[1, 4, 5, 8], [2, 3, 6, 7]]);
    for (const n of [3, 4, 5, 6]) {
      const pairs = roundRobin(n).flat().map(([a, b]) => [Math.min(a, b), Math.max(a, b)].join("-"));
      expect(new Set(pairs).size).toBe((n * (n - 1)) / 2);
      expect(pairs.length).toBe((n * (n - 1)) / 2);
    }
  });
  it("snake and linear draft order", () => {
    expect([1, 2, 3, 4, 5, 6].map((p) => seatFor(p, 3, "snake").seat)).toEqual([0, 1, 2, 2, 1, 0]);
    expect([1, 2, 3, 4, 5, 6].map((p) => seatFor(p, 3, "linear").seat)).toEqual([0, 1, 2, 0, 1, 2]);
  });
});

describe("drafts", () => {
  it("character draft: snake order picks, search excludes taken and spoiler-hidden characters", () => {
    const c = cast();
    const id = dr.createDraft({ name: "Fictional crew", pool: "character", rounds: 2, participants: ["You", "Sam"] });
    let v = dr.getDraft(id);
    expect(v.onClock?.participantId).toBe(v.participants[0].id);
    const offered = dr.draftCandidates(id).map((x) => x.entityId);
    expect(offered).toContain(c.hero);
    expect(offered).not.toContain(c.secret);
    // Not by typing its name either.
    expect(dr.draftCandidates(id, "Twist")).toEqual([]);
    expect(JSON.stringify(searchCandidates("mixed", "Twist"))).not.toContain("Twist");
    v = dr.makePick(id, { ref: { entity: "character", entityId: c.hero } });
    expect(v.onClock?.participantId).toBe(v.participants[1].id);
    expect(dr.draftCandidates(id).map((x) => x.entityId)).not.toContain(c.hero);
    expect(() => dr.makePick(id, { ref: { entity: "character", entityId: c.hero } })).toThrow(/Already picked/);
    // Hidden characters can't be picked, with the same message as a missing one.
    expect(() => dr.makePick(id, { ref: { entity: "character", entityId: c.secret } })).toThrow(/isn't in your library/);
    expect(() => dr.makePick(id, { ref: { entity: "character", entityId: 99999 } })).toThrow(/isn't in your library/);
    // …unless spoilers are explicitly shown.
    expect(dr.draftCandidates(id, "", { reveal: true }).map((x) => x.entityId)).toContain(c.secret);
    v = dr.makePick(id, { ref: { entity: "character", entityId: c.rival } });
    // snake: Sam picks again
    expect(v.onClock?.participantId).toBe(v.participants[1].id);
    dr.makePick(id, { ref: { entity: "character", entityId: c.friend } });
    v = dr.makePick(id, { ref: { entity: "character", entityId: c.mentor } });
    expect(v.status).toBe("complete");
    expect(v.onClock).toBeNull();
    expect(v.participants[0].picks.map((p) => p.card.entityId)).toEqual([c.hero, c.mentor]);
    // completing a draft is recorded in the Time Machine (not as a rating change)
    expect((db.prepare(`SELECT kind, subject FROM history_event`).all() as { kind: string; subject: string }[])).toEqual([{ kind: "draft_completed", subject: "draft" }]);
  });

  it("a pick that later becomes hidden is shown as an opaque placeholder", () => {
    const c = cast();
    const id = dr.createDraft({ name: "Fictional", pool: "character", rounds: 1 });
    dr.makePick(id, { ref: { entity: "character", entityId: c.secret } }, { reveal: true });
    const v = dr.getDraft(id);
    expect(v.picks[0].card).toMatchObject({ withheld: true, entityId: 0, title: "Hidden character", imageUrl: null, href: null });
    expect(JSON.stringify(v)).not.toContain("Twist");
    expect(JSON.stringify(dr.listDrafts())).not.toContain("Twist");
    expect(dr.getDraft(id, { reveal: true }).picks[0].card.title).toBe("Fictional Twist Villain");
  });

  it("role and format restrictions (villains template) and franchise restriction", () => {
    const c = cast();
    const id = dr.createFromTemplate("villains");
    const offered = dr.draftCandidates(id).map((x) => x.entityId);
    expect(offered).toEqual([c.rival]); // the twist villain is hidden; heroes aren't antagonists
    expect(() => dr.makePick(id, { ref: { entity: "character", entityId: c.hero } })).toThrow(/antagonist/);
    const fr = createFranchise({ name: "Fictional Franchise", mediaIds: [] });
    const other = dr.createDraft({ name: "Franchise only", pool: "character", rules: { franchiseId: fr.id } });
    expect(dr.draftCandidates(other)).toEqual([]);
    expect(() => dr.makePick(other, { ref: { entity: "character", entityId: c.hero } })).toThrow(/franchise/);
    const kinds = dr.createFromTemplate("gaming");
    expect(() => dr.makePick(kinds, { ref: { entity: "character", entityId: c.hero } })).toThrow(/format/);
  });

  it("budget and roster spots", () => {
    const ids = chars(4);
    const id = dr.createDraft({ name: "Budget", pool: "character", rounds: 2, budget: 10, rules: { slots: ["Leader", "Support"] }, participants: ["You"] });
    expect(() => dr.makePick(id, { ref: { entity: "character", entityId: ids[0] }, slot: "Leader" })).toThrow(/cost/);
    expect(() => dr.makePick(id, { ref: { entity: "character", entityId: ids[0] }, cost: 3 })).toThrow(/roster spot/);
    expect(() => dr.makePick(id, { ref: { entity: "character", entityId: ids[0] }, slot: "Tank", cost: 3 })).toThrow(/isn't one of/);
    dr.makePick(id, { ref: { entity: "character", entityId: ids[0] }, slot: "Leader", cost: 8 });
    expect(() => dr.makePick(id, { ref: { entity: "character", entityId: ids[1] }, slot: "Leader", cost: 1 })).toThrow(/already filled/);
    expect(() => dr.makePick(id, { ref: { entity: "character", entityId: ids[1] }, slot: "Support", cost: 3 })).toThrow(/Over budget/);
    const v = dr.makePick(id, { ref: { entity: "character", entityId: ids[1] }, slot: "Support", cost: 2 });
    expect(v.participants[0].spent).toBe(10);
    expect(v.status).toBe("complete");
  });

  it("pools: titles, franchises, factions and custom entries", () => {
    const f = film("Fictional Night Film");
    const fr = createFranchise({ name: "Fictional Saga", mediaIds: [f] });
    const fac = addLore({ kind: "faction", name: "Fictional Guild" });
    const loc = addLore({ kind: "location", name: "Fictional City" });
    expect(searchCandidates("movie").map((x) => x.entityId)).toEqual([f]);
    expect(searchCandidates("anime")).toEqual([]);
    expect(searchCandidates("franchise").map((x) => x.entityId)).toEqual([fr.id]);
    expect(searchCandidates("faction").map((x) => x.entityId)).toEqual([fac.id]);
    expect(searchCandidates("faction").map((x) => x.entityId)).not.toContain(loc.id);
    const mixed = dr.createDraft({ name: "Crossover", pool: "mixed", rounds: 3 });
    dr.makePick(mixed, { ref: { entity: "faction", entityId: fac.id } });
    dr.makePick(mixed, { ref: { entity: "custom", customLabel: "A fictional custom hero" } });
    expect(() => dr.makePick(mixed, { ref: { entity: "custom", customLabel: "a FICTIONAL custom hero" } })).toThrow(/Already picked/);
    const v = dr.makePick(mixed, { ref: { entity: "media", entityId: f } });
    expect(v.picks.map((p) => p.card.title)).toEqual(["Fictional Guild", "A fictional custom hero", "Fictional Night Film"]);
    const movies = dr.createDraft({ name: "Movies", pool: "movie" });
    expect(() => dr.makePick(movies, { ref: { entity: "custom", customLabel: "x" } })).toThrow(/Anything/);
    expect(() => dr.makePick(movies, { ref: { entity: "faction", entityId: fac.id } })).toThrow(/pool/);
  });

  it("randomised order, undo, replace, duplicate (copied_from), soft delete and restore", () => {
    const ids = chars(6);
    const id = dr.createDraft({ name: "Order", pool: "character", rounds: 2, participants: ["A", "B", "C"] });
    const before = dr.getDraft(id).participants.map((p) => p.name);
    const after = dr.randomizeOrder(id, rng(3)).participants.map((p) => p.name);
    expect([...after].sort()).toEqual([...before].sort());
    dr.makePick(id, { ref: { entity: "character", entityId: ids[0] } });
    expect(() => dr.randomizeOrder(id)).toThrow(/locked/);
    expect(() => dr.setParticipants(id, ["X"])).toThrow(/rename/);
    let v = dr.makePick(id, { ref: { entity: "character", entityId: ids[1] } });
    v = dr.replacePick(v.picks[1].id, { ref: { entity: "character", entityId: ids[2] } });
    expect(v.picks[1].card.entityId).toBe(ids[2]);
    v = dr.undoLastPick(id);
    expect(v.picks.length).toBe(1);
    expect(v.onClock?.pickNo).toBe(2);
    const copy = dr.duplicateDraft(id);
    const cv = dr.getDraft(copy);
    expect(cv.copiedFrom).toEqual({ id, name: "Order" });
    expect(cv.picks).toEqual([]);
    expect(cv.participants.map((p) => p.name)).toEqual(after);
    const copy2 = dr.duplicateDraft(id, { withPicks: true });
    expect(dr.getDraft(copy2).picks.map((p) => p.card.entityId)).toEqual([ids[0]]);
    dr.deleteDraft(id);
    expect(dr.listDrafts().map((d) => d.id)).not.toContain(id);
    expect(dr.listDrafts({ deleted: true }).map((d) => d.id)).toEqual([id]);
    expect(() => dr.makePick(id, { ref: { entity: "character", entityId: ids[3] } })).toThrow(/Recently deleted/);
    dr.restoreDraft(id);
    expect(dr.getDraft(id).picks.length).toBe(1);
    expect(dr.listDrafts().map((d) => d.id)).toContain(id);
  });
});

describe("tournaments", () => {
  function playAll(tid: number, pick: (m: tn.MatchView) => number = (m) => m.aId!) {
    for (let i = 0; i < 200; i++) {
      const v = tn.getTournament(tid);
      const m = [...v.groups.flatMap((g) => g.matches), ...v.rounds.flatMap((r) => r.matches)].find((x) => x.ready);
      if (!m) return v;
      tn.decide(m.id, pick(m));
    }
    throw new Error("didn't finish");
  }

  it.each([8, 16, 32, 5, 12])("%i entrants: full single-elimination run to a champion", (n) => {
    const ids = chars(n);
    const tid = tn.createTournament({ name: `Fictional ${n}`, entrants: refs(ids) });
    const v0 = tn.getTournament(tid);
    expect(v0.entrants.map((e) => e.seed)).toEqual(Array.from({ length: n }, (_, i) => i + 1));
    const size = nextPow2(n);
    expect(v0.rounds.length).toBe(Math.log2(size));
    expect(v0.rounds[0].matches.filter((m) => m.bye).length).toBe(size - n);
    // bye winners already placed in round 2
    for (const m of v0.rounds[0].matches.filter((x) => x.bye)) expect(m.winnerId).toBe(m.aId);
    const done = playAll(tid, (m) => {
      const seed = (id: number) => v0.entrants.find((e) => e.id === id)!.seed;
      return seed(m.aId!) < seed(m.bId!) ? m.aId! : m.bId!; // favourite always wins
    });
    expect(done.status).toBe("complete");
    expect(done.championId).toBe(v0.entrants.find((e) => e.seed === 1)!.id);
    expect(done.rounds.at(-1)!.name).toBe("Final");
    expect(done.log.filter((l) => l.action === "pick").length).toBe(n - 1); // every real match (byes aren't picks)
    expect(done.log.at(-1)!.action).toBe("complete");
    expect(db.prepare(`SELECT kind FROM history_event`).all()).toEqual([{ kind: "tournament_completed" }]);
  });

  it("random seeding is a permutation and manual reseed works in setup", () => {
    const ids = chars(8);
    const tid = tn.createTournament({ name: "Fictional random", entrants: refs(ids), seeding: "random", start: false }, { rnd: rng(11) });
    let v = tn.getTournament(tid);
    expect(v.status).toBe("setup");
    const order = v.entrants.map((e) => e.card.entityId);
    expect([...order].sort()).toEqual([...ids].sort());
    expect(order).not.toEqual(ids);
    v = tn.reseed(tid, [...v.entrants].reverse().map((e) => e.id));
    expect(v.entrants.map((e) => e.card.entityId)).toEqual([...order].reverse());
    tn.startTournament(tid);
    expect(() => tn.reseed(tid, v.entrants.map((e) => e.id))).toThrow(/fixed/);
  });

  it("undo cascades to dependent results, correction re-routes, the log keeps everything, reload preserves it", () => {
    const ids = chars(8);
    const tid = tn.createTournament({ name: "Fictional cascade", entrants: refs(ids) });
    const v0 = tn.getTournament(tid);
    const r1 = v0.rounds[0].matches;
    tn.decide(r1[0].id, r1[0].aId!, { note: "Close one", tiebreak: "Decided on style" });
    tn.decide(r1[1].id, r1[1].bId!);
    let v = tn.getTournament(tid);
    const semi = v.rounds[1].matches[0];
    expect([semi.aId, semi.bId]).toEqual([r1[0].aId, r1[1].bId]);
    tn.decide(semi.id, semi.aId!);
    // finish the other half so the final has a result too
    tn.decide(r1[2].id, r1[2].aId!);
    tn.decide(r1[3].id, r1[3].aId!);
    v = tn.getTournament(tid);
    tn.decide(v.rounds[1].matches[1].id, v.rounds[1].matches[1].aId!);
    v = tn.getTournament(tid);
    tn.decide(v.rounds[2].matches[0].id, v.rounds[2].matches[0].aId!);
    v = tn.getTournament(tid);
    expect(v.status).toBe("complete");
    expect(() => tn.undoResult(r1[0].id)).toThrow(/reopen/);
    tn.reopenTournament(tid);
    // Undo the first quarterfinal: its semi and the final are cleared too.
    v = tn.undoResult(r1[0].id);
    expect(v.rounds[0].matches[0].winnerId).toBeNull();
    expect(v.rounds[1].matches[0]).toMatchObject({ aId: null, winnerId: null });
    expect(v.rounds[2].matches[0]).toMatchObject({ aId: null, winnerId: null });
    // the other semi is untouched
    expect(v.rounds[1].matches[1].winnerId).not.toBeNull();
    expect(v.championId).toBeNull();
    const undos = v.log.filter((l) => l.action === "undo");
    expect(undos.length).toBe(3);
    expect(undos.filter((l) => l.detail.cascadeFrom === r1[0].id).length).toBe(2);
    expect(undos.every((l) => typeof l.detail.previousWinner === "number")).toBe(true);
    expect(undos.find((l) => l.matchId === r1[0].id)!.detail).toMatchObject({ note: "Close one", tiebreak: "Decided on style" });
    // Correction: the other side of QF2 wins instead; the semi that had the old winner is cleared.
    tn.decide(r1[0].id, r1[0].aId!);
    v = tn.getTournament(tid);
    tn.decide(v.rounds[1].matches[0].id, v.rounds[1].matches[0].bId!);
    v = tn.decide(r1[1].id, r1[1].aId!);
    expect(v.rounds[1].matches[0]).toMatchObject({ aId: r1[0].aId, bId: r1[1].aId, winnerId: null });
    const corr = v.log.filter((l) => l.action === "correct");
    expect(corr).toHaveLength(1);
    expect(corr[0].detail).toMatchObject({ from: r1[1].bId, to: r1[1].aId });
    // Log integrity: ids increase, nothing was rewritten.
    const logIds = v.log.map((l) => l.id);
    expect([...logIds].sort((a, b) => a - b)).toEqual(logIds);
    expect(v.log.map((l) => l.action)).toEqual(["seed", "pick", "pick", "pick", "pick", "pick", "pick", "pick", "complete", "reopen", "undo", "undo", "undo", "pick", "pick", "correct", "undo"]);
    // "Reload": a fresh read from the database gives the same thing.
    expect(tn.getTournament(tid)).toEqual(v);
    // undoLast clears the most recent result standing
    const before = tn.getTournament(tid).rounds[0].matches[1].winnerId;
    expect(before).toBe(r1[1].aId);
    v = tn.undoLast(tid);
    expect(v.rounds[0].matches[1].winnerId).toBeNull();
  });

  it("byes can't be undone or decided; only the two in a match can win", () => {
    const ids = chars(5);
    const tid = tn.createTournament({ name: "Fictional byes", entrants: refs(ids) });
    const v = tn.getTournament(tid);
    const bye = v.rounds[0].matches.find((m) => m.bye)!;
    expect(() => tn.undoResult(bye.id)).toThrow(/bye/);
    const real = v.rounds[0].matches.find((m) => m.ready)!;
    expect(() => tn.decide(real.id, bye.aId!)).toThrow(/one of the two/);
    const later = v.rounds[1].matches.find((m) => !m.ready)!;
    expect(() => tn.decide(later.id, later.aId ?? 1)).toThrow();
  });

  it("group stage feeds a bracket; changing a group result clears the bracket (logged)", () => {
    const ids = chars(8);
    const tid = tn.createTournament({ name: "Fictional groups", entrants: refs(ids), format: "groups", groups: { count: 2, advance: 2 } });
    let v = tn.getTournament(tid);
    expect(v.stage).toBe("groups");
    expect(v.groups.map((g) => g.matches.length)).toEqual([6, 6]);
    expect(v.rounds).toEqual([]);
    const seedOf = (id: number) => v.entrants.find((e) => e.id === id)!.seed;
    for (const g of v.groups) for (const m of g.matches) tn.decide(m.id, seedOf(m.aId!) < seedOf(m.bId!) ? m.aId! : m.bId!);
    v = tn.getTournament(tid);
    expect(v.stage).toBe("bracket");
    expect(v.rounds[0].matches).toHaveLength(2);
    const a1 = v.groups[0].standings[0].entrantId, b2 = v.groups[1].standings[1].entrantId;
    expect([v.rounds[0].matches[0].aId, v.rounds[0].matches[0].bId]).toEqual([a1, b2]); // A1 v B2
    expect(v.groups[0].standings.filter((s) => s.advances)).toHaveLength(2);
    tn.decide(v.rounds[0].matches[0].id, v.rounds[0].matches[0].aId!);
    // Correct a group result: bracket rebuilt from the new standings, old bracket results logged.
    const gm = v.groups[0].matches[0];
    v = tn.decide(gm.id, gm.winnerId === gm.aId ? gm.bId! : gm.aId!);
    expect(v.rounds[0].matches.every((m) => m.winnerId == null)).toBe(true);
    expect(v.log.some((l) => l.detail.bracketCleared === true && Array.isArray(l.detail.matches))).toBe(true);
    // Undo a group result: back to the group stage.
    v = tn.undoResult(gm.id);
    expect(v.stage).toBe("groups");
    expect(v.rounds).toEqual([]);
    expect(() => tn.createTournament({ name: "x", entrants: refs(ids.slice(0, 5)), format: "groups", groups: { count: 2, advance: 1 } })).toThrow(/at least 3/);
  });

  it("from a draft: picks as entrants or each seat's team", () => {
    const c = cast();
    const id = dr.createDraft({ name: "Fictional crew", pool: "character", rounds: 2, participants: ["You", "Sam"] });
    for (const x of [c.hero, c.rival, c.friend, c.mentor]) dr.makePick(id, { ref: { entity: "character", entityId: x } });
    const tid = tn.tournamentFromDraft(id);
    const v = tn.getTournament(tid);
    expect(v.draft).toEqual({ id, name: "Fictional crew" });
    expect(v.entrants.map((e) => e.card.entityId)).toEqual([c.hero, c.rival, c.friend, c.mentor]);
    expect(dr.getDraft(id).tournaments.map((t) => t.id)).toEqual([tid]);
    const teams = tn.getTournament(tn.tournamentFromDraft(id, { mode: "teams" }));
    expect(teams.entrants.map((e) => e.card.title)).toEqual(["You's team", "Sam's team"]);
  });

  it("spoiler-hidden characters are never accepted as entrants and are opaque if they become hidden", () => {
    const c = cast();
    expect(() => tn.createTournament({ name: "x", entrants: refs([c.hero, c.secret]) })).toThrow(/isn't in your library/);
    const tid = tn.createTournament({ name: "Fictional reveal", entrants: refs([c.hero, c.secret]) }, { reveal: true });
    const v = tn.getTournament(tid);
    expect(v.entrants[1].card).toMatchObject({ withheld: true, entityId: 0, title: "Hidden character" });
    expect(JSON.stringify(v)).not.toContain("Twist");
    expect(JSON.stringify(tn.listTournaments())).not.toContain("Twist");
    expect(JSON.stringify(ACTIONS_S5_PLAY["play.tournament.get"].run({ id: tid }))).not.toContain("Twist");
    expect(JSON.stringify(ACTIONS_S5_PLAY["play.search"].run({ pool: "character", q: "Fictional" }))).not.toContain("Twist");
  });

  it("matchup history across tournaments, soft delete and restore", () => {
    const ids = chars(2);
    const t1 = tn.createTournament({ name: "Fictional first", entrants: refs(ids) });
    const m1 = tn.getTournament(t1).rounds[0].matches[0];
    tn.decide(m1.id, m1.bId!);
    const t2 = tn.createTournament({ name: "Fictional rematch", entrants: refs([ids[1], ids[0]]) });
    const m2 = tn.getTournament(t2).rounds[0].matches[0];
    expect(m2.history).toEqual([{ tournamentId: t1, tournamentName: "Fictional first", winnerSide: "a" }]);
    tn.deleteTournament(t1);
    expect(tn.getTournament(t2).rounds[0].matches[0].history).toEqual([]);
    expect(tn.listTournaments({ deleted: true }).map((t) => t.id)).toEqual([t1]);
    tn.restoreTournament(t1);
    expect(tn.listTournaments().map((t) => t.id).sort()).toEqual([t1, t2].sort());
  });
});

describe("consistency: drafts, tournaments and matchups never change your opinions", () => {
  it("ratings, character ratings, boards and Awards are untouched; toBoard makes a NEW board only with confirmation", () => {
    const c = cast();
    characterRating(c.hero, 4.5);
    const f1 = film("Fictional Alpha", 3), f2 = film("Fictional Beta", 5);
    const board = createSubjectBoard("Fictional existing board", "character");
    setSubjectEntries(board, [{ entityId: c.rival }, { entityId: c.hero }]);
    createCeremony({ name: "Fictional Awards", year: 2026, withDefaults: true });
    const before = personalDigest();
    const boardsBefore = boardsDigest();

    const d = dr.createDraft({ name: "Fictional", pool: "mixed", rounds: 2, participants: ["You", "Sam"] });
    for (const r of [{ entity: "character" as const, entityId: c.hero }, { entity: "media" as const, entityId: f1 }, { entity: "character" as const, entityId: c.rival }, { entity: "media" as const, entityId: f2 }]) dr.makePick(d, { ref: r });
    const tid = tn.tournamentFromDraft(d);
    let v = tn.getTournament(tid);
    while (true) {
      const m = v.rounds.flatMap((r) => r.matches).find((x) => x.ready);
      if (!m) break;
      v = tn.decide(m.id, m.bId!);
    }
    expect(v.status).toBe("complete");
    tn.reopenTournament(tid);
    tn.undoResult(v.rounds[0].matches[0].id);
    const mid = mu.createMatchup({ aCharacterId: c.hero, bCharacterId: c.rival, factors: [{ key: "speed", basis: "rating", edge: "a" }], winner: "a" });
    mu.updateMatchup(mid, { conclusion: "Fictional opinion" });
    expect(personalDigest()).toBe(before);
    expect(boardsDigest()).toBe(boardsBefore);

    // Explicit copy into a NEW board.
    const t2 = tn.createTournament({ name: "Fictional to board", entrants: refs([c.hero, c.rival, c.friend]) });
    let v2 = tn.getTournament(t2);
    expect(() => tn.toBoard(t2, "character", { confirm: true })).toThrow(/Finish/);
    while (true) {
      const m = v2.rounds.flatMap((r) => r.matches).find((x) => x.ready);
      if (!m) break;
      v2 = tn.decide(m.id, m.aId!);
    }
    expect(() => ACTIONS_S5_PLAY["play.tournament.toBoard"].schema.parse({ id: t2, subject: "character" })).toThrow();
    const r = tn.toBoard(t2, "character", { confirm: true });
    expect(r.added).toBe(3);
    const entries = db.prepare(`SELECT entity_id FROM board_entry WHERE board_id = ? ORDER BY position`).all(r.boardId) as { entity_id: number }[];
    expect(entries.map((e) => e.entity_id)).toEqual([c.hero, c.rival, c.friend]); // champion, finalist, then out in round 1
    // the existing board is unchanged
    expect(db.prepare(`SELECT entity_id FROM board_entry WHERE board_id = ? ORDER BY position`).all(board)).toEqual([{ entity_id: c.rival }, { entity_id: c.hero }]);
    expect(personalDigest()).toBe(before);
  });
});

describe("matchups", () => {
  it("labelled factors, spoiler-hidden versions and factors, edits keep what you can't see", () => {
    const c = cast();
    const s = c.show;
    const id = mu.createMatchup(
      {
        aCharacterId: c.hero, bCharacterId: c.rival, aVersion: "Academy uniform", bVersion: "Final form", bPosition: { mediaId: s.id, episodeId: s.eps[10] },
        conditions: "Fictional arena, no prep",
        factors: [
          { key: "speed", basis: "documented", a: "Fast", b: "Faster", edge: "b", source: "Ep 1" },
          { key: "abilities", basis: "speculation", a: "?", b: "Late-story power", edge: "b", position: { mediaId: s.id, episodeId: s.eps[9] } },
          { key: "intelligence", basis: "rating", edge: "a" },
        ],
        conclusion: "My call: Aster, narrowly",
        winner: "a",
      },
    );
    let v = mu.getMatchup(id);
    expect(v.title).toBe("Fictional Aster vs Fictional Brin");
    expect(v.b).toMatchObject({ version: "", versionHidden: true, versionPosition: null });
    expect(v.a.version).toBe("Academy uniform");
    expect(v.factors.map((f) => f.key)).toEqual(["speed", "intelligence"]);
    expect(v.withheldFactors).toBe(1);
    expect(JSON.stringify(v)).not.toContain("Late-story");
    expect(JSON.stringify(v)).not.toContain("Final form");
    expect(v.factors[0].basis).toBe("documented");
    expect(v.tally).toEqual({ a: 1, b: 1, even: 0 });
    // Edit visible factors and the B version: the hidden ones are kept exactly as stored.
    v = mu.updateMatchup(id, { factors: [{ ...v.factors[0], edge: "even" }], bVersion: "overwritten?" });
    const rv = mu.getMatchup(id, { reveal: true });
    expect(rv.b.version).toBe("Final form");
    expect(rv.factors.map((f) => f.key)).toEqual(["speed", "abilities"]);
    expect(rv.factors[0].edge).toBe("even");
    // every factor needs a basis
    expect(() => ACTIONS_S5_PLAY["play.matchup.create"].schema.parse({ factors: [{ key: "speed" }] })).toThrow();
    // a hidden character side withholds the whole write-up
    const hid = mu.createMatchup({ aCharacterId: c.hero, bCharacterId: c.secret, conclusion: "Twist wins" }, { reveal: true });
    const hv = mu.getMatchup(hid);
    expect(hv.b).toMatchObject({ withheld: true, name: "Hidden character", characterId: null });
    expect(JSON.stringify(hv)).not.toContain("Twist");
    expect(() => mu.createMatchup({ aCharacterId: c.secret, bCharacterId: c.hero })).toThrow(/isn't in your library/);
    expect(() => mu.updateMatchup(hid, { conclusion: "x" })).toThrow(/spoilers/);
    mu.deleteMatchup(id);
    expect(mu.listMatchups().map((m) => m.id)).toEqual([hid]);
    mu.restoreMatchup(id);
    expect(mu.listMatchups().length).toBe(2);
  });
});
