/**
 * FICTIONAL anime/franchise demo data (for previews and screenshots only; every name is invented).
 *
 *   SEED_DB=/scratch/anime/watch.db SEED_CONFIRM_FICTIONAL=1 SEED_ANIME=1 npx vitest run -c vitest.seed.config.ts scripts/demo/anime.seed.ts
 *
 * Creates a NEW database file (refuses an existing one): a 1,100-episode series with sagas, arcs,
 * episode metadata, reviews and themes; its manga with chapter mappings; a franchise universe
 * with relations, characters (one not yet reached), a faction, releases and a small cached catalogue.
 */
import fs from "node:fs";
import { it } from "vitest";
import { openDatabase, setDbForTests } from "@/lib/db";
import { createMedia, getMediaDetail, setAssessment } from "@/lib/repo/media";
import { addCharacter } from "@/lib/repo/eco/ratings";
import { addRange, markUnits, unitsFor } from "@/lib/repo/eco/units";
import { createFranchise } from "@/lib/repo/eco/franchises";
import { createPart, ratePart } from "@/lib/s4/anime/structure";
import { importEpisodeMeta, saveEpisodeReview, setEpisodeMeta } from "@/lib/s4/anime/episodes";
import { addMapping } from "@/lib/s4/anime/adaptation";
import { addCredit, addTheme, setPref } from "@/lib/s4/anime/meta";
import { createOrder } from "@/lib/s4/anime/orders";
import { relate } from "@/lib/s4/anime/universe";

const file = process.env.SEED_DB ?? "";
const enabled = process.env.SEED_ANIME === "1";

