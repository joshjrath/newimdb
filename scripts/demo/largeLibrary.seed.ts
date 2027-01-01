/**
 * SYNTHETIC large library for performance testing only (fictional titles, deterministic).
 *
 *   SEED_DB=/scratch/large/watch.db SEED_CONFIRM_FICTIONAL=1 SEED_LARGE=1 npx vitest run -c vitest.seed.config.ts scripts/demo/largeLibrary.seed.ts
 *
 * Creates a NEW database file: refuses if the file already exists or is inside the app's data
 * folder. Scale with SEED_SCALE (default 1 ≈ 6,000 titles, ~60k episodes, ~30k chapters/issues).
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { it } from "vitest";
import { openDatabase, setDbForTests } from "@/lib/db";
import { createMedia } from "@/lib/repo/media";

const file = process.env.SEED_DB ?? "";
const enabled = process.env.SEED_LARGE === "1";

// Deterministic PRNG (mulberry32) so runs are comparable.
function rng(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const R = rng(20270101);
const pick = <T,>(a: readonly T[]) => a[Math.floor(R() * a.length)];
const int = (lo: number, hi: number) => lo + Math.floor(R() * (hi - lo + 1));
const GENRES = ["Drama", "Comedy", "Sci-Fi", "Fantasy", "Thriller", "Horror", "Romance", "Mystery", "Action", "Adventure", "Animation", "Documentary", "Crime", "Slice of Life", "Sports", "Historical"];
const WORDS = ["Amber", "Tide", "Glass", "Harbor", "Nova", "Lantern", "Quiet", "Orbit", "Cinder", "Velvet", "Hollow", "Signal", "Paper", "Iron", "Willow", "Echo", "Saffron", "North", "Static", "Meridian"];
const title = (i: number) => `${pick(WORDS)} ${pick(WORDS)} ${i}`;
const halfStar = () => Math.round((1 + R() * 4) * 2) / 2;
const dayBetween = (y0: number, y1: number) => {
  const t = Date.UTC(y0, 0, 1) + R() * (Date.UTC(y1, 11, 31) - Date.UTC(y0, 0, 1));
  return new Date(t).toISOString().slice(0, 10);
};

it("seeds a synthetic large library", () => {
  if (!enabled) return;
  if (!file || process.env.SEED_CONFIRM_FICTIONAL !== "1") throw new Error("Set SEED_DB, SEED_CONFIRM_FICTIONAL=1 and SEED_LARGE=1.");
  if (fs.existsSync(file)) throw new Error("SEED_DB must be a NEW file (refusing to touch an existing database).");
  if (path.resolve(file).startsWith(path.resolve("data"))) throw new Error("Refusing to seed inside the app's data folder.");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  process.env.DATA_DIR = path.dirname(file);
  const db = openDatabase(file);
  setDbForTests(db);
  const S = Number(process.env.SEED_SCALE ?? 1);
  const now = "2026-12-01T12:00:00.000Z";
  const counts: Record<string, number> = { movie: Math.round(2500 * S), tv: Math.round(700 * S), anime: Math.round(700 * S), game: Math.round(800 * S), book: Math.round(700 * S), manga: Math.round(350 * S), comic: Math.round(250 * S) };
  const ids: Record<string, number[]> = {};
  const uid = () => crypto.randomUUID();

  db.transaction(() => {
    let n = 0;
    for (const [type, c] of Object.entries(counts)) {
      ids[type] = [];
      for (let i = 0; i < c; i++) {
        n++;
        const status = pick(["completed", "completed", "completed", "watching", "plan", "dropped"] as const);
        const rated = status !== "plan" && R() < 0.8;
        const screen = type === "movie" || type === "tv" || type === "anime";
        const segs =
          type === "tv" ? Array.from({ length: int(1, 5) }, (_, s) => ({ kind: "season" as const, label: `Season ${s + 1}`, seasonNumber: s + 1, courNumber: null, episodeCount: int(6, 13) }))
          : type === "anime" ? (R() < 0.05 ? [{ kind: "season" as const, label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: int(100, 220) }] : Array.from({ length: int(1, 3) }, (_, s) => ({ kind: "cour" as const, label: `Cour ${s + 1}`, seasonNumber: 1, courNumber: s + 1, episodeCount: 12 })))
          : undefined;
        const m = createMedia({
          type: type as never,
          metadata: { title: title(n), year: int(1975, 2026), runtimeMin: screen ? (type === "movie" ? int(80, 170) : type === "tv" ? int(22, 60) : 24) : null, genres: [pick(GENRES), pick(GENRES)] },
          review: { status, rating: rated ? halfStar() : null, watchedOn: type === "movie" && status === "completed" && R() < 0.9 ? dayBetween(2012, 2026) : null, body: R() < 0.15 ? "A fictional review line for load testing." : "" } as never,
          segments: segs,
        });
        ids[type].push(m.id);
      }
    }
  })();

  db.transaction(() => {
    // Episodes: mark a prefix watched (some out of order), spread over years.
    const eps = db.prepare(`SELECT e.id, s.media_id FROM episode e JOIN segment s ON s.id = e.segment_id ORDER BY s.media_id, s.position, e.number`).all() as { id: number; media_id: number }[];
    const by = new Map<number, number[]>();
    for (const e of eps) by.set(e.media_id, [...(by.get(e.media_id) ?? []), e.id]);
    const mark = db.prepare(`INSERT OR IGNORE INTO episode_assessment (episode_id, state, rating, watched_at, updated_at) VALUES (?, 'watched', ?, ?, ?)`);
    for (const [, list] of by) {
      const upto = Math.floor(list.length * R());
      for (let i = 0; i < upto; i++) mark.run(list[i], R() < 0.2 ? halfStar() : null, `${dayBetween(2014, 2026)}T${String(int(0, 23)).padStart(2, "0")}:${String(int(0, 59)).padStart(2, "0")}:00.000Z`, now);
      if (R() < 0.1 && list.length > upto + 3) mark.run(list[upto + 2], null, `${dayBetween(2020, 2026)}T20:00:00.000Z`, now);
    }
    // Rewatches.
    const rw = db.prepare(`INSERT INTO watch_log (media_id, watched_on, rating, watched_in, created_at) VALUES (?,?,?,?,?)`);
    for (let i = 0; i < 1500 * S; i++) rw.run(pick(ids.movie), dayBetween(2015, 2026), R() < 0.5 ? halfStar() : null, R() < 0.1 ? "theater" : null, now);
    // Reading units and marks.
    const unit = db.prepare(`INSERT INTO reading_unit (media_id, kind, number, sort_key, created_at) VALUES (?,?,?,?,?) RETURNING id`);
    const rm = db.prepare(`INSERT INTO reading_mark (unit_id, state, read_at, updated_at) VALUES (?, 'read', ?, ?)`);
    for (const [type, kindName, n] of [["manga", "chapter", 90], ["comic", "issue", 50]] as const)
      for (const mid of ids[type]) {
        const total = int(10, n * 2);
        const read = Math.floor(total * R());
        for (let c = 1; c <= total; c++) {
          const u = (unit.get(mid, kindName, String(c), c, now) as { id: number }).id;
          if (c <= read) rm.run(u, `${dayBetween(2016, 2026)}T21:00:00.000Z`, now);
        }
      }
    // Runs and sessions for games and books.
    const run = db.prepare(`INSERT INTO run (uid, media_id, number, started_on, finished_on, outcome, percent, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?) RETURNING id`);
    const ses = db.prepare(`INSERT INTO activity_session (uid, media_id, run_id, kind, started_at, ended_at, duration_min, from_pos, to_pos, unit, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`);
    for (const type of ["game", "book"] as const)
      for (const mid of ids[type]) {
        if (R() < 0.3) continue;
        const done = R() < 0.5;
        const start = dayBetween(2016, 2025);
        const r = (run.get(uid(), mid, 1, start, done ? dayBetween(2025, 2026) : null, done ? "finished" : "active", done ? 100 : int(5, 90), now, now) as { id: number }).id;
        for (let k = 0; k < int(1, 12); k++) {
          const d = dayBetween(2016, 2026);
          const dur = int(20, 240);
          ses.run(uid(), mid, r, type === "game" ? "play" : "read", `${d}T19:00:00.000Z`, `${d}T${String(19 + Math.floor(dur / 60)).padStart(2, "0")}:00:00.000Z`, dur, type === "book" ? k * 30 : null, type === "book" ? k * 30 + 30 : null, type === "book" ? "page" : null, now, now);
        }
      }
    // Lists, boards, arena matches, feedback.
    const list = db.prepare(`INSERT INTO list (name, created_at, updated_at) VALUES (?,?,?) RETURNING id`);
    const li = db.prepare(`INSERT OR IGNORE INTO list_item (list_id, media_id, position, added_at) VALUES (?,?,?,?)`);
    for (let l = 0; l < 60 * S; l++) {
      const id = (list.get(`Synthetic list ${l}`, now, now) as { id: number }).id;
      for (let k = 0; k < int(5, 80); k++) li.run(id, pick(ids[pick(Object.keys(ids))]), k, now);
    }
    const am = db.prepare(`INSERT INTO arena_match (uid, subject, scope, left_id, right_id, result, created_at) VALUES (?, 'media', 'kind:movie', ?, ?, ?, ?)`);
    for (let k = 0; k < 3000 * S; k++) {
      const a = pick(ids.movie), b = pick(ids.movie);
      if (a !== b) am.run(uid(), a, b, pick(["left", "right", "tie", "skip"]), now);
    }
  })();
  // ---- Sprint 04 structures (fictional): very long anime, arcs, franchises, characters, lore, wiki,
  // moments, memories, awards, recovery records, game items and integration events.
  db.transaction(() => {
    // Two very long anime (1,100 and 2,400 episodes) to exercise pagination.
    for (const [n, total] of [[1, 1100], [2, 2400]] as const) {
      const m = createMedia({ type: "anime", metadata: { title: `Endless Voyage ${n}`, year: 1999, runtimeMin: 24, genres: ["Adventure"] }, review: { status: "watching" } as never,
        segments: [{ kind: "season", label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: total }] });
      ids.anime.push(m.id);
      const epIds = (db.prepare(`SELECT e.id FROM episode e JOIN segment s ON s.id = e.segment_id WHERE s.media_id = ? ORDER BY e.number`).all(m.id) as { id: number }[]).map((r) => r.id);
      const mark = db.prepare(`INSERT OR IGNORE INTO episode_assessment (episode_id, state, watched_at, updated_at) VALUES (?, 'watched', ?, ?)`);
      for (let i = 0; i < Math.floor(total * 0.6); i++) mark.run(epIds[i], `${dayBetween(2010, 2026)}T20:00:00.000Z`, now);
      const meta = db.prepare(`INSERT INTO episode_meta (episode_id, canon, source, certainty, updated_at) VALUES (?, ?, 'provider', 'approximate', ?)`);
      for (const e of epIds) meta.run(e, R() < 0.2 ? "filler" : R() < 0.05 ? "mixed" : "canon", now);
      const part = db.prepare(`INSERT INTO story_part (uid, media_id, parent_id, kind, name, position, canon, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?) RETURNING id`);
      const range = db.prepare(`INSERT INTO story_part_range (part_id, from_episode_id, to_episode_id, position) VALUES (?,?,?,0)`);
      let at = 0, saga: number | null = null;
      for (let k = 0; at < total; k++) {
        if (k % 6 === 0) saga = (part.get(uid(), m.id, null, "saga", `Saga ${k / 6 + 1}`, k, "canon", now, now) as { id: number }).id;
        const len = int(8, 40);
        const a = (part.get(uid(), m.id, saga, "arc", `Arc ${k + 1}`, k, R() < 0.15 ? "filler" : "canon", now, now) as { id: number }).id;
        range.run(a, epIds[at], epIds[Math.min(total, at + len) - 1]);
        at += len;
      }
    }
    // Franchises with members and thousands of typed relations.
    const all = Object.values(ids).flat();
    const fr = db.prepare(`INSERT INTO franchise (uid, name, kind, created_at, updated_at) VALUES (?,?,?,?,?) RETURNING id`);
    const fm = db.prepare(`INSERT OR IGNORE INTO franchise_member (franchise_id, media_id, order_position, added_at) VALUES (?,?,?,?)`);
    const rel = db.prepare(`INSERT INTO media_relation (from_media_id, to_media_id, relation, source, created_at) VALUES (?,?,?,?,?)`);
    const franchises: number[] = [];
    for (let f = 0; f < 300 * S; f++) {
      const id = (fr.get(uid(), `Synthetic Universe ${f}`, "universe", now, now) as { id: number }).id;
      franchises.push(id);
      const members = Array.from({ length: int(3, 25) }, () => pick(all));
      members.forEach((mid, k) => fm.run(id, mid, k, now));
      for (let k = 1; k < members.length; k++) if (members[k] !== members[k - 1]) rel.run(members[k - 1], members[k], pick(["sequel", "prequel", "spin_off", "adaptation", "remake", "shared_universe", "companion", "alternate_timeline"]), "user", now);
    }
    // Characters with appearances and structured first appearances.
    const ch = db.prepare(`INSERT INTO character (uid, name, rating, favorite, created_at, updated_at, aliases, franchise_id) VALUES (?,?,?,?,?,?,?,?) RETURNING id`);
    const role = db.prepare(`INSERT OR IGNORE INTO character_role (character_id, media_id, role, first_sort, source, first_certainty) VALUES (?,?,?,?,?,?)`);
    const chars: number[] = [];
    for (let k = 0; k < 20000 * S; k++) {
      const id = (ch.get(uid(), `${pick(WORDS)} ${pick(WORDS)}-${k}`, R() < 0.3 ? halfStar() : null, R() < 0.05 ? 1 : 0, now, now, R() < 0.1 ? JSON.stringify([`${pick(WORDS)}`]) : "[]", pick(franchises)) as { id: number }).id;
      chars.push(id);
      for (let a = 0; a < int(1, 3); a++) role.run(id, pick(all), pick(["protagonist", "antagonist", "supporting", "minor"]), int(1, 200), "user", R() < 0.5 ? "exact" : "unknown");
    }
    const le = db.prepare(`INSERT INTO lore_entity (uid, franchise_id, kind, name, created_at, updated_at) VALUES (?,?,?,?,?,?) RETURNING id`);
    const ll = db.prepare(`INSERT OR IGNORE INTO lore_link (entity_id, subject, subject_id, relation, created_at) VALUES (?, 'character', ?, 'member', ?)`);
    for (let k = 0; k < 2000 * S; k++) {
      const id = (le.get(uid(), pick(franchises), pick(["faction", "organization", "location", "power"]), `Lore ${k}`, now, now) as { id: number }).id;
      for (let j = 0; j < int(1, 8); j++) ll.run(id, pick(chars), now);
    }
    // Wiki, moments, memories.
    const wn = db.prepare(`INSERT INTO wiki_note (uid, slug, title, body, kind, verification, subject, subject_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)`);
    for (let k = 0; k < 3000 * S; k++) wn.run(uid(), `note-${k}`, `Synthetic note ${k}`, `Fictional notes about ${pick(WORDS)} and ${pick(WORDS)}. `.repeat(int(1, 20)), pick(["note", "lore", "theory", "research"]), pick(["personal", "theory"]), "character", pick(chars), now, now);
    const mo = db.prepare(`INSERT INTO moment (uid, media_id, title, description, rating, favorite, kind, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)`);
    for (let k = 0; k < 5000 * S; k++) mo.run(uid(), pick(all), `Moment ${k}`, "A fictional scene.", R() < 0.6 ? halfStar() : null, R() < 0.1 ? 1 : 0, pick(["moment", "fight", "emotional", "twist", "finale"]), now, now);
    const me = db.prepare(`INSERT INTO memory (uid, title, kind, date_precision, on_day, share_ash, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?) RETURNING id`);
    const ml = db.prepare(`INSERT OR IGNORE INTO memory_link (memory_id, subject, subject_id) VALUES (?, 'media', ?)`);
    for (let k = 0; k < 1500 * S; k++) {
      const undated = R() < 0.2;
      const id = (me.get(uid(), `Memory ${k}`, pick(["memory", "cinema", "first", "nostalgia"]), undated ? "none" : "day", undated ? null : dayBetween(2000, 2026), R() < 0.2 ? 1 : 0, now, now) as { id: number }).id;
      ml.run(id, pick(all));
    }
    // Awards archive, subject ratings, game items, recovery history, integration events.
    const aw = db.prepare(`INSERT INTO award_ceremony (uid, name, year, status, created_at, updated_at) VALUES (?,?,?,?,?,?) RETURNING id`);
    const ac = db.prepare(`INSERT INTO award_category (ceremony_id, name, position) VALUES (?,?,?) RETURNING id`);
    const an = db.prepare(`INSERT OR IGNORE INTO award_nominee (category_id, subject, subject_id, status, created_at) VALUES (?, 'media', ?, ?, ?)`);
    for (let y = 2020; y <= 2026; y++) {
      const c = (aw.get(uid(), `Specular Awards ${y}`, y, y < 2026 ? "final" : "draft", now, now) as { id: number }).id;
      for (let k = 0; k < 12; k++) {
        const cat = (ac.get(c, `Category ${k}`, k) as { id: number }).id;
        for (let j = 0; j < 5; j++) an.run(cat, pick(all), j === 0 && y < 2026 ? "winner" : "nominee", now);
      }
    }
    const sr = db.prepare(`INSERT OR IGNORE INTO subject_rating (subject, subject_id, rating, created_at, updated_at) VALUES ('character', ?, ?, ?, ?)`);
    for (let k = 0; k < 5000 * S; k++) sr.run(pick(chars), halfStar(), now, now);
    const gi = db.prepare(`INSERT INTO game_item (uid, media_id, kind, title, position, state, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)`);
    for (const mid of ids.game) for (let k = 0; k < int(0, 20); k++) gi.run(uid(), mid, pick(["quest", "boss", "achievement", "dlc", "ending"]), `Item ${k}`, k, pick(["todo", "done"]), now, now);
    const ue = db.prepare(`INSERT INTO undo_entry (token, label, snapshot, created_at, entity, entity_id, expires_at) VALUES (?,?,?,?,?,?,?)`);
    for (let k = 0; k < 500 * S; k++) ue.run(uid(), `Deleted synthetic record ${k}`, "{}", now, "moment", k, "2026-12-15T12:00:00.000Z");
    const bc = (db.prepare(`INSERT INTO bridge_connection (uid, app, label, status, created_at, updated_at) VALUES (?, 'mock', 'Synthetic mock app', 'active', ?, ?) RETURNING id`).get(uid(), now, now) as { id: number }).id;
    const be = db.prepare(`INSERT INTO bridge_event (event_id, connection_id, direction, type, resource, resource_id, origin_app, payload_hash, status, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)`);
    for (let k = 0; k < 10000 * S; k++) be.run(uid(), bc, R() < 0.5 ? "out" : "in", "activity.upsert", "activity", `eos:activity:${k}`, "entertainment_os", "h", "delivered", now);
  })();
  const c = db.prepare(`SELECT (SELECT COUNT(*) FROM media) titles, (SELECT COUNT(*) FROM episode) episodes, (SELECT COUNT(*) FROM episode_assessment) watched, (SELECT COUNT(*) FROM reading_unit) units, (SELECT COUNT(*) FROM activity_session) sessions, (SELECT COUNT(*) FROM watch_log) rewatches, (SELECT COUNT(*) FROM media_relation) relations, (SELECT COUNT(*) FROM character) characters, (SELECT COUNT(*) FROM story_part) storyParts, (SELECT COUNT(*) FROM moment) moments, (SELECT COUNT(*) FROM wiki_note) wiki, (SELECT COUNT(*) FROM bridge_event) bridgeEvents`).get();
  console.log("SYNTHETIC LIBRARY", JSON.stringify(c));
  db.close();
}, 600_000);
