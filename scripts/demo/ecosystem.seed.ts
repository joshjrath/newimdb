/**
 * FICTIONAL demo data for local previews, e2e and screenshots. Never for a real library.
 *
 *   SEED_DB=/path/to/scratch/watch.db SEED_CONFIRM_FICTIONAL=1 npx vitest run -c vitest.seed.config.ts
 *
 * Refuses unless both are set, the file already exists outside the app's data folder, and the
 * database holds no more than 40 titles (a demo copy, not a library).
 */
import fs from "node:fs";
import path from "node:path";
import { it } from "vitest";
import { openDatabase, setDbForTests, getDb } from "@/lib/db";
import { createMedia, getMediaDetail, setAssessment } from "@/lib/repo/media";
import { addEdition, addAccess, setDetail, setCreators } from "@/lib/repo/eco/works";
import { startRun, updateRun } from "@/lib/repo/eco/runs";
import { logSession } from "@/lib/repo/eco/sessions";
import { addMilestones, updateMilestone } from "@/lib/repo/eco/milestones";
import { addRange, addUnits, markUnits, unitsFor, setCollectedIssues } from "@/lib/repo/eco/units";
import { setScores, addCharacter, updateCharacter } from "@/lib/repo/eco/ratings";
import { addRelation, createFranchise, setOrder } from "@/lib/repo/eco/franchises";
import { createSubjectBoard, setSubjectEntries } from "@/lib/repo/eco/subjectBoards";
import { enqueue } from "@/lib/repo/eco/queue";
import { createPlan, addRelease } from "@/lib/repo/eco/plans";
import { createSpace, markSharedEpisodes, setSpaceItem, setSharedRating } from "@/lib/repo/eco/spaces";
import { saveService } from "@/lib/repo/eco/services";
import { setGoal, saveFilter } from "@/lib/repo/eco/prefs";
import { createSmartList } from "@/lib/repo/lists";

