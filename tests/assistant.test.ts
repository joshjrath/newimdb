import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase, setDbForTests, type DB } from "@/lib/db";
import { createMedia } from "@/lib/repo/media";
import { createFranchise } from "@/lib/repo/eco/franchises";
import { createSpace, setSpaceItem } from "@/lib/repo/eco/spaces";
import { setSettings } from "@/lib/repo/eco/prefs";
import { todayIn, addDays } from "@/lib/analytics/time";
import { ask } from "@/lib/intel/assistant";
import { parse } from "@/lib/intel/assistant/parse";
import { HELP_EXAMPLES } from "@/lib/intel/assistant/answers";
import { suggestionsFor } from "@/lib/intel/assistant/suggest";
import fs from "node:fs";

// Every literal follow-up question offered by an answer handler.
const FOLLOW = [...fs.readFileSync("src/lib/intel/assistant/answers.ts", "utf8").matchAll(/"((?:What|Which|Who|How|Where|Are|Build)[^"$`]*\?)"/g)].map((m) => m[1]);

/**
 * A small fictional library (every title, person and character below is invented). The tests
 * check that each question kind is understood, and that every answer points at real records.
 */
let db: DB;
let today: string;
const NOW = new Date().toISOString();
const ids: Record<string, number> = {};

function film(key: string, title: string, o: { rating?: number | null; watchedOn?: string | null; runtime?: number | null; status?: string; genres?: string[]; year?: number } = {}) {
  const m = createMedia({ type: "movie", metadata: { title, runtimeMin: o.runtime === undefined ? 100 : o.runtime, year: o.year ?? 2020, genres: o.genres ?? [] } as never, review: { status: o.status ?? "completed", rating: o.rating ?? null, watchedOn: o.watchedOn ?? null } as never });
  ids[key] = m.id;
  return m.id;
}
function show(key: string, type: "tv" | "anime", title: string, n: number, o: { runtime?: number | null; status?: string; rating?: number | null; genres?: string[] } = {}) {
  const m = createMedia({
    type,
    metadata: { title, runtimeMin: o.runtime ?? 24, genres: o.genres ?? [] } as never,
    review: { status: o.status ?? "watching", rating: o.rating ?? null } as never,
    segments: [{ kind: "season", label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: n, episodes: Array.from({ length: n }, (_, i) => ({ number: i + 1, title: `Secret Episode Title ${i + 1}`, airDate: null, overview: null, providerRef: null })) }],
  });
  ids[key] = m.id;
  return (db.prepare(`SELECT e.id FROM episode e JOIN segment s ON s.id = e.segment_id WHERE s.media_id = ? ORDER BY e.number`).all(m.id) as { id: number }[]).map((e) => e.id);
}
const watchEp = (episodeId: number, day: string) => db.prepare(`INSERT INTO episode_assessment (episode_id, state, watched_at, updated_at) VALUES (?, 'watched', ?, ?)`).run(episodeId, `${day}T20:00:00.000Z`, NOW);
function game(key: string, title: string, o: { percent?: number; status?: string; lastSession?: string | null; estimate?: number } = {}) {
  const m = createMedia({ type: "game", metadata: { title } as never, review: { status: o.status ?? "watching" } as never });
  ids[key] = m.id;
  db.prepare(`INSERT INTO run (uid, media_id, number, outcome, percent, created_at, updated_at) VALUES (?, ?, 1, 'active', ?, ?, ?)`).run(`run-${key}`, m.id, o.percent ?? null, NOW, NOW);
  if (o.lastSession) db.prepare(`INSERT INTO activity_session (uid, media_id, kind, started_at, duration_min, created_at, updated_at) VALUES (?, ?, 'play', ?, 90, ?, ?)`).run(`s-${key}`, m.id, `${o.lastSession}T19:00:00.000Z`, NOW, NOW);
  if (o.estimate) db.prepare(`INSERT INTO duration_estimate (media_id, minutes, scope, updated_at) VALUES (?, ?, 'main', ?)`).run(m.id, o.estimate, NOW);
  return m.id;
}

beforeEach(() => {
  db = openDatabase(":memory:");
  setDbForTests(db);
  today = todayIn("UTC");
  const lastYear = String(Number(today.slice(0, 4)) - 1);
  // Films
  film("harbor", "Harbor of Glass", { rating: 5, watchedOn: `${lastYear}-03-14`, genres: ["Drama", "Mystery"] });
  film("lantern", "The Lantern Keeper", { rating: 4.5, watchedOn: `${lastYear}-07-02`, genres: ["Drama"] });
  film("copper", "Copper Skies", { rating: 2, watchedOn: `${lastYear}-09-20`, genres: ["Action"] });
  film("velvet", "Velvet Static", { rating: 4, watchedOn: today, genres: ["Mystery", "Drama"] });
  film("quiet", "Quiet Orchard", { rating: null, watchedOn: today, genres: ["Drama"] });
  film("dune", "Moth Parade", { status: "plan", runtime: 95, genres: ["Comedy"] });
  film("long", "The Endless Corridor", { status: "plan", runtime: 200, genres: ["Drama"] });
  film("a1", "Iron Tide", { rating: 2.5, watchedOn: `${lastYear}-01-10`, genres: ["Action"] });
  film("a2", "Saltwind", { rating: 3, watchedOn: `${lastYear}-02-10`, genres: ["Action", "Mystery"] });
  // Anime: nearly done vs barely started
  const star = show("star", "anime", "Starfall Academy", 12, { genres: ["Drama"] });
  star.slice(0, 10).forEach((e, i) => watchEp(e, addDays(today, -30 + i)));
  const ember = show("ember", "anime", "Ember Protocol", 24, { genres: ["Action"] });
  ember.slice(0, 3).forEach((e, i) => watchEp(e, addDays(today, -200 + i)));
  // A TV show
  const tv = show("court", "tv", "Night Court of Owls", 8, { runtime: 45, genres: ["Mystery"] });
  tv.slice(0, 2).forEach((e, i) => watchEp(e, addDays(today, -3 + i)));
  // Games
  game("forge", "Forgeheart", { percent: 60, lastSession: addDays(today, -400), estimate: 1200 });
  game("tide", "Tidecaller", { percent: 20, lastSession: addDays(today, -15) });
  // Queue
  db.prepare(`INSERT INTO queue_item (uid, media_id, space_id, lane, position, note, added_at, updated_at) VALUES ('q1', ?, NULL, 'up_next', 0, '', ?, ?)`).run(ids.dune, NOW, NOW);
  // People and Together
  const sp = createSpace({ name: "Couch Club", members: ["Robin Vale"] });
  setSpaceItem(sp.id, ids.court, "active");
  // A franchise with an upcoming release
  film("fr1", "Glass Harbor Origins", { rating: 4.5, watchedOn: `${lastYear}-05-05`, year: 2018, genres: ["Drama"] });
  film("fr2", "Glass Harbor Returns", { status: "plan", year: 2021, runtime: 110, genres: ["Drama"] });
  film("fr3", "Glass Harbor Finale", { status: "plan", year: 2030, runtime: 120, genres: ["Drama"] });
  const f = createFranchise({ name: "Glass Harbor Saga", mediaIds: [ids.fr1, ids.fr2, ids.fr3] });
  db.prepare(`UPDATE franchise_member SET order_position = CASE media_id WHEN ? THEN 1 WHEN ? THEN 2 ELSE 3 END WHERE franchise_id = ?`).run(ids.fr1, ids.fr2, f.id);
  db.prepare(`INSERT INTO release_event (uid, media_id, kind, date, precision, status, created_at, updated_at) VALUES ('r1', ?, 'cinema', ?, 'day', 'scheduled', ?, ?)`).run(ids.fr3, addDays(today, 40), NOW, NOW);
  // Characters: one safe, one first appearing beyond your frontier in Ember Protocol (ep 20)
  const ch = db.prepare(`INSERT INTO character (uid, name, rating, favorite, created_at, updated_at) VALUES (?,?,?,?,?,?) RETURNING id`);
  const mira = (ch.get("c1", "Mira Solen", 5, 1, NOW, NOW) as { id: number }).id;
  const hidden = (ch.get("c2", "The Masked Regent", 4.5, 0, NOW, NOW) as { id: number }).id;
  const role = db.prepare(`INSERT INTO character_role (character_id, media_id, role, first_sort) VALUES (?,?,?,?)`);
  role.run(mira, ids.star, "protagonist", 1);
  role.run(hidden, ids.ember, "antagonist", 20);
  // A service
  db.prepare(`INSERT INTO service (uid, name, category, cost_cents, currency, billing, status, created_at, updated_at) VALUES ('sv1','StreamBox','streaming',1299,'EUR','monthly','active',?,?)`).run(NOW, NOW);
});

const cardIds = (a: ReturnType<typeof ask>) => a.cards.map((c) => c.mediaId);

describe("intent parsing on a fictional library", () => {
  const cases: [string, string][] = [
    ["What should I watch tonight?", "tonight"],
    ["what should I watch with Robin Vale", "together"],
    ["What should we watch together?", "together"],
    ["Which anime am I closest to finishing?", "closest-to-finish"],
    ["Which games have I abandoned the longest?", "abandoned"],
    ["What can I finish in 2 hours?", "finish-within"],
    ["Build me a list for my flight", "trip"],
    ["What were my favourite movies last year?", "favorites"],
    ["Who are my top characters?", "top-characters"],
    ["What genres do I genuinely enjoy?", "genres-enjoyed"],
    ["Which franchises should I revisit?", "franchises-revisit"],
    ["What should I watch before the new Glass Harbor Finale?", "before-release"],
    ["Are my subscriptions worth it?", "subscription-value"],
    ["How has my taste changed?", "taste-change"],
    ["What are my priorities this month?", "priorities"],
    ["Decide between Moth Parade, The Endless Corridor or Tidecaller", "decide"],
    ["Moth Parade or Tidecaller?", "decide"],
    ["What have I watched but never rated?", "never-rated"],
    ["How many films did I watch this year?", "stats"],
    ["What did I think of Harbor of Glass?", "title-lookup"],
    ["Velvet Static", "title-lookup"],
    ["What's the capital of France?", "unknown"],
    ["Write me a poem", "unknown"],
  ];
  it.each(cases)("%s → %s", (q, kind) => {
    expect(parse(db, q).kind).toBe(kind);
  });
  it("every built-in suggestion and follow-up is understood", () => {
    const all = [...new Set([...HELP_EXAMPLES.filter((q) => !q.includes("<")), ...(["home", "title", "queue", "calendar", "insights", "together"] as const).flatMap((f) => suggestionsFor(f, "Velvet Static")), ...FOLLOW])];
    expect(FOLLOW.length).toBeGreaterThan(15);
    for (const q of all) expect(parse(db, q, { mediaId: ids.velvet }).kind, q).not.toBe("unknown");
  });
  it("pulls out budgets, kinds and ranges", () => {
    expect(parse(db, "what can I finish in 90 minutes").budgetMin).toBe(90);
    expect(parse(db, "what can I finish in 1h 30m").budgetMin).toBe(90);
    expect(parse(db, "what can I finish in two hours").budgetMin).toBe(120);
    expect(parse(db, "what can I finish in an hour and a half").budgetMin).toBe(90);
    expect(parse(db, "which anime am I closest to finishing").types).toEqual(["anime"]);
    expect(parse(db, "which anime am I closest to finishing").budgetMin).toBeUndefined();
    expect(parse(db, "I have a movie night").budgetMin).toBeUndefined();
    expect(parse(db, "finish in 90min").budgetMin).toBe(90);
    expect(parse(db, "finish in 2h").budgetMin).toBe(120);
    const r = parse(db, "favourite movies last year").range!;
    expect(r.from).toBe(`${Number(today.slice(0, 4)) - 1}-01-01`);
    expect(parse(db, "favourite films in 2019").range!.label).toBe("2019");
  });
  it("matches titles on whole words, longest first", () => {
    const p = parse(db, "Glass Harbor Origins or Harbor of Glass?");
    expect(p.mediaIds).toEqual([ids.fr1, ids.harbor]);
  });
  it("uses the page's title for 'this'", () => {
    expect(parse(db, "where am I in this?", { mediaId: ids.ember })).toMatchObject({ kind: "title-lookup", mediaIds: [ids.ember] });
  });
});

describe("grounded answers", () => {
  it("every card is a real library record with a working link", () => {
    const qs = ["What should I watch tonight?", "Which anime am I closest to finishing?", "Which games have I abandoned the longest?", "What were my favourite movies last year?", "What have I watched but never rated?", "What can I finish in 2 hours?", "Decide between Moth Parade or Tidecaller"];
    for (const q of qs) {
      const a = ask(q, {}, {}, db);
      expect(a.state, q).toBe("ok");
      expect(a.cards.length, q).toBeGreaterThan(0);
      for (const c of a.cards) {
        if (c.key.startsWith("media:")) {
          const row = db.prepare(`SELECT title FROM media WHERE id = ?`).get(c.mediaId) as { title: string } | undefined;
          expect(row?.title, q).toBe(c.title);
          expect(c.href).toMatch(/^\/watch\//);
          expect(c.origin).toBe("library");
        }
      }
    }
  });
  it("closest to finishing: the anime 10/12 beats 3/24, with exact counts", () => {
    const a = ask("Which anime am I closest to finishing?", {}, {}, db);
    expect(cardIds(a)[0]).toBe(ids.star);
    expect(a.text).toContain("Starfall Academy");
    expect(a.text).toContain("2 episodes left");
    expect(a.cards[0].reasons[0].text).toBe("10 of 12 episodes done");
    expect(a.cards.every((c) => c.type === "anime")).toBe(true);
  });
  it("abandoned: the game untouched for 400 days comes first, with its date", () => {
    const a = ask("Which games have I abandoned the longest?", {}, {}, db);
    expect(cardIds(a)).toEqual([ids.forge, ids.tide]);
    expect(a.text).toContain(addDays(today, -400));
    expect(a.interpretation).toBeTruthy();
  });
  it("favourites last year: only rated films with activity that year, highest first", () => {
    const a = ask("What were my favourite movies last year?", {}, {}, db);
    expect(cardIds(a)[0]).toBe(ids.harbor);
    expect(cardIds(a)).not.toContain(ids.velvet); // watched this year
    expect(a.cards[0].reasons.map((r) => r.text)).toContain("You rated it 5★");
  });
  it("finish in 2 hours uses real runtimes and leaves unknown lengths out", () => {
    const a = ask("What can I finish in 2 hours?", {}, {}, db);
    const got = cardIds(a);
    expect(got).toContain(ids.dune); // 95 min film
    expect(got).toContain(ids.star); // 2 eps × 24
    expect(got).not.toContain(ids.long); // 200 min
    expect(got).not.toContain(ids.tide); // game, no estimate: unknown, never guessed
    expect(a.stats.find((s) => s.label.startsWith("Left out"))?.value).toBe("1");
  });
  it("game lengths come only from your estimate", () => {
    const a = ask("What can I finish in 10 hours?", {}, {}, db);
    const forge = a.cards.find((c) => c.mediaId === ids.forge)!;
    expect(forge.reasons[0].text).toContain("your estimate, 40% left");
    expect(forge.reasons[0].text).toContain("8 h"); // 40% of 20 h
  });
  it("never rated lists the finished film without a rating", () => {
    const a = ask("What have I watched but never rated?", {}, {}, db);
    expect(cardIds(a)).toContain(ids.quiet);
    expect(cardIds(a)).not.toContain(ids.harbor);
  });
  it("together uses the shared space only", () => {
    const a = ask("What should I watch with Robin Vale?", {}, {}, db);
    expect(a.state).toBe("ok");
    expect(cardIds(a)).toEqual([ids.court]);
    expect(a.cards[0].reasons[0].text).toContain("Couch Club");
  });
  it("before a release: unfinished earlier entries in franchise order", () => {
    const a = ask("What should I watch before the new Glass Harbor Finale?", {}, {}, db);
    expect(cardIds(a)).toEqual([ids.fr2]);
    expect(a.text).toContain(addDays(today, 40));
  });
  it("decide names a pick as interpretation, with reasons from records", () => {
    const a = ask("Decide between Moth Parade or The Endless Corridor", {}, {}, db);
    expect(a.intent).toBe("decide");
    expect(a.interpretation).toMatch(/Moth Parade/);
    expect(a.cards[0].reasons.map((r) => r.text)).toContain("In your queue (up next)");
    expect(a.offers[0]).toMatchObject({ action: "queue.add" });
  });
  it("stats come from the shared ledger", () => {
    const a = ask("How many films did I watch this year?", {}, {}, db);
    expect(a.state).toBe("ok");
    const thisYear = ["velvet", "quiet"].filter((k) => (db.prepare(`SELECT watched_on FROM review WHERE media_id = ?`).get(ids[k]) as { watched_on: string }).watched_on.startsWith(today.slice(0, 4))).length;
    expect(a.text).toContain(`${thisYear} films`);
  });
  it("subscriptions: recorded costs only; never offers to cancel", () => {
    const a = ask("Are my subscriptions worth it?", {}, {}, db);
    expect(a.text).toContain("12.99 EUR/month");
    expect(a.offers).toEqual([]);
    expect(a.interpretation).toContain("Nothing is ever cancelled");
  });
  it("genres: enjoyment is relative to your average, with sample sizes", () => {
    const a = ask("What genres do I genuinely enjoy?", {}, {}, db);
    expect(a.state).toBe("ok");
    expect(a.text).toMatch(/Drama/);
    expect(a.stats.find((s) => s.label === "Action")!.value).toMatch(/^[-−]/);
    expect(a.stats[0].value).toMatch(/rated/);
  });
  it("tonight offers to schedule the first step as a proposal (never applied by answering)", () => {
    const a = ask("What should I watch tonight?", {}, {}, db);
    expect(a.state).toBe("ok");
    expect(a.offers.length).toBeGreaterThan(0);
    expect(a.offers[0].action).toBe("plan.create");
    expect(a.offers[0].args).toMatchObject({ startsOn: today });
  });
  it("is deterministic: the same question gives the same answer", () => {
    expect(ask("What should I watch tonight?", {}, {}, db)).toEqual(ask("What should I watch tonight?", {}, {}, db));
  });
  it("answers never write anything", () => {
    const before = db.prepare(`SELECT (SELECT COUNT(*) FROM queue_item) q, (SELECT COUNT(*) FROM plan_event) p, (SELECT COUNT(*) FROM assistant_proposal) a, (SELECT COUNT(*) FROM review) r`).get();
    for (const q of ["What should I watch tonight?", "Decide between Moth Parade or Tidecaller", "What can I finish in 2 hours?"]) ask(q, {}, {}, db);
    expect(db.prepare(`SELECT (SELECT COUNT(*) FROM queue_item) q, (SELECT COUNT(*) FROM plan_event) p, (SELECT COUNT(*) FROM assistant_proposal) a, (SELECT COUNT(*) FROM review) r`).get()).toEqual(before);
  });
});

describe("honesty", () => {
  it("unknown questions are declined, not invented", () => {
    const a = ask("What's the capital of France?", {}, {}, db);
    expect(a.state).toBe("unknown");
    expect(a.text).toMatch(/can't answer that from your records/);
    expect(a.cards).toEqual([]);
    expect(a.followUps.length).toBeGreaterThan(0);
  });
  it("an empty library gets 'insufficient', never sample data", () => {
    const empty = openDatabase(":memory:");
    for (const q of ["What should I watch tonight?", "Which anime am I closest to finishing?", "What genres do I genuinely enjoy?", "How has my taste changed?", "Who are my top characters?", "Are my subscriptions worth it?", "Which franchises should I revisit?", "What should I watch together?"]) {
      const a = ask(q, {}, {}, empty);
      expect(["insufficient", "empty"], q).toContain(a.state);
      expect(a.cards, q).toEqual([]);
    }
  });
  it("taste change needs enough dated ratings on both sides and says how many it has", () => {
    const a = ask("How has my taste changed?", {}, {}, db);
    expect(a.state).toBe("insufficient");
    expect(a.text).toMatch(/you have \d+ and \d+/);
  });
});

describe("spoiler safety", () => {
  it("hides characters first appearing beyond your frontier", () => {
    const a = ask("Who are my top characters?", {}, {}, db);
    const names = a.cards.map((c) => c.title);
    expect(names).toContain("Mira Solen");
    expect(names).not.toContain("The Masked Regent");
    expect(a.spoilersHidden).toBe(1);
    expect(JSON.stringify(a)).not.toContain("Masked Regent");
  });
  it("shows them once you've reached that point, or with the shield off", () => {
    setSettings({ spoilerShield: false });
    expect(ask("Who are my top characters?", {}, {}, db).cards.map((c) => c.title)).toContain("The Masked Regent");
  });
  it("never includes episode titles, only episode codes", () => {
    for (const q of ["What should I watch tonight?", "Which anime am I closest to finishing?", "What can I finish in 2 hours?", "Where am I in Ember Protocol?"]) expect(JSON.stringify(ask(q, {}, {}, db)), q).not.toContain("Secret Episode Title");
    expect(JSON.stringify(ask("Which anime am I closest to finishing?", {}, {}, db))).toContain("next S1 E11");
  });
});
