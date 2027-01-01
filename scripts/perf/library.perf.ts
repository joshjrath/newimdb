/**
 * Large-library performance measurements. Run against a COPY of the synthetic library:
 *
 *   PERF_DB=/scratch/large-copy/watch.db PERF_OUT=/scratch/perf.json npx vitest run -c vitest.perf.config.ts
 *
 * Refuses paths inside the app's data folder. Each measurement runs several times; the median is
 * reported with the slowest run. Optional areas (assistant, recommendations, arena…) are measured
 * only when their modules export the function.
 */
import fs from "node:fs";
import path from "node:path";
import { it } from "vitest";
import { openDatabase, setDbForTests, type DB } from "@/lib/db";

const file = process.env.PERF_DB ?? "";
type Row = { name: string; coldMs?: number; medianMs: number; maxMs: number; runs: number; note?: string };

function time(name: string, fn: () => unknown, runs = 5, note?: string): Row {
  const t: number[] = [];
  const c0 = performance.now();
  fn(); // first (cold) call: caches empty
  const coldMs = Math.round((performance.now() - c0) * 10) / 10;
  for (let i = 0; i < runs; i++) {
    const s = performance.now();
    fn();
    t.push(performance.now() - s);
  }
  t.sort((a, b) => a - b);
  return { name, coldMs, medianMs: Math.round(t[Math.floor(t.length / 2)] * 10) / 10, maxMs: Math.round(t[t.length - 1] * 10) / 10, runs, note };
}