const file = process.env.SEED_DB ?? "";
it("seeds fictional ecosystem demo data", () => {
  if (!file || process.env.SEED_CONFIRM_FICTIONAL !== "1") throw new Error("Set SEED_DB and SEED_CONFIRM_FICTIONAL=1.");
  if (!fs.existsSync(file)) throw new Error("SEED_DB must be an existing scratch copy.");
  if (path.resolve(file).startsWith(path.resolve("data"))) throw new Error("Refusing to seed inside the app's data folder.");
  process.env.DATA_DIR = path.dirname(file);
  const db = openDatabase(file);
  setDbForTests(db);
  const n = (db.prepare(`SELECT COUNT(*) n FROM media`).get() as { n: number }).n;
  if (n > 40) throw new Error(`This database has ${n} titles: it looks like a real library. Refusing.`);
  if (db.prepare(`SELECT 1 FROM media WHERE title = 'Ember Tide'`).get()) return; // already seeded

  const day = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();
  const date = (d: number) => day(d).slice(0, 10);
  const mk = (type: "game" | "book" | "manga" | "comic", title: string, year: number, genres: string[], review: Record<string, unknown> = {}) =>
    createMedia({ type, metadata: { title, year, genres, overview: `A fictional ${type} for the demo library.` }, review: { visibility: "private", ...review } as never });

  // Games
  const ember = mk("game", "Ember Tide", 2024, ["Action RPG"], { status: "watching" });
  setDetail(ember.id, { multiplayer: false, completionLabel: null });
  setCreators(ember.id, [{ name: "Lantern Forge", role: "developer" }]);
  const pc = saveService({ name: "PlayVault", category: "gaming", costCents: 1499, currency: "USD", billing: "monthly", renewsOn: date(-9) });
  saveService({ name: "StreamBox", category: "streaming", costCents: 1099, currency: "USD", billing: "monthly", renewsOn: date(-21) });
  saveService({ name: "PageTurn", category: "reading", costCents: 999, currency: "USD", billing: "monthly", status: "trial", renewsOn: date(-4) });
  addAccess(ember.id, { access: "subscription", serviceId: pc.id, platform: "PC" });
  const r1 = startRun(ember.id, { startedOn: date(20) });
  updateRun(r1.id, { percent: 62 });
  for (const [ago, min] of [[18, 95], [12, 140], [6, 75], [1, 110]]) logSession(ember.id, { startedAt: day(ago), durationMin: min, note: "" });
  const ms = addMilestones(ember.id, [{ kind: "milestone", title: "The Drowned Gate" }, { kind: "milestone", title: "Ashen Court" }, { kind: "milestone", title: "The Last Lighthouse", spoiler: true }, { kind: "dlc", title: "Tides of Glass" }, { kind: "achievement", title: "No-damage boss" }]);
  updateMilestone(ms[0].id, { done: true });
  updateMilestone(ms[1].id, { done: true });
  setScores(ember.id, [{ criterion: "gameplay", score: 4.5 }, { criterion: "story", score: 4 }, { criterion: "sound", score: 5 }]);
  addRelease(ember.id, { kind: "dlc", title: "Tides of Glass", date: "2027-Q2", precision: "quarter" });

  const signal = mk("game", "Signal Garden", 2022, ["Puzzle"], { status: "completed", rating: 4.5 });
  const rs = startRun(signal.id, { startedOn: date(200) });
  updateRun(rs.id, { outcome: "full", finishedOn: date(150), percent: 100 });
  addEdition(signal.id, { label: "Switch cartridge", format: "physical", platform: "Switch" });
  addAccess(signal.id, { access: "owned", platform: "Switch" });
  const orbit = mk("game", "Orbit Kitchen", 2025, ["Co-op", "Party"], { status: "plan" });
  setDetail(orbit.id, { multiplayer: true, coop: true });

  // Books
  const salt = mk("book", "The Salt Cartographer", 2018, ["Fantasy"], { status: "watching" });
  setCreators(salt.id, [{ name: "R. Example", role: "author" }]);
  const pb = addEdition(salt.id, { label: "Paperback", format: "paperback", pageCount: 412 });
  addEdition(salt.id, { label: "Audiobook", format: "audiobook", durationMin: 780 });
  const br = startRun(salt.id, { editionId: pb.id, startedOn: date(14) });
  logSession(salt.id, { runId: br.id, startedAt: day(10), durationMin: 50, fromPos: 0, toPos: 64, unit: "page" });
  logSession(salt.id, { runId: br.id, startedAt: day(3), durationMin: 65, fromPos: 64, toPos: 151, unit: "page" });
  const quiet = mk("book", "Quiet Engines", 2021, ["Science fiction"], { status: "completed", rating: 4 });
  const qr = startRun(quiet.id, { startedOn: date(90) });
  updateRun(qr.id, { outcome: "finished", finishedOn: date(60) });
  mk("book", "Letters to a Lighthouse", 2015, ["Literary"], { status: "plan" });

  // Manga
  const blue = mk("manga", "Blue Lantern Alley", 2016, ["Drama", "Mystery"], { status: "watching" });
  setDetail(blue.id, { totalChapters: 48, totalVolumes: 5, publicationStatus: "finished" });
  addRange(blue.id, "chapter", 1, 48);
  addRange(blue.id, "volume", 1, 5);
  const ch = unitsFor(blue.id).filter((u) => u.kind === "chapter");
  markUnits(ch.slice(0, 29).map((c) => c.id), { state: "read" });
  markUnits([ch[3].id], { rating: 5 });
  markUnits([ch[11].id], { rating: 4.5 });
  markUnits(unitsFor(blue.id).filter((u) => u.kind === "volume").slice(0, 2).map((v) => v.id), { state: "read" });
  const mira = addCharacter({ name: "Mira Vale", mediaId: blue.id, role: "protagonist", firstAppearance: "Chapter 1", firstSort: 1 });
  updateCharacter(mira.id, { rating: 5, favorite: true });
  addCharacter({ name: "The Lamplighter", mediaId: blue.id, role: "antagonist", firstAppearance: "Chapter 40", firstSort: 40 });
  const kite = mk("manga", "Kite Runners of Oda", 2020, ["Adventure"], { status: "plan" });
  setDetail(kite.id, { publicationStatus: "ongoing" });
  addRange(kite.id, "chapter", 1, 12);
  addUnits(kite.id, [{ kind: "chapter", number: "12.5", title: "Extra", orderCertain: false }]);

  // Comics
  const night = mk("comic", "Nightjar", 2014, ["Superhero"], { status: "watching" });
  addUnits(night.id, [1, 2, 3, 4, 5, 6].map((i) => ({ kind: "issue" as const, number: String(i) })));
  addUnits(night.id, [1, 2].map((i) => ({ kind: "issue" as const, number: String(i), continuity: "2019 relaunch" })));
  addUnits(night.id, [{ kind: "collected", number: "Vol. 1", title: "Feathers" }]);
  const nu = unitsFor(night.id);
  setCollectedIssues(nu.find((u) => u.kind === "collected")!.id, nu.filter((u) => u.kind === "issue" && !u.continuity).slice(0, 4).map((u) => u.id));
  markUnits(nu.filter((u) => u.kind === "issue" && !u.continuity).slice(0, 3).map((u) => u.id), { state: "read" });
  const anthology = mk("comic", "Harbor Tales", 2011, ["Anthology"], { status: "completed", rating: 3.5 });

  // Cross-format relations and a franchise (related, never merged)
  const film = createMedia({ type: "movie", metadata: { title: "The Salt Cartographer (film)", year: 2026, runtimeMin: 128, genres: ["Fantasy"] }, review: { status: "plan" } });
  addRelation(salt.id, film.id, "adaptation");
  const fr = createFranchise({ name: "Salt Cartographer universe", kind: "universe", mediaIds: [salt.id, film.id] });
  setOrder(fr.id, [salt.id, film.id]);
  const board = createSubjectBoard("Favourite characters", "character");
  setSubjectEntries(board, [{ entityId: mira.id, tier: "S" }]);

  // Queue, plans, releases
  enqueue(night.id, "up_next");
  enqueue(film.id, "high");
  enqueue(orbit.id, "normal");
  enqueue(kite.id, "someday");
  createPlan({ mediaId: orbit.id, startsOn: date(-3), startTime: "20:00", kind: "together" });
  createPlan({ mediaId: film.id, startsOn: date(-10), kind: "cinema" });
  addRelease(film.id, { kind: "cinema", date: date(-12), precision: "day" });
  addRelease(kite.id, { kind: "volume", title: "Volume 3", date: date(-40).slice(0, 7), precision: "month" });

  // Together, with a screen title from the demo baseline if there is one
  const show = db.prepare(`SELECT id FROM media WHERE type IN ('tv', 'anime') ORDER BY id LIMIT 1`).get() as { id: number } | undefined;
  const sp = createSpace({ name: "Couch crew", members: ["Sam"], color: "#f5a524" });
  setSpaceItem(sp.id, orbit.id, "watchlist");
  setSpaceItem(sp.id, blue.id, "active");
  if (show) {
    setSpaceItem(sp.id, show.id, "active");
    const eps = getMediaDetail(show.id)!.segments.flatMap((s) => s.episodes).slice(0, 2);
    if (eps.length) markSharedEpisodes(sp.id, eps.map((e) => e.id), true);
    setSharedRating(sp.id, show.id, 4);
  }
  setGoal({ metric: "books", period: "year", periodKey: String(new Date().getFullYear()), target: 12 });
  setGoal({ metric: "minutes_played", period: "month", periodKey: new Date().toISOString().slice(0, 7), target: 900 });
  saveFilter({ name: "Reading now", query: "kinds=book,manga,comic&status=watching" });
  createSmartList({ name: "Great games", rules: { types: ["game"], minRating: 4 } });
  void anthology;
  void setAssessment;
  getDb().close();
});
