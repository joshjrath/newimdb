/**
 * FICTIONAL Sprint 04 demo data, for the review package's screenshots only. Every title, person,
 * studio, character and place below is invented. Never run against a real library.
 *
 *   SEED_FROM=/scratch/base/watch.db SEED_DB=/scratch/s04/watch.db SEED_CONFIRM_FICTIONAL=1 SEED_S04=1 \
 *     npx vitest run -c vitest.seed.config.ts scripts/demo/sprint04.seed.ts
 *
 * SEED_FROM is an existing fictional demo database (e.g. anime.seed.ts + ecosystem.seed.ts output);
 * it is only read. SEED_DB must be a NEW path: the base is copied there (refuses an existing file),
 * opened through the app's openDatabase (migrating to the current schema with its verified snapshot)
 * and the Sprint 04 records are added through the app's own repository functions and actions.
 * Activity is dated mostly in 2026 (the clock is set while writing); bridge connections, offline
 * receipts, import previews and "Recently deleted" entries use the real clock so they are current
 * when the server starts. Ends with a smoke check: schema version, integrity and the inventory
 * fingerprint. A vitest-free check of the result: node scripts/demo/sprint04.check.ts <SEED_DB>
 */
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { it, vi } from "vitest";
import { openDatabase, setDbForTests, type DB } from "@/lib/db";
import { createMedia, getMediaDetail, setAssessment } from "@/lib/repo/media";
import { addCharacter, listCriteria, updateCharacter } from "@/lib/repo/eco/ratings";
import { addRange, unitsFor, markUnits } from "@/lib/repo/eco/units";
import { startRun, updateRun } from "@/lib/repo/eco/runs";
import { logSession } from "@/lib/repo/eco/sessions";
import { addEdition } from "@/lib/repo/eco/works";
import { createList } from "@/lib/repo/lists";
import { addMember } from "@/lib/repo/eco/franchises";
import { runAction } from "@/lib/eco/actions";
import { seedStarfall } from "./starfall";
import { createPart, listParts, ratePart } from "@/lib/s4/anime/structure";
import { addRewatch, saveEpisodeReview, setEpisodeMeta } from "@/lib/s4/anime/episodes";
import { addMapping } from "@/lib/s4/anime/adaptation";
import { addCredit, addTheme, rateTheme, themesFor } from "@/lib/s4/anime/meta";
import { createOrder } from "@/lib/s4/anime/orders";
import { relate } from "@/lib/s4/anime/universe";
import { addRelation, characterRating, setFirstAppearance, updateCharacterExtras } from "@/lib/s4/depth/characters";
import { addLore, linkLore } from "@/lib/s4/depth/lore";
import { saveTemplate, setSubjectRating, setSubjectScores } from "@/lib/s4/depth/lab";
import { saveComparison } from "@/lib/s4/depth/compare";
import { induct } from "@/lib/s4/depth/hall";
import { addCategory, ceremonyView, createCeremony, finalizeCeremony, nominate, setNomineeStatus, vote } from "@/lib/s4/depth/awards";
import { recordMatch } from "@/lib/intel/arena";
import { addToMomentList, createMoment, createMomentList, deleteMoment } from "@/lib/s4/memory/moments";
import { createMemory, setMemoryShare } from "@/lib/s4/memory/memories";
import { createWikiNote, deleteWikiNote, updateWikiNote } from "@/lib/s4/memory/wiki";
import { rebuildSearchIndex } from "@/lib/s4/search";
import * as games from "@/lib/s4/track/games";
import * as reading from "@/lib/s4/track/reading";
import * as coll from "@/lib/s4/track/collection";
import * as ch from "@/lib/s4/track/challenges";
import { setHomeLayout } from "@/lib/s4/track/homeLayout";
import { applyBatch } from "@/lib/s4/device/sync";
import { applyImport, batchPage, previewImport } from "@/lib/s4/imports/engine";
import { createConnection, setScope } from "@/lib/s4/bridge/connections";
import { handleEvents } from "@/lib/s4/bridge/http";
import { MockCounterpart } from "@/lib/s4/bridge/mock";
import { buildInventory } from "@/lib/backup/inventory";
import { checkDatabase } from "@/lib/backup/archive";

const from = process.env.SEED_FROM ?? "";
const file = process.env.SEED_DB ?? "";
const enabled = process.env.SEED_S04 === "1";
const MAX_BASE_TITLES = 60;
const fixture = (f: string) => fs.readFileSync(path.resolve("tests/fixtures/imports", f), "utf8");