it.runIf(enabled)("seeds fictional anime data", () => {
  if (process.env.SEED_CONFIRM_FICTIONAL !== "1") throw new Error("Set SEED_CONFIRM_FICTIONAL=1: this writes fictional data only.");
  if (!file || fs.existsSync(file)) throw new Error("SEED_DB must be a NEW file path.");
  const db = openDatabase(file);
  setDbForTests(db);
  const segs = Array.from({ length: 10 }, (_, i) => ({ kind: "season" as const, label: `Season ${i + 1}`, seasonNumber: i + 1, courNumber: null, episodeCount: 110 }));
  const show = createMedia({ type: "anime", metadata: { title: "Starfall Tides", year: 2015, overview: "A fictional long-running adventure (demo data)." }, review: { status: "watching", rating: 4.5 }, segments: segs });
  const eps = getMediaDetail(show.id)!.segments.flatMap((s) => s.episodes);
  const up = db.prepare(`UPDATE episode SET title = ?, air_date = ? WHERE id = ?`);
  eps.forEach((e, i) => up.run(`Demo episode ${i + 1}`, new Date(Date.UTC(2015, 3, 5) + i * 7 * 86400000).toISOString().slice(0, 10), e.id));
  eps.slice(0, 236).forEach((e, i) => setAssessment(show.id, e.id, { state: "watched", rating: [3.5, 4, 4.5, 5, 3][i % 5] }));
  db.prepare(`UPDATE episode_assessment SET watched_at = ? WHERE episode_id = ?`).run("2026-12-30T21:00:00.000Z", eps[235].id);
  const saga = createPart({ mediaId: show.id, name: "Harbor Saga", kind: "saga" });
  const a1 = createPart({ mediaId: show.id, name: "Lantern Isle Arc", parentId: saga.id, canon: "canon", ranges: [{ fromEpisodeId: eps[0].id, toEpisodeId: eps[44].id }] });
  createPart({ mediaId: show.id, name: "Cinder Market Arc", parentId: saga.id, canon: "canon", ranges: [{ fromEpisodeId: eps[45].id, toEpisodeId: eps[129].id }] });
  createPart({ mediaId: show.id, name: "Summer Festival (filler)", parentId: saga.id, canon: "filler", ranges: [{ fromEpisodeId: eps[130].id, toEpisodeId: eps[139].id }] });
  createPart({ mediaId: show.id, name: "Velvet Tower Arc", parentId: saga.id, canon: "canon", ranges: [{ fromEpisodeId: eps[140].id, toEpisodeId: eps[259].id }] });
  // An imported arc further ahead: its name stays hidden until reached.
  db.prepare(`INSERT INTO story_part (uid, media_id, kind, name, position, source, certainty, created_at, updated_at) VALUES ('demo-imported-arc', ?, 'arc', 'Demo Future Arc', 90, 'import', 'approximate', '2026-01-01', '2026-01-01')`).run(show.id);
  const fid = (db.prepare(`SELECT id FROM story_part WHERE uid = 'demo-imported-arc'`).get() as { id: number }).id;
  db.prepare(`INSERT INTO story_part_range (part_id, from_episode_id, to_episode_id) VALUES (?,?,?)`).run(fid, eps[400].id, eps[480].id);
  ratePart(a1.id, { rating: 5, review: "The best opening arc (demo)." });
  importEpisodeMeta(show.id, eps.slice(130, 140).map((e) => ({ episodeId: e.id, canon: "filler" as const })), "Demo filler list (fixture)");
  importEpisodeMeta(show.id, [{ episodeId: eps[60].id, canon: "recap" }], "Demo filler list (fixture)");
  setEpisodeMeta(eps[135].id, { canon: "mixed" });
  saveEpisodeReview(eps[44].id, { body: "A perfect arc finale (demo review)." });
  addCredit({ mediaId: show.id, person: "Studio Meridian (fictional)", role: "studio" });
  addCredit({ mediaId: show.id, person: "A. Director (fictional)", role: "director" });
  addTheme({ mediaId: show.id, kind: "opening", number: 1, title: "Tidal Lanterns", artist: "The Demo Band", episodes: "1–110" });
  addTheme({ mediaId: show.id, kind: "ending", number: 1, title: "Quiet Harbor", artist: "Demo Singer", episodes: "1–55" });
  setPref(show.id, { audio: "sub", languages: ["Japanese", "English subtitles"] });
  const hero = addCharacter({ name: "Nova Reyes (fictional)", mediaId: show.id, role: "protagonist" });
  db.prepare(`UPDATE character_role SET first_episode_id = ? WHERE character_id = ?`).run(eps[0].id, hero.id);
  addCharacter({ name: "The Hollow King (fictional)", mediaId: show.id, role: "antagonist", firstSort: 700 });
  addCredit({ mediaId: show.id, person: "V. Actor (fictional)", role: "voice", characterId: hero.id, language: "Japanese" });

  const manga = createMedia({ type: "manga", metadata: { title: "Starfall Tides (manga)", year: 2012 }, review: { status: "watching" } });
  addRange(manga.id, "chapter", 1, 400);
  const ch = unitsFor(manga.id);
  markUnits(ch.slice(0, 180).map((u) => u.id), { state: "read" });
  relate(show.id, manga.id, "source");
  for (let i = 0; i < 230; i += 1) {
    if (i >= 130 && i < 140) addMapping({ mediaId: show.id, sourceMediaId: manga.id, episodeId: eps[i].id, animeOriginal: true, precision: "exact" });
    else { const c = Math.floor(i * 0.78); addMapping({ mediaId: show.id, sourceMediaId: manga.id, episodeId: eps[i].id, fromUnitId: ch[c].id, toUnitId: ch[c + 1].id, precision: i < 100 ? "exact" : "approximate" }); }
  }
  const movie = createMedia({ type: "movie", metadata: { title: "Starfall Tides: Red Harbor", year: 2019 }, review: { status: "completed", rating: 4 } });
  const s2 = createMedia({ type: "anime", metadata: { title: "Starfall Tides: Next Wave", year: 2027 }, review: { status: "plan" }, segments: [{ kind: "season", label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: 12 }] });
  const remake = createMedia({ type: "anime", metadata: { title: "Starfall Tides (2024 remake)", year: 2024 } });
  relate(show.id, s2.id, "sequel");
  relate(show.id, movie.id, "companion");
  relate(show.id, remake.id, "remake");
  relate(s2.id, remake.id, "alternate_timeline");
  const fr = createFranchise({ name: "Starfall Universe", kind: "universe", description: "Fictional demo universe.", mediaIds: [show.id, manga.id, movie.id, s2.id, remake.id] });
  createOrder({ franchiseId: fr.id, name: "Recommended order", kind: "recommended", items: [{ mediaId: show.id }, { mediaId: movie.id }, { mediaId: s2.id }] });
  db.prepare(`INSERT INTO lore_entity (uid, franchise_id, kind, name, description, created_at, updated_at) VALUES ('demo-f1', ?, 'faction', 'The Lantern Guild', 'Fictional demo faction.', '2026-01-01', '2026-01-01')`).run(fr.id);
  db.prepare(`INSERT INTO lore_entity (uid, franchise_id, kind, name, reveal_episode_id, created_at, updated_at) VALUES ('demo-f2', ?, 'organization', 'Secret Order (demo spoiler)', ?, '2026-01-01', '2026-01-01')`).run(fr.id, eps[800].id);
  db.prepare(`INSERT INTO release_event (uid, media_id, kind, title, date, precision, status, source, created_at, updated_at) VALUES ('demo-r1', ?, 'premiere', 'Season 1 premiere', '2027-04-01', 'month', 'scheduled', 'user', '2026-01-01', '2026-01-01')`).run(s2.id);
  const ins = db.prepare(`INSERT INTO anime_catalog (anilist_id, title, format, status, season, year, episodes, duration, source, genres, tags, studios, relations, recs, adult, popularity, score, fetched_at) VALUES (?,?,?,?,?,?,?,?,'MANGA',?,'[]',?,'[]','[]',0,?,?,'2026-12-31')`);
  const words = ["Amber", "Orbit", "Willow", "Signal", "Saffron", "Velvet", "Echo", "Cinder"];
  words.forEach((w, i) => ins.run(900000 + i, `${w} Academy (demo)`, i % 3 ? "TV" : "MOVIE", i < 5 ? "RELEASING" : "NOT_YET_RELEASED", "WINTER", 2027, 12, i % 4 ? 24 : 12, JSON.stringify([["Action", "Fantasy"], ["Comedy"], ["Drama", "Romance"]][i % 3]), JSON.stringify([["Studio Meridian (fictional)"], ["Demo Works"]][i % 2]), 1000 - i * 50, 70 + i));
  db.close();
});
