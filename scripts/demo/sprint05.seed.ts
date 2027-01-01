/**
 * FICTIONAL Sprint 05 demo data, for the review package's screenshots and for restore rehearsals.
 * Every title, person, character, journal entry and profile below is invented, and all generated
 * artwork is abstract (scripts/demo/art.ts). Never run against a real library.
 *
 *   SEED_FROM=/scratch/s04/watch.db SEED_DB=/scratch/s05/watch.db SEED_CONFIRM_FICTIONAL=1 SEED_S05=1 \
 *     npx vitest run -c vitest.seed.config.ts scripts/demo/sprint05.seed.ts
 *
 * SEED_FROM is the Sprint 04 demo database (scripts/demo/sprint04.seed.ts output, schema v33); it is
 * only read. SEED_DB must be a NEW path: the base is copied there (refuses an existing file), opened
 * through the app's openDatabase (migrating v33 → v35 with its verified pre-update snapshot), and the
 * Sprint 05 records are added: Time Machine history, taste snapshots, external ratings (labelled
 * FIXTURE), rating reflections, drafts, tournaments, matchups, journal entries with links, revisions
 * and attachments, the Entertainment Profile with an unlisted link, bridge change log and delivery
 * states, offline sync receipts (applied, conflict, rejected, resolved), library-health dismissals and
 * an orphaned boss rating. Generated artwork is written to <SEED_DB folder>/uploads and referenced by
 * title posters, character portraits, franchise art, journal attachments and the profile avatar/banner.
 *
 * Sprint 05 rows are written with SQL in the v35 schema, using the JSON shapes the areas store. The
 * unlisted profile link token is printed at the end (only its SHA-256 is stored).
 * A vitest-free check: node scripts/demo/sprint05.check.ts <SEED_DB>
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { it } from "vitest";
import { openDatabase, setDbForTests, type DB } from "@/lib/db";
import { rebuildSearchIndex } from "@/lib/s4/search";
import { buildInventory } from "@/lib/backup/inventory";
import { checkDatabase } from "@/lib/backup/archive";
import { banner, photo, portrait, poster } from "./art";

const from = process.env.SEED_FROM ?? "";
const file = process.env.SEED_DB ?? "";
const enabled = process.env.SEED_S05 === "1";
const MAX_BASE_TITLES = 60;
/** The demo's unlisted profile link (fictional; only its hash is stored). */
const DEMO_PROFILE_TOKEN = "fictional-demo-profile-link-starfall-tides1"; // 43 characters, like a real link token

it.runIf(enabled)("seeds fictional Sprint 05 demo data", () => {
  if (process.env.SEED_CONFIRM_FICTIONAL !== "1") throw new Error("Set SEED_CONFIRM_FICTIONAL=1: this writes fictional data only.");
  if (!from || !fs.existsSync(from)) throw new Error("SEED_FROM must be an existing fictional demo database (the Sprint 04 demo).");
  if (!file || fs.existsSync(file)) throw new Error("SEED_DB must be a NEW file path (refusing to overwrite).");
  for (const p of [from, file]) if (path.resolve(p).startsWith(path.resolve("data") + path.sep)) throw new Error("Refusing to use the app's data folder.");
  const base = new Database(from, { readonly: true, fileMustExist: true });
  const n = (base.prepare(`SELECT COUNT(*) n FROM media`).get() as { n: number }).n;
  if (n > MAX_BASE_TITLES) throw new Error(`SEED_FROM has ${n} titles: it looks like a real library. Refusing.`);
  if (!base.prepare(`SELECT 1 FROM franchise WHERE name = 'Starfall Universe'`).get()) throw new Error("SEED_FROM isn't the fictional Sprint 04 demo (no Starfall Universe).");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  base.exec(`VACUUM INTO '${path.resolve(file).replace(/'/g, "''")}'`);
  base.close();

  process.env.DATA_DIR = path.dirname(file);
  const db = openDatabase(file);
  setDbForTests(db);
  const uploads = path.join(path.dirname(file), "uploads");
  fs.mkdirSync(uploads, { recursive: true });
  db.transaction(() => seed(db, uploads))();
  rebuildSearchIndex(db);
  smoke(db, uploads);
  db.close();
});