it.runIf(enabled)("seeds fictional Sprint 04 demo data", async () => {
  if (process.env.SEED_CONFIRM_FICTIONAL !== "1") throw new Error("Set SEED_CONFIRM_FICTIONAL=1: this writes fictional data only.");
  if (!from || !fs.existsSync(from)) throw new Error("SEED_FROM must be an existing fictional demo database.");
  if (!file || fs.existsSync(file)) throw new Error("SEED_DB must be a NEW file path (refusing to overwrite).");
  for (const p of [from, file]) if (path.resolve(p).startsWith(path.resolve("data") + path.sep)) throw new Error("Refusing to use the app's data folder.");
  // Read-only look at the base: a demo copy, not a library.
  const base = new Database(from, { readonly: true, fileMustExist: true });
  const n = (base.prepare(`SELECT COUNT(*) n FROM media`).get() as { n: number }).n;
  if (n > MAX_BASE_TITLES) throw new Error(`SEED_FROM has ${n} titles: it looks like a real library. Refusing.`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  base.exec(`VACUUM INTO '${path.resolve(file).replace(/'/g, "''")}'`); // consistent copy, WAL included
  base.close();

  process.env.DATA_DIR = path.dirname(file);
  const db = openDatabase(file);
  setDbForTests(db);
  try {
    vi.useFakeTimers({ toFake: ["Date"] });
    seed(db);
    vi.useRealTimers();
    await seedCurrent(db);
  } finally {
    vi.useRealTimers();
  }
  rebuildSearchIndex(db);
  smoke(db);
  db.close();
});

/** Sets the clock for the records written next (Date only; timers are untouched). */
let clock = 0;
const at = (iso: string) => {
  clock = Date.parse(iso);
  vi.setSystemTime(clock);
};
/** Moves the clock on a little so successive writes keep their order. */
const tick = (min = 7) => vi.setSystemTime((clock += min * 60_000));

const q = <T>(db: DB, sql: string, ...a: unknown[]) => db.prepare(sql).get(...a) as T;
const mediaByTitle = (db: DB, t: string) => q<{ id: number } | undefined>(db, `SELECT id FROM media WHERE title = ?`, t)?.id;

const ids: Record<string, number> = {};

function seed(db: DB) {
  // ---------- Anime universe ----------
  at("2026-01-10T19:00:00Z");
  let showId = mediaByTitle(db, "Starfall Tides");
  if (!showId) showId = seedStarfall(db).show.id;
  const show = showId;
  const eps = getMediaDetail(show)!.segments.flatMap((s) => s.episodes);
  const manga = mediaByTitle(db, "Starfall Tides (manga)")!;
  const movie = mediaByTitle(db, "Starfall Tides: Red Harbor")!;
  const s2 = mediaByTitle(db, "Starfall Tides: Next Wave")!;
  const remake = mediaByTitle(db, "Starfall Tides (2024 remake)")!;
  const fr = q<{ id: number }>(db, `SELECT id FROM franchise WHERE name = 'Starfall Universe'`).id;
  Object.assign(ids, { show, manga, movie, s2, remake, fr });
  // Spread the watched episodes across 2026 (the original seed marks them all at once).
  const stamp = db.prepare(`UPDATE episode_assessment SET watched_at = ?, updated_at = ? WHERE episode_id = ?`);
  eps.slice(0, 235).forEach((e, i) => {
    const t = new Date(Date.UTC(2026, 0, 3) + Math.floor(i * 1.5) * 86_400_000 + 20 * 3_600_000).toISOString();
    stamp.run(t, t, e.id);
  });

  // A second saga with arcs, and one arc you're in the middle of.
  tick();
  const saga2 = createPart({ mediaId: show, name: "Skyward Saga", kind: "saga", note: "Fictional demo saga." });
  const stormArc = createPart({ mediaId: show, name: "Stormglass Arc", parentId: saga2.id, canon: "canon", ranges: [{ fromEpisodeId: eps[260].id, toEpisodeId: eps[329].id }] });
  createPart({ mediaId: show, name: "Tides So Far (recap episodes)", parentId: saga2.id, canon: "mixed", ranges: [{ fromEpisodeId: eps[330].id, toEpisodeId: eps[331].id }] });
  const parts = listParts(show) as unknown as { id: number; name: string }[];
  const flat = (function walk(list: unknown[]): { id: number; name: string }[] {
    return (list as { id: number; name: string; children?: unknown[] }[]).flatMap((p) => [p, ...walk(p.children ?? [])]);
  })(parts);
  const arc = (name: string) => flat.find((p) => p.name === name)?.id ?? q<{ id: number }>(db, `SELECT id FROM story_part WHERE media_id = ? AND name = ?`, show, name).id;
  ratePart(arc("Cinder Market Arc"), { rating: 4, review: "Slow start, superb finish (fictional review)." });
  ratePart(arc("Velvet Tower Arc"), { rating: 4.5, favorite: true });
  ratePart(arc("Summer Festival (filler)"), { rating: 2.5, review: "Skippable, but the beach episode is fun." });
  void stormArc;

  // Episode metadata with provenance: a recap you confirmed, a correction of an imported label.
  tick();
  setEpisodeMeta(eps[88].id, { canon: "recap", source: "user" });
  setEpisodeMeta(eps[175].id, { canon: "mixed", certainty: "approximate", source: "user" });
  setEpisodeMeta(eps[200].id, { canon: "filler", source: "import", sourceName: "Demo filler list (fixture)" });
  // Episode reviews and a rewatch.
  at("2026-04-18T21:30:00Z");
  saveEpisodeReview(eps[129].id, { body: "The Cinder Market finale: the bridge scene is the best thing the show has done (fictional review)." });
  saveEpisodeReview(eps[222].id, { body: "A quiet episode that lets Nova breathe.", note: "Rewatch with subtitles on." });
  saveEpisodeReview(eps[230].id, { body: "Big reveal about the Lantern Guild.", spoiler: true });
  addRewatch(eps[44].id, { watchedOn: "2026-09-12", rating: 5, note: "Still perfect." });

  // Themes (names only), credits and voice actors.
  tick();
  addTheme({ mediaId: show, kind: "opening", number: 2, title: "Compass of Embers", artist: "Northlight Choir (fictional)", episodes: "111–220" });
  addTheme({ mediaId: show, kind: "ending", number: 2, title: "Salt on the Wind", artist: "Demo Singer", episodes: "56–110" });
  addTheme({ mediaId: show, kind: "insert", title: "Lanterns Rising", artist: "The Demo Band", episodes: "129" });
  for (const t of themesFor(show) as { id: number; title: string }[]) if (t.title === "Tidal Lanterns") rateTheme(t.id, { rating: 5, favorite: true });

  // Characters: first appearances, aliases, versions, relations.
  tick();
  const chars = (name: string) => q<{ id: number }>(db, `SELECT id FROM character WHERE name = ?`, name).id;
  const nova = chars("Nova Reyes (fictional)");
  const hollow = chars("The Hollow King (fictional)");
  const mk = (name: string, role: "protagonist" | "antagonist" | "supporting", ep: number | null, description: string) => {
    const c = addCharacter({ name, mediaId: show, role, description });
    if (ep != null) setFirstAppearance(c.id, show, { episodeId: eps[ep].id });
    return c.id;
  };
  const iris = mk("Captain Iris Vantor", "supporting", 3, "Captain of the Gull's Wake and Nova's mentor (fictional).");
  const kestrel = mk("Kestrel Ashby", "supporting", 46, "A rival salvager from the Cinder Market (fictional).");
  const brine = mk("Old Man Brine", "supporting", 10, "Lighthouse keeper of Lantern Isle (fictional).");
  const sable = mk("Warden Sable", "antagonist", 150, "Keeper of the Velvet Tower (fictional).");
  const pip = mk("Pip Marlowe", "supporting", 0, "Ship's cook and comic relief (fictional).");
  // First seen long after the watched point (episode 236): hidden by the Spoiler Shield.
  const quill = mk("Lady Quill", "antagonist", 700, "The twist villain of the Skyward Saga (fictional spoiler).");
  addCredit({ mediaId: show, person: "R. Calder (fictional)", role: "voice", characterId: iris, language: "Japanese" });
  addCredit({ mediaId: show, person: "M. Ostrova (fictional)", role: "voice", characterId: kestrel, language: "Japanese" });
  addCredit({ mediaId: show, person: "J. Pellham (fictional)", role: "voice", characterId: nova, language: "English" });
  addCredit({ mediaId: show, person: "T. Okonkwo-Lind (fictional)", role: "composer" });
  updateCharacterExtras(nova, { aliases: ["The Tidecaller", "Captain Nova"], versionLabel: "Original series", franchiseId: fr });
  const novaRemake = addCharacter({ name: "Nova Reyes (fictional)", mediaId: remake, role: "protagonist", description: "The 2024 remake's take on Nova (fictional)." }).id;
  updateCharacterExtras(novaRemake, { versionOf: nova, versionLabel: "2024 remake", franchiseId: fr });
  updateCharacterExtras(kestrel, { aliases: ["Ash-Hand"] });
  addRelation({ characterId: nova, otherId: iris, relation: "mentor", mediaId: show });
  addRelation({ characterId: nova, otherId: kestrel, relation: "rival", mediaId: show });
  addRelation({ characterId: nova, otherId: pip, relation: "crewmate", mediaId: show });
  addRelation({ characterId: kestrel, otherId: sable, relation: "former apprentice", mediaId: show, revealEpisodeId: eps[180].id });
  addRelation({ characterId: nova, otherId: quill, relation: "sister", mediaId: show, revealEpisodeId: eps[760].id });
  Object.assign(ids, { nova, iris, kestrel, brine, sable, pip, quill, hollow, novaRemake });

  // Character criteria, ratings, an Arena record (leaderboards).
  at("2026-05-02T20:00:00Z");
  setSubjectScores("character", nova, [{ criterion: "char_design", score: 4.5 }, { criterion: "char_development", score: 5 }, { criterion: "char_writing", score: 4.5 }], "first");
  setSubjectScores("character", iris, [{ criterion: "char_design", score: 5 }, { criterion: "char_development", score: 4 }], "first");
  setSubjectScores("character", kestrel, [{ criterion: "char_design", score: 4 }, { criterion: "char_development", score: 4.5 }], "first");
  setSubjectScores("character", sable, [{ criterion: "char_antagonist", score: 4.5 }, { criterion: "char_design", score: 4.5 }], "first");
  tick(60 * 24 * 90);
  setSubjectScores("character", nova, [{ criterion: "char_development", score: 5 }, { criterion: "char_writing", score: 5 }], "revisit");
  characterRating(nova, 5);
  characterRating(iris, 4.5);
  characterRating(kestrel, 4);
  characterRating(sable, 4);
  characterRating(pip, 3.5);
  updateCharacter(nova, { favorite: true });
  recordMatch({ subject: "character", scope: "all", left: nova, right: kestrel, result: "left" });
  recordMatch({ subject: "character", scope: "all", left: iris, right: sable, result: "left" });
  recordMatch({ subject: "character", scope: "all", left: kestrel, right: pip, result: "left" });

  // Lore: factions and locations, linked to characters and each other.
  tick();
  const guild = q<{ id: number }>(db, `SELECT id FROM lore_entity WHERE name = 'The Lantern Guild'`).id;
  const navy = addLore({ kind: "faction", name: "Tidewatch Navy", franchiseId: fr, description: "The fleet that polices the Starfall archipelago (fictional)." }).id;
  const isle = addLore({ kind: "location", name: "Lantern Isle", franchiseId: fr, description: "A lighthouse island where the story begins (fictional)." }).id;
  const market = addLore({ kind: "location", name: "Cinder Market", franchiseId: fr, description: "A floating bazaar built on old warships (fictional)." }).id;
  const tower = addLore({ kind: "location", name: "The Velvet Tower", franchiseId: fr, aliases: ["Sable's Spire"], description: "A prison-lighthouse in the storm belt (fictional)." }).id;
  linkLore({ entityId: guild, subject: "character", subjectId: brine, relation: "member" });
  linkLore({ entityId: guild, subject: "character", subjectId: nova, relation: "apprentice" });
  linkLore({ entityId: navy, subject: "character", subjectId: iris, relation: "former officer" });
  linkLore({ entityId: isle, subject: "character", subjectId: brine, relation: "lives here" });
  linkLore({ entityId: market, subject: "character", subjectId: kestrel, relation: "home port" });
  linkLore({ entityId: tower, subject: "character", subjectId: sable, relation: "warden" });
  linkLore({ entityId: navy, subject: "lore", subjectId: tower, relation: "runs" });
  linkLore({ entityId: guild, subject: "lore", subjectId: isle, relation: "headquarters" });
  linkLore({ entityId: guild, subject: "media", subjectId: show, relation: "appears in" });
  Object.assign(ids, { guild, navy, isle, market, tower });

  // Manga adaptation: exact, approximate and unknown mappings beyond the original seed's.
  tick();
  const chapters = unitsFor(manga).filter((u) => u.kind === "chapter");
  for (let i = 230; i < 236; i++) addMapping({ mediaId: show, sourceMediaId: manga, episodeId: eps[i].id, fromLabel: "Chapters 180–185 (unchecked)", precision: "unknown", note: "Not checked yet (demo)." });
  addMapping({ mediaId: show, sourceMediaId: manga, episodeId: eps[236].id, fromUnitId: chapters[184].id, toUnitId: chapters[186].id, precision: "approximate" });

  // Viewing orders and more franchise relations (companion, alternate timeline, your own link).
  tick();
  const ova = createMedia({ type: "anime", metadata: { title: "Starfall Tides: Lantern Nights (OVA)", year: 2018, overview: "A fictional two-part OVA (demo)." }, review: { status: "completed", rating: 4, watchedOn: "2026-02-14" }, segments: [{ kind: "season", label: "OVA", seasonNumber: 0, courNumber: null, episodeCount: 2 }] }).id;
  const novel = createMedia({ type: "book", metadata: { title: "Starfall Tides: The Cartographer's Log", year: 2020, overview: "A fictional companion novel (demo)." }, review: { status: "plan" } }).id;
  relate(show, ova, "side_story");
  relate(show, novel, "companion", "Read after the Velvet Tower Arc (my note).");
  relate(remake, movie, "alternate_timeline");
  relate(novel, movie, "user_defined", "Same lighthouse, twenty years later (my own link).");
  addMember(fr, ova);
  addMember(fr, novel, { note: "Companion novel (fictional)." });
  createOrder({ franchiseId: fr, name: "Story (chronological) order", kind: "chronological", items: [{ mediaId: novel }, { mediaId: show }, { mediaId: ova }, { mediaId: movie }, { mediaId: s2 }] });
  createOrder({ mediaId: show, name: "Canon-only marathon", kind: "custom", note: "Skips the filler and recaps (demo).", items: [{ episodeId: eps[0].id }, { episodeId: eps[44].id }, { episodeId: eps[129].id }, { episodeId: eps[140].id }] });
  Object.assign(ids, { ova, novel });

  // ---------- Extra fictional titles watched in 2026 (for awards, moments, memories) ----------
  at("2026-03-14T22:00:00Z");
  const film = (title: string, year: number, watchedOn: string, rating: number, genres: string[]) =>
    createMedia({ type: "movie", metadata: { title, year, runtimeMin: 118, genres, overview: "A fictional film (demo data)." }, review: { status: "completed", rating, watchedOn } as never }).id;
  const comet = film("Paper Comet", 2025, "2026-03-14", 4.5, ["Science fiction", "Drama"]);
  tick(60 * 24 * 110);
  const orchard = film("The Glass Orchard", 2026, "2026-07-02", 4, ["Mystery"]);
  tick(60 * 24 * 100);
  const courier = film("Nightfall Courier", 2026, "2026-10-19", 3.5, ["Thriller"]);
  const harbor = createMedia({ type: "tv", metadata: { title: "Harbor Nine", year: 2026, genres: ["Drama"], overview: "A fictional harbour-town drama (demo)." }, review: { status: "completed", rating: 4.5, watchedOn: "2026-11-30" } as never, segments: [{ kind: "season", label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: 8 }] }).id;
  for (const e of getMediaDetail(harbor)!.segments[0].episodes) setAssessment(harbor, e.id, { state: "watched", rating: 4 });
  Object.assign(ids, { comet, orchard, courier, harbor });

  // ---------- Rating Lab ----------
  at("2026-06-20T18:00:00Z");
  listCriteria(db); // the built-in criteria are created on first use (as the Rating Lab page does)
  saveTemplate({ name: "My shonen template", subject: "media", kinds: ["anime"], criteria: [{ key: "story", weight: 2 }, { key: "characters", weight: 2 }, { key: "fights", weight: 1.5 }, { key: "music", weight: 1 }, { key: "pacing", weight: 1 }], isDefault: true });
  saveTemplate({ name: "Arc scorecard", subject: "part", kinds: [], criteria: [{ key: "story", weight: 1 }, { key: "pacing", weight: 1 }, { key: "ending", weight: 1 }] });
  setSubjectScores("media", show, [{ criterion: "story", score: 4.5 }, { criterion: "characters", score: 5 }, { criterion: "fights", score: 4 }, { criterion: "music", score: 5 }, { criterion: "pacing", score: 3 }], "first");
  setSubjectScores("media", comet, [{ criterion: "story", score: 4.5 }, { criterion: "sound", score: 4 }], "first");
  setSubjectScores("media", orchard, [{ criterion: "story", score: 4 }, { criterion: "sound", score: 3.5 }], "first");
  setSubjectRating("story_part", arc("Lantern Isle Arc"), { rating: 5, review: "Still the gold standard." }, "first");
  setSubjectRating("story_part", arc("Velvet Tower Arc"), { rating: 4.5 }, "first");
  setSubjectRating("story_part", arc("Summer Festival (filler)"), { rating: 2.5 }, "first");
  const seg1 = q<{ id: number }>(db, `SELECT id FROM segment WHERE media_id = ? ORDER BY id LIMIT 1`, show).id;
  setSubjectRating("segment", seg1, { rating: 4.5, review: "Season 1 holds up." }, "first");
  tick(60 * 24 * 120);
  setSubjectRating("story_part", arc("Lantern Isle Arc"), { rating: 5 }, "rewatch");
  setSubjectScores("media", show, [{ criterion: "pacing", score: 3.5 }], "rewatch");
  // Episode ratings (the episode's own rating is the rating-lab record for episodes).
  setAssessment(show, eps[129].id, { rating: 5 });
  setAssessment(show, eps[135].id, { rating: 2 });
  saveComparison("Starfall film vs 2026 favourites", `media:${movie},media:${comet},media:${orchard}`);
  saveComparison("Rival captains", `character:${iris},character:${kestrel}`);

  // ---------- Moments (with characters, in a collection) ----------
  at("2026-08-08T21:00:00Z");
  const m1 = createMoment({ mediaId: show, title: "The bridge at Cinder Market", kind: "fight", episodeId: eps[129].id, positionLabel: "18:40", timestampSec: 1120, characterIds: [nova, kestrel], rating: 5, favorite: true, tags: ["rivals", "finale"], description: "Nova and Kestrel hold the bridge together (fictional)." }).id;
  tick();
  const m2 = createMoment({ mediaId: show, title: "Brine lights the lamp", kind: "emotional", episodeId: eps[44].id, characterIds: [brine, nova], rating: 5, quote: "A light is only lonely if no ship is looking for it.", tags: ["tears"] }).id;
  tick();
  const m3 = createMoment({ mediaId: show, title: "Sable's first appearance", kind: "introduction", episodeId: eps[150].id, characterIds: [sable], rating: 4.5 }).id;
  tick();
  const m4 = createMoment({ mediaId: comet, title: "The paper comet over the city", kind: "finale", rating: 4.5, spoiler: "none", description: "The final shot (fictional film)." }).id;
  tick();
  createMoment({ mediaId: show, title: "Lady Quill unmasked", kind: "twist", episodeId: eps[760].id, characterIds: [quill], description: "Withheld until you reach it (fictional spoiler)." });
  const best = createMomentList("Best fights", "Fictional demo collection.").id as number;
  addToMomentList(best, m1);
  addToMomentList(best, m3);
  const tears = createMomentList("Made me cry").id as number;
  addToMomentList(tears, m2);
  addToMomentList(tears, m4);

  // ---------- Hall of Fame ----------
  tick();
  induct({ category: "Anime", subject: "media", subjectId: show, note: "The series that got me back into anime (fictional)." });
  induct({ category: "Films", subject: "media", subjectId: comet });
  induct({ category: "Characters", subject: "character", subjectId: nova });
  induct({ category: "Characters", subject: "character", subjectId: iris });
  induct({ category: "Moments", subject: "moment", subjectId: m2 });

  // ---------- Specular Awards 2026 (finalised) and 2027 (draft) ----------
  at("2026-12-20T19:00:00Z");
  const c26 = createCeremony({ year: 2026 }).id;
  const cats = ceremonyView(c26).categories as { id: number; name: string }[];
  const cat = (name: string) => cats.find((c) => c.name === name)!.id;
  const nom = (c: string, subject: Parameters<typeof nominate>[1], list: number[], winner: number) => {
    const out = list.map((id) => ({ id, nid: nominate(cat(c), subject, id).id }));
    setNomineeStatus(out.find((o) => o.id === winner)!.nid, "winner");
    return out;
  };
  const movies = nom("Movie of the Year", "media", [comet, orchard, courier], comet);
  vote(cat("Movie of the Year"), comet, orchard, "left");
  vote(cat("Movie of the Year"), orchard, courier, "left");
  setNomineeStatus(movies.find((m) => m.id === orchard)!.nid, "honorable");
  nom("Series of the Year", "media", [harbor], harbor);
  nom("Anime of the Year", "media", [show, ova], show);
  nom("Best Character", "character", [nova, iris, kestrel], iris);
  nom("Best Villain", "character", [sable], sable);
  nom("Best Fight", "moment", [m1, m3], m1);
  nom("Favourite Franchise", "franchise", [fr], fr);
  const custom = addCategory(c26, { name: "Best Lighthouse (custom)", subject: "media", note: "A custom category (fictional)." }) as { id: number } | undefined;
  void custom;
  finalizeCeremony(c26);
  tick();
  // 2027: a draft with early picks in one category (so voting shows) and the rest still empty.
  const c27 = createCeremony({ year: 2027 }).id;
  const best27 = (ceremonyView(c27).categories as { id: number; name: string }[]).find((c) => c.name === "Best Character")!.id;
  for (const c of [nova, iris, kestrel]) nominate(best27, "character", c, "Early pick (fictional).");
  vote(best27, nova, kestrel, "left");
  Object.assign(ids, { c26, c27, m1, m2 });

  // ---------- Memories (no invented dates: unknown stays unknown) ----------
  at("2026-09-01T10:00:00Z");
  const mem1 = createMemory({ title: "First time I saw Starfall Tides", kind: "first", body: "A friend lent me the first season on a rainy week. I don't remember exactly when (fictional memory).", links: [{ subject: "media", id: show }] });
  const mem2 = createMemory({ title: "Paper Comet at the Orbit Cinema", kind: "cinema", datePrecision: "day", onDay: "2026-03-14", place: "Orbit Cinema (fictional)", body: "Late show, nearly empty room.", links: [{ subject: "media", id: comet }, { subject: "moment", id: m4 }] });
  const mem3 = createMemory({ title: "Lanterncon 2026", kind: "convention", datePrecision: "year", onDay: "2026", body: "Cosplayed Captain Iris (fictional convention).", links: [{ subject: "character", id: iris }] });
  createMemory({ title: "Harbor Nine finale night", kind: "shared", datePrecision: "month", onDay: "2026-11", body: "Watched the last two episodes back to back (fictional)." , links: [{ subject: "media", id: harbor }] });
  createMemory({ title: "Orchestra concert of the Starfall soundtrack", kind: "live", datePrecision: "approximate", onDay: "2026-06-21", body: "A fictional live event." });
  createMemory({ title: "Summer marathon", kind: "vacation", datePrecision: "range", onDay: "2026-08-01", toDay: "2026-08-10", body: "Finished the Velvet Tower Arc on holiday." });
  createMemory({ title: "Watching cartoons at grandma's", kind: "nostalgia", body: "Undated and private (fictional)." });
  setMemoryShare(mem1.id, true, true);
  setMemoryShare(mem2.id, true, true);
  void mem3;

  // ---------- Personal wiki (links, backlinks, revisions, a theory, a withheld note) ----------
  at("2026-10-03T20:00:00Z");
  const showUid = q<{ uid: string }>(db, `SELECT uid FROM media WHERE id = ?`, show).uid;
  const lore = createWikiNote({ title: "Starfall world guide", kind: "lore", verification: "external", tags: ["starfall", "world"], subject: { subject: "franchise", id: fr }, body: `# The archipelago\nThe **Lantern Guild** keeps the lights; the [[lore:${navy}|Tidewatch Navy]] keeps the peace.\n\n## Places\n- [[lore:${isle}|Lantern Isle]]\n- [[lore:${market}|Cinder Market]]\n- [[lore:${tower}|The Velvet Tower]]\n\nAll names are fictional demo data.` });
  tick();
  const theory = createWikiNote({ title: "Theory: Iris was Tidewatch", kind: "theory", verification: "theory", tags: ["starfall", "theory"], body: `I think [[character:${iris}|Captain Iris]] served in the navy before [[media:${showUid}]] begins. See [[wiki:${lore.slug}]].\n\n> Theory, not confirmed.` });
  tick();
  createWikiNote({ title: "My notes on Nova", kind: "note", verification: "personal", subject: { subject: "character", id: nova }, body: `Personal note: [[character:${nova}|Nova]] grows the most in the [[wiki:${lore.slug}|world guide]]'s Velvet Tower chapter.` });
  tick();
  createWikiNote({ title: "Skyward Saga predictions", kind: "theory", verification: "theory", revealMediaId: show, revealEpisodeId: eps[800].id, body: "Lady Quill is Nova's sister (fictional spoiler, withheld until episode 801)." });
  tick(60 * 24 * 20);
  const v2 = updateWikiNote({ id: theory.id, body: `${theory.body}\n\nUpdate: the Velvet Tower Arc hints at it again.`, expectUpdatedAt: theory.updatedAt });
  tick(60 * 24 * 10);
  updateWikiNote({ id: theory.id, body: `${v2.body}\n\nUpdate 2: episode 230 all but confirms it.`, expectUpdatedAt: v2.updatedAt });
  updateWikiNote({ id: lore.id, body: `${lore.body}\n\n## Timeline\nThe Lantern Guild was founded before the Tidewatch Navy (fictional).`, expectUpdatedAt: lore.updatedAt });
  Object.assign(ids, { theory: theory.id, lore: lore.id });

  // ---------- Games ----------
  at("2026-02-01T18:00:00Z");
  const ember = mediaByTitle(db, "Ember Tide");
  const hollowlight = createMedia({ type: "game", metadata: { title: "Hollowlight", year: 2025, genres: ["Action RPG"], overview: "A fictional dark-fantasy game (demo)." }, review: { status: "completed", rating: 4.5 } }).id;
  const run = startRun(hollowlight, { startedOn: "2026-02-01" });
  updateRun(run.id, { percent: 86, outcome: "finished", finishedOn: "2026-04-11" });
  games.setTemplate(hollowlight, "rpg");
  games.setRunDetail(run.id, { difficulty: "Hard", mode: "main", mainStatus: "finished", optionalPercent: 60, achievementsDone: 31, achievementsTotal: 48, ending: "The Lamp Rekindled", platform: "PC" });
  for (const [d, min] of [["2026-02-01", 140], ["2026-02-08", 185], ["2026-03-01", 120], ["2026-04-11", 210]] as const) logSession(hollowlight, { runId: run.id, startedAt: `${d}T19:00:00.000Z`, durationMin: min });
  const items = games.addItems(hollowlight, [
    { kind: "quest", title: "The Drowned Chapel" }, { kind: "quest", title: "Ashes for the Ferryman" }, { kind: "quest", title: "A Lamp for Every Window", optional: true },
    { kind: "boss", title: "The Bell Warden" }, { kind: "boss", title: "Mother of Moths" }, { kind: "boss", title: "The Hollow Regent", spoiler: true },
    { kind: "ending", title: "The Lamp Rekindled" }, { kind: "ending", title: "Eternal Dusk", spoiler: true },
    { kind: "achievement", title: "No Light Needed" }, { kind: "achievement", title: "Moth Collector" },
    { kind: "dlc", title: "The Salt Crypts", optional: true },
  ]);
  const item = (t: string) => items.find((i) => i.title === t)!.id;
  for (const t of ["The Drowned Chapel", "Ashes for the Ferryman", "The Bell Warden", "Mother of Moths", "The Hollow Regent", "The Lamp Rekindled", "No Light Needed"]) games.updateItem(item(t), { state: "done" });
  games.rateItem(item("The Bell Warden"), 3.5);
  games.rateItem(item("Mother of Moths"), 5, true);
  games.rateItem(item("The Hollow Regent"), 4.5);
  games.rateItem(item("The Lamp Rekindled"), 4.5);
  createMoment({ mediaId: hollowlight, title: "Mother of Moths, phase two", kind: "boss", gameItemId: item("Mother of Moths"), rating: 5, spoiler: "none" });
  if (ember) {
    const er = q<{ id: number } | undefined>(db, `SELECT id FROM run WHERE media_id = ? ORDER BY id LIMIT 1`, ember);
    games.setTemplate(ember, "rpg");
    if (er) games.setRunDetail(er.id, { difficulty: "Normal", mode: "story", mainStatus: "in_progress", achievementsDone: 12, achievementsTotal: 40, platform: "PC" });
    const ei = games.addItems(ember, [{ kind: "boss", title: "The Drowned Gatekeeper" }, { kind: "boss", title: "Ashen Court Judge" }, { kind: "quest", title: "Find the lighthouse key" }, { kind: "ending", title: "Unknown ending (not reached)" }]);
    const gate = ei.find((i) => i.title === "The Drowned Gatekeeper")!.id; // addItems returns every item of the game
    games.updateItem(gate, { state: "done" });
    games.rateItem(gate, 4);
  }
  // A visual novel (a game subtype) with routes and endings.
  const vn = createMedia({ type: "game", metadata: { title: "Letters Under Moonglass", year: 2024, genres: ["Visual novel"], overview: "A fictional visual novel (demo)." }, review: { status: "watching" } }).id;
  reading.setSubtype(vn, "visual_novel");
  const vnRun = startRun(vn, { startedOn: "2026-11-02" });
  games.setRunDetail(vnRun.id, { mainStatus: "in_progress" });
  const vi2 = games.addItems(vn, [{ kind: "route", title: "Route: The Archivist" }, { kind: "route", title: "Route: The Night Ferry" }, { kind: "ending", title: "Good ending: Letters Home" }, { kind: "ending", title: "True ending", spoiler: true }]);
  for (const t of ["Route: The Archivist", "Good ending: Letters Home"]) games.updateItem(vi2.find((i) => i.title === t)!.id, { state: "done" });
  logSession(vn, { runId: vnRun.id, startedAt: "2026-11-02T21:00:00.000Z", durationMin: 95 });
  Object.assign(ids, { hollowlight, vn });

  // ---------- Reading subtypes ----------
  at("2026-05-10T08:00:00Z");
  const audio = createMedia({ type: "book", metadata: { title: "The Orchard Keeper's Voice", year: 2023, genres: ["Literary"], overview: "A fictional audiobook (demo)." }, review: { status: "watching" } }).id;
  reading.setSubtype(audio, "audiobook");
  addEdition(audio, { label: "Audiobook (unabridged)", format: "audiobook", durationMin: 640 });
  for (const [d, min] of [["2026-05-10", 45], ["2026-05-12", 60], ["2026-06-02", 38]] as const) logSession(audio, { startedAt: `${d}T08:00:00.000Z`, durationMin: min, listen: true });
  const webtoon = createMedia({ type: "manga", metadata: { title: "Rooftop Signal", year: 2021, genres: ["Romance", "Comedy"], overview: "A fictional webtoon (demo)." }, review: { status: "watching", rating: 4 } }).id;
  reading.setSubtype(webtoon, "webtoon");
  addRange(webtoon, "chapter", 1, 120);
  markUnits(unitsFor(webtoon).slice(0, 74).map((u) => u.id), { state: "read" });
  const salt = mediaByTitle(db, "The Salt Cartographer");
  if (salt) reading.setSubtype(salt, "novel");
  Object.assign(ids, { audio, webtoon });

  // ---------- Collection Room ----------
  at("2026-07-15T12:00:00Z");
  const bd = addEdition(comet, { label: "4K Blu-ray steelbook", format: "physical" });
  coll.addOwned(comet, { editionId: bd.id, priceCents: 2999, currency: "EUR", condition: "new", shelf: "Living room", collector: true, acquiredOn: "2026-07-15" });
  const box = addEdition(show, { label: "Season 1–2 Blu-ray box", format: "physical" });
  coll.addOwned(show, { editionId: box.id, priceCents: 8900, currency: "USD", condition: "very_good", shelf: "Anime shelf", acquiredOn: "2026-04-02" });
  const vol = addEdition(manga, { label: "Volumes 1–12 (paperback)", format: "paperback" });
  coll.addOwned(manga, { editionId: vol.id, priceCents: 9600, currency: "EUR", condition: "good", shelf: "Manga shelf" });
  coll.addOwned(hollowlight, { platform: "Digital store (fictional)", priceCents: 3999, currency: "USD", acquiredOn: "2026-02-01" });
  coll.addOwned(orchard, { platform: "Digital store (fictional)" }); // no price recorded: never valued
  coll.addOwned(s2, { wishlist: true, note: "Collector's edition when it ships (fictional)." });

  // ---------- Challenges ----------
  at("2026-01-02T09:00:00Z");
  const canonList = createList({ name: "Starfall side stories", mediaIds: [ova, movie, novel] });
  const done = ch.createChallenge({ kind: "kind_count", title: "Six films in the first half of 2026", mediaType: "movie", target: 2, startsOn: "2026-01-01", endsOn: "2026-06-30", note: "Fictional demo challenge." });
  ch.setChallengeState(done.id, { completed: true });
  const arch = ch.createChallenge({ kind: "collection", title: "Every Starfall side story", listId: canonList, everything: true });
  ch.setChallengeState(arch.id, { archived: true });
  at("2026-12-01T09:00:00Z");
  const active = ch.createChallenge({ kind: "franchise", title: "The whole Starfall Universe", franchiseId: fr, everything: true, note: "Active, with a reminder." });
  ch.setReminder(active.id, true);
  ch.createChallenge({ kind: "kind_count", title: "Three games this winter", mediaType: "game", target: 3, startsOn: "2026-12-01", endsOn: "2027-02-28" });

  // ---------- Home layout ----------
  setHomeLayout({ order: ["capture", "continue", "releases", "tonight", "goals", "recent", "foryou", "briefing", "together", "pulse"], hidden: ["pulse"] });

  // ---------- Metadata review: titles with a gap and a character without a first appearance ----------
  createMedia({ type: "anime", metadata: { title: "Starfall Tides Season 2 (duplicate entry)", year: 2027 } });
  addCharacter({ name: "Unnamed deckhand (fictional)", mediaId: ova, role: "supporting" });
}

async function seedCurrent(db: DB) {
  const show = ids.show;
  const eps = getMediaDetail(show)!.segments.flatMap((s) => s.episodes);
  // ---------- Offline sync receipts (Quick Capture replayed from a device) ----------
  const stamp = new Date().toISOString();
  applyBatch([
    { opId: "demo-op-000001", deviceId: "demo-phone", action: "capture.nextEpisode", args: { mediaId: show }, createdAt: stamp },
    { opId: "demo-op-000002", deviceId: "demo-phone", action: "capture.note", args: { mediaId: show, text: "Episode 237: the storm music is new (offline note, fictional)." }, createdAt: stamp },
    { opId: "demo-op-000003", deviceId: "demo-tablet", action: "capture.rate", args: { mediaId: ids.courier, rating: 4, baseRating: 3.5 }, createdAt: stamp },
    // Queued offline for an episode already marked on another device: an explicit conflict, nothing overwritten.
    { opId: "demo-op-000004", deviceId: "demo-tablet", action: "capture.nextEpisode", args: { mediaId: show, episodeId: eps[10].id }, createdAt: stamp },
  ], (a, args) => runAction(a, args), db);
  applyBatch([{ opId: "demo-op-000001", deviceId: "demo-phone", action: "capture.nextEpisode", args: { mediaId: show }, createdAt: stamp }], (a, args) => runAction(a, args), db); // replay: duplicate

  // ---------- Imports: one applied batch, and dry runs with conflicts awaiting review ----------
  const applied = previewImport("letterboxd", fixture("letterboxd-diary.csv"), { fileName: "letterboxd-diary.csv", label: "Fictional fixture: Letterboxd diary" }, db);
  applyImport(applied.batchId, [], db);
  createMedia({ type: "anime", metadata: { title: "Starlit Vanguard", year: 2024 }, review: { status: "completed", rating: 3 } });
  createMedia({ type: "game", metadata: { title: "Lanternfall Chronicles" }, review: { status: "completed", rating: 4.5, body: "My own words (fictional)." } });
  const p1 = previewImport("anilist", fixture("anilist.json"), { fileName: "anilist.json", label: "Fictional fixture: AniList export" }, db);
  previewImport("steam", fixture("steam-owned-games.json"), { fileName: "steam-owned-games.json", label: "Fictional fixture: Steam library" }, db);
  if (!batchPage(p1.batchId, { filter: "conflicts" }, db).items.length) throw new Error("Expected the AniList dry run to show a conflict.");

  // ---------- Connected apps (provisional bridge; tokens are shown once and never stored) ----------
  const ash = createConnection({ app: "ash_hq", label: "Ash HQ (mock counterpart, provisional)" }, db);
  for (const s of ["entertainment.memories.read", "entertainment.stats.read", "entertainment.activity.read", "life.leisure_windows.read", "life.vacations.read"]) setScope(ash.connection.id, s, true, db);
  const am = new MockCounterpart("ash_hq", ash.token);
  await handleEvents(am.eventsRequest([
    am.event("leisure_window", "ash-lw-demo-1", { weekday: 5, start: "19:30", end: "22:30", tz: "UTC", note: "Fictional: Friday evening" }),
    am.event("vacation", "ash-vac-demo-1", { from: "2027-07-01", to: "2027-07-14", label: "Fictional summer break" }),
  ]), db);
  const shq = createConnection({ app: "specular_hq", label: "Specular HQ (mock counterpart, provisional)" }, db);
  for (const s of ["entertainment.releases.read", "business.research_priorities.read"]) setScope(shq.connection.id, s, true, db);
  const sm = new MockCounterpart("specular_hq", shq.token);
  await handleEvents(sm.eventsRequest([sm.event("research_priority", "shq-rp-demo-1", { topic: "Starfall Universe", priority: "high", note: "Synthetic research topic" })]), db);

  // ---------- Recently deleted (exact, restorable) ----------
  const gone = createMoment({ mediaId: show, title: "Duplicate moment (deleted demo)", spoiler: "none" }, db);
  deleteMoment(gone.id, db);
  const note = createWikiNote({ title: "Scratch note (deleted demo)", body: "Deleted on purpose for the demo." }, db);
  deleteWikiNote(note.id, db);
  const junk = games.addItems(ids.hollowlight, [{ kind: "collectible", title: "Moth wing #13 (deleted demo)" }], db);
  games.deleteItem(junk.find((i) => i.title === "Moth wing #13 (deleted demo)")!.id, db);
}

function smoke(db: DB) {
  const v = (db.prepare(`SELECT MAX(version) v FROM schema_version`).get() as { v: number }).v;
  if (v !== 33) throw new Error(`Expected schema v33, got v${v}.`);
  const checks = checkDatabase(db);
  if (!checks.ok) throw new Error(`Database check failed: ${JSON.stringify(checks)}`);
  const inv = buildInventory(db);
  if (!inv.summary) throw new Error("Inventory fingerprint did not build.");
  const counts = ["story_part", "moment", "memory", "wiki_note", "wiki_revision", "award_ceremony", "hall_of_fame", "game_item", "media_access", "goal", "sync_receipt", "import_batch", "bridge_connection", "undo_entry", "lore_entity"]
    .map((t) => { try { return `${t}=${(db.prepare(`SELECT COUNT(*) n FROM ${t}`).get() as { n: number }).n}`; } catch { return `${t}=?`; } });
  process.stdout.write(`Sprint 04 demo DB ready: schema v${v}, ${counts.join(" ")}\n`);
}