it("measures the large library", async () => {
  if (!file) return;
  if (path.resolve(file).startsWith(path.resolve("data"))) throw new Error("Refusing to measure inside the app's data folder.");
  process.env.DATA_DIR = path.dirname(file);
  const s0 = performance.now();
  const db: DB = openDatabase(file);
  const openMs = Math.round(performance.now() - s0);
  setDbForTests(db);
  const rows: Row[] = [{ name: "open + migrate (incl. verified snapshot if needed)", medianMs: openMs, maxMs: openMs, runs: 1 }];
  const titles = (db.prepare(`SELECT COUNT(*) n FROM media`).get() as { n: number }).n;

  const { ledger } = await import("@/lib/analytics/ledger");
  const { summarize } = await import("@/lib/analytics/facts");
  const { periodSummary } = await import("@/lib/repo/periods");
  const { getStats, getInsights } = await import("@/lib/repo/stats");
  const { kindInsights } = await import("@/lib/repo/eco/insights");
  const { homeData } = await import("@/lib/repo/home");
  const { listMedia } = await import("@/lib/repo/media");
  const { diary } = await import("@/lib/repo/eco/diary");
  const { listGoals } = await import("@/lib/repo/eco/prefs");
  const { getRankings } = await import("@/lib/repo/rankings");
  const { listQueue } = await import("@/lib/repo/eco/queue");
  const { exportAll } = await import("@/lib/repo/backup");
  const { buildInventory } = await import("@/lib/backup/inventory");
  const { progressFor } = await import("@/lib/spoiler/shield");

  // Cold: a write bumps SQLite's change counter, so every run rebuilds the ledger from scratch.
  const bump = db.prepare(`UPDATE app_setting SET updated_at = updated_at WHERE key = '__perf__'`);
  db.prepare(`INSERT OR IGNORE INTO app_setting (key, value, updated_at) VALUES ('__perf__', '0', 'x')`).run();
  rows.push(time("analytics ledger, rebuilt (after a write)", () => { bump.run(); return ledger(db); }));
  rows.push(time("analytics ledger, cached (no writes since)", () => ledger(db)));
  rows.push(time("analytics summarize (lifetime)", () => summarize(ledger(db))));
  rows.push(time("Insights: period summary (90d)", () => periodSummary("90d", db)));
  rows.push(time("Insights: lifetime stats", () => getStats(db)));
  rows.push(time("Insights: heatmap/streaks", () => getInsights(db)));
  rows.push(time("Insights: per-format", () => kindInsights("2026-01-01", "2026-12-31", db)));
  rows.push(time("Home", () => homeData(db)));
  rows.push(time("Library: all, first page", () => listMedia({}, db)));
  rows.push(time("Library: filter anime watching", () => listMedia({ type: "anime", status: "watching" }, db)));
  rows.push(time("Library: search 'amber'", () => listMedia({ q: "amber" }, db)));
  rows.push(time("Diary: one year", () => diary({ from: "2026-01-01", to: "2026-12-31", limit: 5000 }, db)));
  rows.push(time("Goals", () => listGoals(db)));
  rows.push(time("Rankings: movies", () => getRankings("movie", db)));
  rows.push(time("Queue", () => listQueue(null, db)));
  const all = (db.prepare(`SELECT id FROM media`).all() as { id: number }[]).map((r) => r.id);
  rows.push(time("Spoiler shield: progress for every title", () => progressFor(all, db), 3));
  rows.push(time("Backup: JSON export", () => exportAll(db), 3));
  rows.push(time("Inventory fingerprint", () => buildInventory(db), 3));

  // Sprint 03 areas, when present.
  const optional: [string, string, string, (m: Record<string, (...a: unknown[]) => unknown>) => unknown][] = [
    ["Recommendations: for-you", "@/lib/intel/recs", "recommend", (m) => m.recommend("for-you", { limit: 24 }, db)],
    ["DNA profile", "@/lib/intel/dna", "tasteProfile", (m) => m.tasteProfile(db)],
    ["Arena leaderboard (movies)", "@/lib/intel/arena", "leaderboard", (m) => m.leaderboard("media", "kind:movie", db)],
    ["Planner: tonight", "@/lib/intel/planner", "plan", (m) => m.plan("tonight", { budgetMin: 150 }, db)],
    ["Services insight", "@/lib/intel/services", "servicesInsight", (m) => m.servicesInsight(db)],
    ["Wrapped: 2026", "@/lib/intel/wrapped", "wrapped", (m) => m.wrapped({ kind: "year", year: 2026 }, db)],
  ];
  for (const [name, mod, fn, call] of optional) {
    try {
      const m = (await import(/* @vite-ignore */ mod)) as Record<string, (...a: unknown[]) => unknown>;
      if (typeof m[fn] === "function") rows.push(time(name, () => call(m), 3));
    } catch (e) {
      rows.push({ name, medianMs: -1, maxMs: -1, runs: 0, note: `not measured: ${(e as Error).message.slice(0, 80)}` });
    }
  }
  // Sprint 04 areas.
  const longAnime = (db.prepare(`SELECT s.media_id id, COUNT(*) n FROM episode e JOIN segment s ON s.id = e.segment_id GROUP BY s.media_id ORDER BY n DESC LIMIT 1`).get() as { id: number; n: number } | undefined) ?? { id: 0, n: 0 };
  const bigFranchise = (db.prepare(`SELECT franchise_id id FROM franchise_member GROUP BY franchise_id ORDER BY COUNT(*) DESC LIMIT 1`).get() as { id: number } | undefined)?.id ?? 0;
  const ceremony = (db.prepare(`SELECT id FROM award_ceremony ORDER BY id LIMIT 1`).get() as { id: number } | undefined)?.id ?? 0;
  const s4: [string, string, (m: Record<string, (...a: unknown[]) => unknown>) => unknown][] = [
    ["Search 2.0: 'amber' (all kinds)", "@/lib/s4/search", (m) => m.search("amber", { limit: 30 }, db)],
    ["Search 2.0: 'the' (common word)", "@/lib/s4/search", (m) => m.search("the", { limit: 30 }, db)],
    [`Anime: episode page 1 of the longest title (${longAnime.n} episodes)`, "@/lib/s4/anime/episodes", (m) => m.episodePage({ mediaId: longAnime.id, page: 1, pageSize: 100 }, db)],
    ["Anime: episode page 10 of the longest title", "@/lib/s4/anime/episodes", (m) => m.episodePage({ mediaId: longAnime.id, page: 10, pageSize: 100 }, db)],
    ["Anime: seasonal browse (2024)", "@/lib/s4/anime/season", (m) => m.seasonBrowse({ year: 2024 }, db)],
    ["Universe Explorer: largest franchise", "@/lib/s4/anime/universe", (m) => m.universeView(bigFranchise, db)],
    ["Characters: first page (20,000 characters)", "@/lib/s4/depth/characters", (m) => m.listCharacterItems({}, db)],
    ["Characters: search 'a'", "@/lib/s4/depth/characters", (m) => m.listCharacterItems({ q: "a" }, db)],
    ["Lore: all", "@/lib/s4/depth/lore", (m) => m.listLore({}, db)],
    ["Awards: ceremony view", "@/lib/s4/depth/awards", (m) => m.ceremonyView(ceremony, db)],
    ["Moments: first page (5,000)", "@/lib/s4/memory/moments", (m) => m.listMoments({}, db)],
    ["Wiki: first page (3,000 notes)", "@/lib/s4/memory/wiki", (m) => m.listWikiNotes({}, db)],
    ["Memory Vault: first page (1,500)", "@/lib/s4/memory/memories", (m) => m.listMemories({}, db)],
    ["Metadata review queue", "@/lib/s4/memory/review", (m) => m.reviewQueue({ limit: 50 }, db)],
    ["Collection: first page", "@/lib/s4/track/collection", (m) => m.listCollection({}, db)],
    ["Collection: totals", "@/lib/s4/track/collection", (m) => m.collectionTotals(db)],
    ["Challenges", "@/lib/s4/track/challenges", (m) => m.listChallenges(db)],
    // Sprint 05
    ["Time Machine: this month", "@/lib/s5/history/timeline", (m) => m.timeline({ zoom: "month" }, db)],
    ["Time Machine: this year", "@/lib/s5/history/timeline", (m) => m.timeline({ zoom: "year" }, db)],
    ["Time Machine: lifetime", "@/lib/s5/history/timeline", (m) => m.timeline({ zoom: "lifetime" }, db)],
    ["Time Machine: taste evolution", "@/lib/s5/history/profile", (m) => m.tasteEvolution(db)],
    ["Time Machine: this time in past years", "@/lib/s5/history/profile", (m) => m.thisTimeInPastYears(db)],
    ["Rating intelligence: dashboard", "@/lib/s5/intel/ratings", (m) => m.ratingIntel(db)],
    ["Rating intelligence: audience comparison", "@/lib/s5/intel/audience", (m) => m.audienceView(db)],
    ["Franchise insights: largest franchise", "@/lib/s5/intel/franchise", (m) => m.franchiseInsights(bigFranchise, db)],
    ["Franchises to explore", "@/lib/s5/intel/franchise", (m) => m.franchisesToExplore(db)],
    ["Tournaments: list", "@/lib/s5/play/tournaments", (m) => m.listTournaments({}, db)],
    ["Drafts: list", "@/lib/s5/play/drafts", (m) => m.listDrafts({}, db)],
    ["Matchups: list", "@/lib/s5/play/matchups", (m) => m.listMatchups({}, db)],
    ["Journal: first page", "@/lib/s5/journal/entries", (m) => m.listJournalEntries({}, db)],
    ["Library health: full report", "@/lib/s5/health/checks", (m) => m.healthReport({}, db)],
    ["Connected apps: status", "@/lib/s4/bridge/status", (m) => m.bridgeStatus(db)],
    ["Home: memories & milestones", "@/lib/s5/ux/home", (m) => m.homeMemories(db)],
  ];
  for (const [name, mod, call] of s4) {
    try {
      const m = (await import(/* @vite-ignore */ mod)) as Record<string, (...a: unknown[]) => unknown>;
      rows.push(time(name, () => call(m), 3));
    } catch (e) {
      rows.push({ name, medianMs: -1, maxMs: -1, runs: 0, note: `not measured: ${(e as Error).message.slice(0, 80)}` });
    }
  }

  try {
    const mod = "@/lib/intel/assistant";
    const a = (await import(/* @vite-ignore */ mod)) as Record<string, (...a: unknown[]) => unknown>;
    const ask = a.ask ?? a.answer;
    if (typeof ask === "function") for (const q of ["what should I watch tonight?", "which anime am I closest to finishing?", "what did I watch but never rate?"]) rows.push(time(`Assistant: "${q}"`, () => ask(q, {}, db), 3));
  } catch {}

  const out = { generatedAt: new Date().toISOString(), titles, node: process.version, rows };
  console.table(rows);
  if (process.env.PERF_OUT) fs.writeFileSync(process.env.PERF_OUT, JSON.stringify(out, null, 2));
  db.close();
});