const uuidFor = (label: string) => {
  const h = crypto.createHash("sha256").update(`fictional-demo:${label}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
};
const TYPE_HUE: Record<string, number> = { anime: 265, movie: 12, tv: 200, game: 150, book: 38, manga: 330, comic: 285 };

function seed(db: DB, uploads: string) {
  const x = (sql: string, ...v: unknown[]) => Number(db.prepare(sql).run(...v).lastInsertRowid);
  const get = <T>(sql: string, ...v: unknown[]) => db.prepare(sql).get(...v) as T;
  const all = <T>(sql: string, ...v: unknown[]) => db.prepare(sql).all(...v) as T[];
  const upload = (label: string, png: Buffer) => {
    const name = `${uuidFor(label)}.png`;
    fs.writeFileSync(path.join(uploads, name), png, { mode: 0o600 });
    return `/api/uploads/${name}`;
  };
  const media = (title: string) => {
    const r = get<{ id: number; uid: string } | undefined>(`SELECT id, uid FROM media WHERE title = ?`, title);
    if (!r) throw new Error(`Demo base is missing "${title}".`);
    return r;
  };
  const char = (name: string) => get<{ id: number; uid: string }>(`SELECT id, uid FROM character WHERE name = ? ORDER BY id LIMIT 1`, name);
  const d = (iso: string) => `${iso}T${String(18 + (iso.charCodeAt(9) % 4)).padStart(2, "0")}:${String((iso.charCodeAt(8) * 7) % 60).padStart(2, "0")}:00.000Z`;

  // ---------- Artwork (uploaded, fictional, abstract) ----------
  for (const [i, m] of all<{ id: number; type: string; title: string; poster_url: string | null }>(`SELECT id, type, title, poster_url FROM media ORDER BY id`).entries())
    if (!m.poster_url && !/duplicate entry/.test(m.title))
      db.prepare(`UPDATE media SET poster_url = ?, backdrop_url = COALESCE(backdrop_url, ?) WHERE id = ?`).run(upload(`poster:${m.title}`, poster(TYPE_HUE[m.type] ?? 220, i + 1)), i % 3 === 0 ? upload(`backdrop:${m.title}`, banner(TYPE_HUE[m.type] ?? 220, i + 101)) : null, m.id);
  for (const [i, c] of all<{ id: number; name: string }>(`SELECT id, name FROM character WHERE image_url IS NULL ORDER BY id`).entries())
    if (!/Unnamed/.test(c.name)) db.prepare(`UPDATE character SET image_url = ? WHERE id = ?`).run(upload(`character:${c.id}:${c.name}`, portrait((i * 47 + 190) % 360, i + 11)), c.id);
  db.prepare(`UPDATE franchise SET poster_url = ? WHERE name = 'Starfall Universe' AND (poster_url IS NULL OR poster_url = '')`).run(upload("franchise:starfall", poster(250, 77)));

  const st = media("Starfall Tides"), red = media("Starfall Tides: Red Harbor"), remake = media("Starfall Tides (2024 remake)"), next = media("Starfall Tides: Next Wave");
  const ember = media("Ember Tide"), hollow = media("Hollowlight"), comet = media("Paper Comet"), orchard = media("The Glass Orchard"), harbor = media("Harbor Nine");
  const salt = media("The Salt Cartographer"), velvet = media("Velvet Static"), courier = media("Nightfall Courier");
  const nova = char("Nova Reyes (fictional)"), king = char("The Hollow King (fictional)"), mira = char("Mira Vale"), lamp = char("The Lamplighter"), iris = char("Captain Iris Vantor"), kes = char("Kestrel Ashby"), brine = char("Old Man Brine"), sable = char("Warden Sable"), pip = char("Pip Marlowe"), quill = char("Lady Quill");
  const fr = get<{ id: number }>(`SELECT id FROM franchise WHERE name = 'Starfall Universe'`);
  const board = get<{ id: number }>(`SELECT id FROM ranking_board ORDER BY id LIMIT 1`);
  const award = get<{ id: number }>(`SELECT id FROM award_ceremony WHERE name = 'Specular Awards 2026'`);
  const moment = get<{ id: number }>(`SELECT id FROM moment WHERE title = 'The bridge at Cinder Market'`);
  const memory = get<{ id: number }>(`SELECT id FROM memory WHERE title = 'Harbor Nine finale night'`);
  const wiki = get<{ id: number } | undefined>(`SELECT id FROM wiki_note ORDER BY id LIMIT 1`);
  const goal = get<{ id: number } | undefined>(`SELECT id FROM goal ORDER BY id LIMIT 1`);

  // ---------- Time Machine (recorded from Sprint 05 on; nothing before it is invented) ----------
  const hist = (on: string, kind: string, subject: string, sid: number | null, mid: number | null, before: unknown, after: unknown, source = "recorded", note = "") =>
    x(`INSERT INTO history_event (uid, occurred_at, recorded_at, kind, subject, subject_id, media_id, before_json, after_json, source, note) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      uuidFor(`hist:${on}:${kind}:${sid}:${note}`), d(on), source === "retrospective" ? d("2026-12-01") : d(on), kind, subject, sid, mid, before == null ? null : JSON.stringify(before), after == null ? null : JSON.stringify(after), source, note);
  hist("2026-01-04", "started", "media", harbor.id, harbor.id, null, { status: "watching" });
  hist("2026-01-19", "rating_changed", "media", st.id, st.id, { rating: 4 }, { rating: 4.5 }, "recorded", "Rewatch changed my mind");
  hist("2026-02-02", "favourite_added", "character", nova.id, st.id, { favourite: false }, { favourite: true });
  hist("2026-02-14", "completed", "media", comet.id, comet.id, { status: "watching" }, { status: "completed" });
  hist("2026-02-14", "rating_changed", "media", comet.id, comet.id, null, { rating: 4.5 });
  hist("2026-03-03", "character_rated", "character", sable.id, hollow.id, null, { rating: 5 });
  hist("2026-03-21", "rank_changed", "board", board.id, null, { position: 4, subject: "Nova Reyes" }, { position: 1, subject: "Nova Reyes" });
  hist("2026-04-09", "completed", "media", hollow.id, hollow.id, { status: "watching" }, { status: "completed" });
  hist("2026-04-09", "moment_recorded", "moment", moment.id, st.id, null, { title: "The bridge at Cinder Market" });
  hist("2026-05-01", "rating_changed", "media", velvet.id, velvet.id, null, { rating: 4 });
  hist("2026-05-17", "rewatch_logged", "media", red.id, red.id, null, { watchedOn: "2026-05-17" });
  hist("2026-06-10", "status_changed", "media", orchard.id, orchard.id, { status: "plan" }, { status: "watching" });
  hist("2026-06-30", "rating_changed", "media", remake.id, remake.id, { rating: 3 }, { rating: 3.5 });
  hist("2026-08-08", "favourite_removed", "media", courier.id, courier.id, { favourite: true }, { favourite: false });
  hist("2026-09-01", "completed", "media", harbor.id, harbor.id, { status: "watching" }, { status: "completed" });
  hist("2026-09-01", "rating_changed", "media", harbor.id, harbor.id, null, { rating: 5 });
  hist("2026-10-15", "franchise_milestone", "franchise", fr.id, null, null, { completed: 5, of: 9 });
  hist("2026-11-20", "character_rated", "character", quill.id, null, { rating: 3.5 }, { rating: 4.5 });
  hist("2026-12-05", "award_finalized", "award", award.id, null, { status: "draft" }, { status: "final" });
  if (goal) hist("2026-12-20", "challenge_completed", "challenge", goal.id, null, null, { completed: true });
  hist("2014-08-01", "completed", "media", salt.id, salt.id, null, { status: "completed" }, "retrospective", "Added later from memory: read on a summer holiday");
  hist("2026-03-05", "rating_changed", "media", ember.id, ember.id, { rating: 2.5 }, { rating: 3.5 }, "correction", "Corrected a mis-tap");

  // ---------- Taste snapshots (what was true when taken; never backfilled) ----------
  for (const [k, top] of [["2026-03", [st.uid, comet.uid]], ["2026-06", [st.uid, hollow.uid, comet.uid]], ["2026-09", [harbor.uid, st.uid, hollow.uid]], ["2026-12", [harbor.uid, st.uid, orchard.uid]]] as const)
    x(`INSERT INTO taste_snapshot (period_key, taken_at, data) VALUES (?,?,?)`, k, d(`${k}-28`), JSON.stringify({ fictional: true, favourites: top, topCharacters: [nova.uid, sable.uid], topGenres: ["adventure", "drama", "mystery"], averageRating: 4.1 }));

  // ---------- Rating intelligence: external ratings are FIXTURE data (never live) ----------
  const ext = (m: { id: number }, provider: string, value: number, max: number, votes: number) => x(`INSERT INTO external_rating (media_id, provider, value, scale_max, votes, retrieved_at, provenance) VALUES (?,?,?,?,?,?, 'fixture')`, m.id, provider, value, max, votes, d("2026-12-01"));
  for (const [m, a, b] of [[st, 8.6, 91], [comet, 7.9, 84], [hollow, 8.8, 93], [harbor, 8.2, 88], [remake, 6.9, 71], [velvet, 7.1, 76], [orchard, 7.6, 80], [ember, 7.4, 78], [red, 7.8, 82]] as const) {
    ext(m, "Fixture Audience", a, 10, 1200 + Math.round(a * 100));
    ext(m, "Fixture Critics", b, 100, 40 + Math.round(b / 3));
  }
  const refl = (m: { id: number }, body: string, tags: string[], on: string, del = false) => x(`INSERT INTO rating_reflection (uid, media_id, body, tags, created_at, updated_at, deleted_at) VALUES (?,?,?,?,?,?,?)`, uuidFor(`refl:${body}`), m.id, body, JSON.stringify(tags), d(on), d(on), del ? d(on) : null);
  refl(st, "Rated it higher after the rewatch: the harbour arc lands so much better knowing the ending.", ["rewatch", "grew-on-me"], "2026-01-19");
  refl(remake, "Probably nostalgia talking for the original — the remake is better made, I just missed the old music.", ["nostalgia"], "2026-06-30");
  refl(harbor, "The finale made the slow middle worth it.", ["ending"], "2026-09-01");
  refl(velvet, "First impressions, will revisit (deleted demo).", [], "2026-05-02", true);

  // ---------- Drafts ----------
  const draft = x(`INSERT INTO draft (uid, name, pool, rules, rounds, order_mode, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)`, uuidFor("draft:allstars"), "Starfall all-stars draft (fictional)", "character", JSON.stringify({ description: "Build the best crew for one voyage.", slots: ["captain", "navigator", "wildcard"] }), 3, "snake", "complete", d("2026-10-02"), d("2026-10-02"));
  const seats = ["Me", "Rin", "Tomas", "Aya"].map((name, i) => x(`INSERT INTO draft_participant (draft_id, name, position, is_owner) VALUES (?,?,?,?)`, draft, name, i + 1, i === 0 ? 1 : 0));
  const picks: [number, string, number | null, string][] = [
    [0, "character", nova.id, "captain"], [1, "character", iris.id, "captain"], [2, "character", sable.id, "captain"], [3, "character", quill.id, "captain"],
    [3, "character", kes.id, "navigator"], [2, "character", brine.id, "navigator"], [1, "character", mira.id, "navigator"], [0, "character", lamp.id, "navigator"],
    [0, "character", pip.id, "wildcard"], [1, "character", king.id, "wildcard"], [2, "custom", null, "wildcard"], [3, "media", hollow.id, "wildcard"],
  ];
  picks.forEach(([seat, entity, id, slot], k) => x(`INSERT INTO draft_pick (draft_id, participant_id, pick_no, entity, entity_id, custom_label, slot, created_at) VALUES (?,?,?,?,?,?,?,?)`, draft, seats[seat], k + 1, entity, id, entity === "custom" ? "The harbour cat (fan favourite)" : null, slot, d("2026-10-02")));
  const d2 = x(`INSERT INTO draft (uid, name, pool, rules, rounds, order_mode, status, copied_from, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)`, uuidFor("draft:films"), "Comfort films draft (fictional)", "media", "{}", 4, "linear", "setup", draft, d("2026-12-10"), d("2026-12-10"));
  ["Me", "Rin"].forEach((name, i) => x(`INSERT INTO draft_participant (draft_id, name, position, is_owner) VALUES (?,?,?,?)`, d2, name, i + 1, i === 0 ? 1 : 0));
  x(`INSERT INTO draft (uid, name, pool, status, created_at, updated_at, deleted_at) VALUES (?,?,?,?,?,?,?)`, uuidFor("draft:deleted"), "Old test draft (deleted demo)", "character", "setup", d("2026-08-01"), d("2026-08-01"), d("2026-08-02"));

  // ---------- Tournaments (results never change your ratings, rankings or Awards) ----------
  const tn = x(`INSERT INTO tournament (uid, name, entrant_kind, format, seeding, status, rules, created_at, updated_at, completed_at) VALUES (?,?,?,?,?,?,?,?,?,?)`, uuidFor("tn:best2026"), "Best of 2026 (fictional)", "media", "single", "manual", "complete", JSON.stringify({ description: "My favourite things from this year, head to head." }), d("2026-12-12"), d("2026-12-14"), d("2026-12-14"));
  const ents = [harbor, hollow, comet, st, orchard, velvet, ember, red].map((m, i) => x(`INSERT INTO tournament_entrant (tournament_id, seed, entity, entity_id) VALUES (?,?,?,?)`, tn, i + 1, "media", m.id));
  const match = (t: number, round: number, slot: number, a: number | null, b: number | null, w: number | null, on: string | null, stage = "bracket", tiebreak: string | null = null, note = "") =>
    x(`INSERT INTO tournament_match (tournament_id, stage, round, slot, a_id, b_id, winner_id, tiebreak, note, decided_at) VALUES (?,?,?,?,?,?,?,?,?,?)`, t, stage, round, slot, a, b, w, tiebreak, note, on ? d(on) : null);
  const logT = (t: number, m: number | null, action: string, w: number | null, detail: unknown, at: string) => x(`INSERT INTO tournament_log (tournament_id, match_id, action, winner_id, detail, at) VALUES (?,?,?,?,?,?)`, t, m, action, w, JSON.stringify(detail), at);
  const [e1, e2, e3, e4, e5, e6, e7, e8] = ents;
  const r1 = [match(tn, 1, 1, e1, e8, e1, "2026-12-12"), match(tn, 1, 2, e4, e5, e4, "2026-12-12"), match(tn, 1, 3, e3, e6, e3, "2026-12-12"), match(tn, 1, 4, e2, e7, e2, "2026-12-12")];
  const r2 = [match(tn, 2, 1, e1, e4, e1, "2026-12-13", "bracket", null, "Closer than I expected"), match(tn, 2, 2, e3, e2, e2, "2026-12-13")];
  const fin = match(tn, 3, 1, e1, e2, e1, "2026-12-14", "bracket", "rewatch", "Decided after rewatching both finales");
  db.prepare(`UPDATE tournament SET champion_id = ? WHERE id = ?`).run(e1, tn);
  logT(tn, null, "seed", null, { order: "manual" }, d("2026-12-12"));
  [[r1[0], e1], [r1[1], e4], [r1[2], e6], [r1[3], e2]].forEach(([m, w], i) => logT(tn, m, "pick", w, {}, `2026-12-12T20:0${i}:00.000Z`));
  logT(tn, r1[2], "undo", null, { was: e6 }, "2026-12-12T20:05:00.000Z");
  logT(tn, r1[2], "correct", e3, { from: e6, to: e3 }, "2026-12-12T20:06:00.000Z");
  logT(tn, r2[0], "pick", e1, {}, d("2026-12-13"));
  logT(tn, r2[1], "pick", e2, {}, "2026-12-13T21:10:00.000Z");
  logT(tn, fin, "pick", e1, { tiebreak: "rewatch" }, d("2026-12-14"));
  logT(tn, null, "complete", e1, { champion: e1 }, "2026-12-14T22:00:00.000Z");
  const tg = x(`INSERT INTO tournament (uid, name, entrant_kind, format, seeding, status, rules, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)`, uuidFor("tn:chars"), "Starfall character cup (fictional)", "character", "groups", "random", "active", JSON.stringify({ groups: { count: 2, advance: 1 } }), d("2026-12-20"), d("2026-12-21"));
  const ge = [nova, sable, iris, quill, mira, kes].map((c, i) => x(`INSERT INTO tournament_entrant (tournament_id, seed, entity, entity_id, group_label) VALUES (?,?,?,?,?)`, tg, i + 1, "character", c.id, i % 2 === 0 ? "A" : "B"));
  match(tg, 1, 1, ge[0], ge[2], ge[0], "2026-12-21", "group:A");
  match(tg, 1, 2, ge[1], ge[3], ge[1], "2026-12-21", "group:B");
  match(tg, 2, 1, ge[0], ge[4], null, null, "group:A");
  match(tg, 2, 2, ge[1], ge[5], null, null, "group:B");
  logT(tg, null, "seed", null, { order: "random" }, d("2026-12-20"));

  // ---------- Matchups (every factor says what it rests on) ----------
  const factors = (list: [string, string, string, string, "a" | "b" | "even" | null, string][]) => JSON.stringify({ v: 1, factors: list.map(([key, label, a, b, edge, basis], i) => ({ id: `f${i + 1}`, key, label, a, b, edge, basis })) });
  x(`INSERT INTO matchup (uid, title, a_character_id, b_character_id, a_version, b_version, conditions, factors, conclusion, winner, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    uuidFor("mu:nova-sable"), "Nova Reyes vs Warden Sable (fictional)", nova.id, sable.id, "End of season 1", "Before the bell falls", "On the harbour bridge, no allies",
    factors([["speed", "Speed", "Outran the tide in ep. 9", "Rarely moves", "a", "documented"], ["power", "Raw power", "Untested", "Holds the bell alone", "b", "documented"], ["will", "Resolve", "Never gives up", "Bound by duty", "even", "your_rating"], ["terrain", "Terrain", "Home waters", "Away from the chapel", "a", "assumption"]]),
    "Nova wins on the bridge if it stays mobile; indoors it's Sable's fight.", "a", d("2026-11-02"), d("2026-11-02"));
  x(`INSERT INTO matchup (uid, title, a_character_id, b_character_id, factors, conclusion, winner, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)`,
    uuidFor("mu:quill-iris"), "Lady Quill vs Captain Iris (fictional)", quill.id, iris.id, factors([["intel", "Cunning", "Masked for three arcs", "Plain-spoken", "a", "documented"], ["crew", "Allies", "Works alone", "A loyal crew", "b", "speculation"]]), "", "undecided", d("2026-12-01"), d("2026-12-01"));

  // ---------- Journal ----------
  const je = (key: string, title: string, body: string, on: string | null, precision: string, moods: string[], extra: { favourite?: boolean; share?: string; prompt?: string; deleted?: boolean } = {}) => {
    const stamp = d(on && on.length === 10 ? on : "2026-12-01");
    return x(`INSERT INTO journal_entry (uid, title, body, entry_date, date_precision, moods, favourite, share_excerpt, share_approved_at, prompt_key, created_at, updated_at, deleted_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      uuidFor(`je:${key}`), title, body, on, precision, JSON.stringify(moods), extra.favourite ? 1 : 0, extra.share ?? null, extra.share ? stamp : null, extra.prompt ?? null, stamp, stamp, extra.deleted ? d("2026-12-02") : null);
  };
  const link = (e: number, subject: string, id: number | undefined | null) => { if (id != null) x(`INSERT OR IGNORE INTO journal_link (entry_id, subject, subject_id) VALUES (?,?,?)`, e, subject, id); };
  const j1 = je("finale", "Harbor Nine finale night", "Watched the last two episodes back to back with everyone over. The lighthouse scene had the whole room silent.\n\nI think it's my show of the year — the slow middle stretch was worth it for that ending.", "2026-09-01", "day", ["elated", "moved"], { favourite: true, share: "The lighthouse scene had the whole room silent." });
  link(j1, "media", harbor.id); link(j1, "memory", memory.id); link(j1, "review", harbor.id);
  const j2 = je("rewatch", "Rewatching Starfall Tides", "Ten years later and the harbour arc still gets me. Nova's choice on the bridge reads so differently knowing where it goes.", "2026-01-19", "day", ["nostalgic"], { prompt: "rewatch-changed" });
  link(j2, "media", st.id); link(j2, "character", nova.id); link(j2, "moment", moment.id); link(j2, "franchise", fr.id);
  const j3 = je("hollowlight", "Finally beat the Hollow Regent", "Forty-one hours in. The Bell Warden was harder, honestly. Going for the true ending next.", "2026-04-09", "day", ["triumphant", "tired"]);
  link(j3, "media", hollow.id); link(j3, "character", sable.id);
  const j4 = je("cup", "Best of 2026, settled", "Ran the bracket with friends. Harbor Nine took it after a rewatch tiebreak against Hollowlight.", "2026-12-14", "day", ["competitive"]);
  link(j4, "tournament", tn); link(j4, "award", award.id); link(j4, "ranking", board.id);
  const j5 = je("draft", "Draft night", "Rin stole Captain Iris with the second pick. I still think Nova was the right first call.", "2026-10-02", "day", ["playful"]);
  link(j5, "draft", draft); link(j5, "character", iris.id);
  const j6 = je("childhood", "Cartoons at grandma's", "I can't remember the exact year — sometime in primary school. The harbour cartoon with the lamp-lighter started all of this.", "2003", "approximate", ["nostalgic", "warm"]);
  if (wiki) link(j6, "wiki", wiki.id);
  const j7 = je("month", "A quiet month of reading", "Mostly The Salt Cartographer on the train.", "2026-02", "month", ["calm"]);
  link(j7, "media", salt.id);
  je("scratch", "Half-written thoughts (deleted demo)", "Deleted on purpose so Recently deleted has a journal entry.", "2026-11-11", "day", [], { deleted: true });
  x(`INSERT INTO journal_revision (entry_id, title, body, saved_at) VALUES (?,?,?,?)`, j1, "Harbor Nine finale", "Watched the last two episodes. The lighthouse scene!", "2026-09-01T17:00:00.000Z");
  x(`INSERT INTO journal_revision (entry_id, title, body, saved_at) VALUES (?,?,?,?)`, j2, "Rewatch", "Ten years later.", d("2026-01-18"));
  x(`INSERT INTO journal_attachment (entry_id, url, caption, created_at) VALUES (?,?,?,?)`, j1, upload("journal:finale:1", photo(205, 31)), "The living room after the finale (generated artwork)", d("2026-09-01"));
  x(`INSERT INTO journal_attachment (entry_id, url, caption, created_at) VALUES (?,?,?,?)`, j3, upload("journal:hollow:1", photo(150, 32)), "Victory screen (generated artwork)", d("2026-04-09"));
  x(`INSERT INTO journal_attachment (entry_id, url, caption, created_at) VALUES (?,?,?,?)`, j6, upload("journal:childhood:1", photo(35, 33)), "A sketch of the harbour cartoon (generated artwork)", d("2026-12-01"));
  x(`INSERT INTO journal_prompt_dismissal (prompt_key, dismissed_at) VALUES ('first-watch', ?), ('favourite-scene', ?)`, d("2026-11-01"), d("2026-11-02"));

  // ---------- Entertainment Profile (unlisted; only the link's hash is stored) ----------
  const sections = ["titles", "franchises", "characters", "rankings", "awards", "reviews", "stats", "dna", "genres", "achievements", "collections", "recent"].map((key) => ({ key, visible: !["recent", "genres", "achievements"].includes(key) }));
  x(`INSERT INTO profile (id, display_name, bio, avatar_url, banner_url, accent, sections, visibility, allow_index, updated_at) VALUES (1,?,?,?,?,?,?,?,0,?)`,
    "Fictional Viewer", "Anime, slow-burn mysteries and games with lighthouses in them. (Fictional demo profile.)", upload("profile:avatar", portrait(28, 5)), upload("profile:banner", banner(250, 6)), "#e0a458", JSON.stringify(sections), "unlisted", d("2026-12-20"));
  const items: [string, string, number[]][] = [["titles", "media", [harbor.id, st.id, hollow.id, comet.id]], ["franchises", "franchise", [fr.id]], ["characters", "character", [nova.id, sable.id, quill.id]], ["rankings", "board", [board.id]], ["awards", "award", [award.id]], ["reviews", "review", [harbor.id]]];
  for (const [section, entity, list] of items) list.forEach((id, k) => x(`INSERT INTO profile_item (section, entity, entity_id, position) VALUES (?,?,?,?)`, section, entity, id, k));
  x(`UPDATE review SET body = CASE WHEN trim(body) = '' THEN 'The best finale of the year. (Fictional review.)' ELSE body END WHERE media_id = ?`, harbor.id);
  const hash = (t: string) => crypto.createHash("sha256").update(t, "utf8").digest("hex");
  x(`INSERT INTO profile_link (token_hash, label, created_at, last_viewed_at) VALUES (?,?,?,?)`, hash(DEMO_PROFILE_TOKEN), "For the group chat", d("2026-12-20"), d("2026-12-22"));
  x(`INSERT INTO profile_link (token_hash, label, created_at, revoked_at) VALUES (?,?,?,?)`, hash("fictional-revoked-profile-link-starfall-old"), "Old link (revoked)", d("2026-11-01"), d("2026-11-15"));

  // ---------- Bridge reliability (provisional; mock counterparts only; nothing live) ----------
  const memUid = get<{ uid: string }>(`SELECT uid FROM memory WHERE id = ?`, memory.id).uid;
  const changes: [string, string, string][] = [["memory", memUid, "upsert"], ["journal_excerpt", uuidFor("je:finale"), "upsert"], ["watchlist", st.uid, "upsert"], ["watchlist", next.uid, "upsert"], ["watchlist", comet.uid, "delete"], ["watchlist", "*", "reorder"], ["goal", "titles|year|2026", "upsert"], ["memory", memUid, "upsert"]];
  changes.forEach(([res, id, op], i) => x(`INSERT INTO bridge_change (resource, resource_id, op, changed_at) VALUES (?,?,?,?)`, res, id, op, d(`2026-12-${String(10 + i).padStart(2, "0")}`)));
  const conns = all<{ id: number; app: string }>(`SELECT id, app FROM bridge_connection ORDER BY id`);
  for (const c of conns) db.prepare(`UPDATE bridge_connection SET allowed_host = ?, last_sync_at = ?, last_error = ? WHERE id = ?`).run(c.app === "ash_hq" ? "ash-hq.example.invalid" : "specular-hq.example.invalid", d("2026-12-22"), c.app === "specular_hq" ? "Counterpart didn't answer (mock, provisional)" : null, c.id);
  db.prepare(`UPDATE bridge_cursor SET snapshot_complete = 1`).run();
  if (conns[0]) {
    const ev = (status: string, type: string, rid: string, extra: { ack?: string; next?: string; attempts?: number; error?: string }) =>
      x(`INSERT INTO bridge_event (event_id, connection_id, direction, type, resource, resource_id, origin_app, payload_hash, status, error, attempts, created_at, scope, ack, next_attempt_at) VALUES (?,?,'out',?,?,?,'entertainment_os',?,?,?,?,?,?,?,?)`,
        uuidFor(`ev:${status}:${rid}`), conns[0].id, type, type.split(".")[0], rid, hash(rid), status, extra.error ?? null, extra.attempts ?? 0, d("2026-12-21"), "entertainment.memories.read", extra.ack ?? null, extra.next ?? null);
    ev("acknowledged", "memory.upsert", `eos:memory:${memUid}`, { ack: "applied", attempts: 1 });
    ev("pending", "journal_excerpt.upsert", `eos:journal:${uuidFor("je:finale")}`, { attempts: 2, next: d("2026-12-23"), error: "timeout (mock)" });
    ev("suspended", "memory.upsert", "eos:memory:withdrawn", { error: "Permission withdrawn: held until you grant it again" });
    ev("already_applied", "memory.upsert", `eos:memory:${memUid}:dup`, { ack: "already_applied", attempts: 1 });
  }

  // ---------- Offline sync receipts: applied, conflict (unresolved), rejected, resolved ----------
  const rc = (op: string, action: string, status: string, result: object, at: string, m: { id: number } | null, resolved?: string) =>
    x(`INSERT OR IGNORE INTO sync_receipt (op_id, device_id, action, args_hash, status, result, received_at, resolved_at, resolution, media_id) VALUES (?,?,?,?,?,?,?,?,?,?)`,
      op, "phone_demo_fictional", action, hash(op).slice(0, 32), status, JSON.stringify({ ...result, src: "sync" }), at, resolved ? d("2026-12-22") : null, resolved ?? null, m?.id ?? null);
  const recent = (hours: number) => new Date(Date.now() - hours * 3600_000).toISOString();
  rc("op_demo_applied_0001", "capture.logMovie", "applied", { result: { ok: true } }, recent(30), comet);
  rc("op_demo_conflict_0002", "capture.rate", "conflict", { message: "“Harbor Nine” changed on another device since you went offline. Nothing was overwritten.", server: { rating: 5 } }, recent(6), harbor);
  rc("op_demo_rejected_0003", "capture.nextEpisode", "rejected", { message: "Rejected: that episode no longer exists (fictional demo)." }, recent(5), null);
  rc("op_demo_resolved_0004", "capture.rate", "conflict", { message: "Resolved conflict (demo)", server: { rating: 4 } }, recent(48), orchard, "kept-server");

  // ---------- Library health: two reviewed findings; one orphaned boss rating kept safely ----------
  x(`INSERT INTO health_dismissal (check_key, subject_id, dismissed_at, note) VALUES ('artwork', ?, ?, 'No artwork exists for this one')`, `media:${media("Starfall Tides Season 2 (duplicate entry)").uid}`, d("2026-12-21"));
  x(`INSERT INTO health_dismissal (check_key, subject_id, dismissed_at, note) VALUES ('format', ?, ?, 'It really is a film')`, `media:${red.uid}:movie`, d("2026-12-21"));
  const gone = x(`INSERT INTO game_item (uid, media_id, kind, title, state, created_at, updated_at) VALUES (?,?,?,?,?,?,?)`, uuidFor("gi:removed-boss"), ember.id, "boss", "The Tidecaller (removed in a patch)", "done", d("2026-03-01"), d("2026-03-01"));
  x(`INSERT INTO subject_rating (subject, subject_id, rating, review, created_at, updated_at) VALUES ('game_item', ?, 4.5, 'Best fight in the game before the patch removed it.', ?, ?)`, gone, d("2026-03-02"), d("2026-03-02"));
  x(`DELETE FROM game_item WHERE id = ?`, gone); // the boss is gone; its rating is preserved (orphaned) and shown in Library health
}

function smoke(db: DB, uploads: string) {
  const v = (db.prepare(`SELECT MAX(version) v FROM schema_version`).get() as { v: number }).v;
  if (v !== 35) throw new Error(`Expected schema v35, got v${v}.`);
  const checks = checkDatabase(db);
  if (!checks.ok) throw new Error(`Database check failed: ${JSON.stringify(checks)}`);
  const inv = buildInventory(db, { uploadsDir: uploads });
  if (inv.uploads.missing?.length) throw new Error(`Missing uploads: ${inv.uploads.missing.join(", ")}`);
  const counts = ["history_event", "taste_snapshot", "external_rating", "rating_reflection", "draft", "draft_pick", "tournament", "tournament_match", "tournament_log", "matchup", "journal_entry", "journal_link", "journal_attachment", "profile_item", "profile_link", "bridge_change", "sync_receipt", "health_dismissal"]
    .map((t) => `${t}=${(db.prepare(`SELECT COUNT(*) n FROM ${t}`).get() as { n: number }).n}`);
  process.stdout.write(`Sprint 05 demo DB ready: schema v${v}, ${inv.uploads.referenced.length} uploads referenced, ${counts.join(" ")}\nUnlisted profile link (fictional): /p/${DEMO_PROFILE_TOKEN}\n`);
}
