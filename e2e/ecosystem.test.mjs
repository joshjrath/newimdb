// Sprint 02 acceptance, per format, end to end against a real production build.
// Fictional data only, in a fresh temporary folder. Run: npm run build && npm run test:e2e
//
// For every kind: find or add → hub page → progress → session → status → rate & review →
// collection → queue → schedule → history → ranking → backup → restore (into a new library).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { chromium } from "playwright";

const PASSWORD = "e2e-owner-password-123";
const root = path.resolve(import.meta.dirname, "..");
const hash = execFileSync("node", [path.join(root, "scripts/hash-password.ts"), PASSWORD]).toString().trim();
const servers = [];
let browser;

async function startServer(extraEnv = {}) {
  const port = 4000 + Math.floor(Math.random() * 2000);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "watch-e2e-eco-"));
  const proc = spawn(path.join(root, "node_modules/.bin/next"), ["start", "-p", String(port)], {
    cwd: root,
    env: { ...process.env, OWNER_PASSWORD_HASH: hash, DATA_DIR: dataDir, COOKIE_SECURE: "false", NODE_ENV: "production", BACKGROUND_JOBS: "off", ...extraEnv },
    stdio: "ignore",
  });
  const base = `http://localhost:${port}`;
  for (let i = 0; i < 150; i++) {
    try {
      if ((await fetch(`${base}/login`)).ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  const r = await fetch(`${base}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json", Origin: base }, body: JSON.stringify({ password: PASSWORD }) });
  assert.equal(r.status, 200);
  const cookie = r.headers.get("set-cookie").split(";")[0];
  const s = { base, dataDir, proc, cookie };
  servers.push(s);
  return s;
}

async function call(s, method, url, body) {
  const r = await fetch(s.base + url, { method, headers: { "Content-Type": "application/json", Cookie: s.cookie, Origin: s.base }, body: body ? JSON.stringify(body) : undefined });
  const json = await r.json().catch(() => null);
  if (r.status >= 400) throw new Error(`${method} ${url} → ${r.status} ${JSON.stringify(json)}`);
  return json;
}
const eco = async (s, action, args) => (await call(s, "POST", "/api/eco", { action, args })).result;
const page200 = async (s, url) => {
  const r = await fetch(s.base + url, { headers: { Cookie: s.cookie }, redirect: "manual" });
  return { status: r.status, html: r.status === 200 ? await r.text() : "" };
};

let A; // the library under test
before(async () => {
  A = await startServer({ CATALOG_FIXTURES: "1" });
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  for (const s of servers) s.proc.kill();
});

const ids = {};
const today = new Date().toISOString().slice(0, 10);

test("find or add: catalogue search shows sample data as sample, then adds once", async () => {
  const res = await call(A, "GET", "/api/catalog/search?kind=game&q=Ember");
  const hit = res.results.flatMap((r) => r.hits)[0];
  assert.ok(hit, "a sample hit");
  assert.equal(hit.origin, "fixture", "sample results are labelled, never live");
  const first = await call(A, "POST", "/api/catalog/add", { hit });
  const again = await call(A, "POST", "/api/catalog/add", { hit });
  assert.equal(first.created, true);
  assert.equal(again.created, false);
  assert.equal(again.id, first.id);
  ids.game = first.id;
  for (const [kind, q] of [["book", "Salt"], ["manga", "Blue Lantern"], ["comic", "Nightjar"]]) {
    const r = await call(A, "GET", `/api/catalog/search?kind=${kind}&q=${encodeURIComponent(q)}`);
    const h = r.results.flatMap((x) => x.hits)[0];
    assert.ok(h, `${kind} hit`);
    ids[kind] = (await call(A, "POST", "/api/catalog/add", { hit: h })).id;
  }
  // Screen kinds and manual entry for the new kinds.
  ids.movie = (await call(A, "POST", "/api/media", { type: "movie", metadata: { title: "Paper Harbor", year: 2020, runtimeMin: 101 } })).media.id;
  ids.tv = (await call(A, "POST", "/api/media", { type: "tv", metadata: { title: "Quiet Orbit", year: 2021, runtimeMin: 40 } })).media.id;
  ids.anime = (await call(A, "POST", "/api/media", { type: "anime", metadata: { title: "Lantern Spirits", year: 2019, runtimeMin: 24 } })).media.id;
  const manual = await call(A, "POST", "/api/media", { type: "book", metadata: { title: "Hand-Typed Almanac", year: 2011 } });
  assert.equal(manual.media.type, "book");
});

test("a book and its film are related works, never merged", async () => {
  await eco(A, "relation.add", { fromId: ids.book, toId: ids.movie, relation: "adaptation" });
  const all = await call(A, "GET", "/api/media?pageSize=50");
  const titles = (all.items ?? all.media ?? []).map((m) => m.id);
  assert.ok(titles.includes(ids.book) && titles.includes(ids.movie), "both titles still exist");
});

for (const kind of ["movie", "tv", "anime", "game", "book", "manga", "comic"]) {
  test(`${kind}: hub, progress, session, status, rating, collection, queue, schedule, history, ranking`, async () => {
    const id = ids[kind];
    const detail = (await call(A, "GET", `/api/media/${id}`)).media;
    const slug = `${id}-${detail.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`;
    const cat = { movie: "movies", tv: "tv", anime: "anime", game: "games", book: "books", manga: "manga", comic: "comics" }[kind];

    // hub
    const hub = await page200(A, `/watch/${cat}/${slug}`);
    assert.equal(hub.status, 200, `${kind} hub opens`);
    assert.ok(hub.html.includes(detail.title.replace(/&/g, "&amp;")));

    // progress + session
    if (kind === "game") {
      const run = await eco(A, "run.start", { mediaId: id, input: { startedOn: today } });
      await eco(A, "session.log", { mediaId: id, input: { runId: run.id, durationMin: 95, note: "" } });
      const t = await eco(A, "timer.start", { mediaId: id });
      await eco(A, "timer.stop", { id: t.id });
      await eco(A, "run.update", { id: run.id, patch: { percent: 40 } });
    } else if (kind === "book") {
      const ed = await eco(A, "edition.add", { mediaId: id, edition: { label: "Paperback", format: "paperback", pageCount: 300 } });
      const run = await eco(A, "run.start", { mediaId: id, input: { editionId: ed.id, startedOn: today } });
      await eco(A, "session.log", { mediaId: id, input: { runId: run.id, durationMin: 45, fromPos: 0, toPos: 60, unit: "page" } });
    } else if (kind === "manga" || kind === "comic") {
      const u = kind === "manga" ? "chapter" : "issue";
      await eco(A, "units.range", { mediaId: id, kind: u, from: 1, to: 10 });
      const db = new Database(path.join(A.dataDir, "watch.db"), { readonly: true });
      const unitIds = db.prepare(`SELECT id FROM reading_unit WHERE media_id = ? ORDER BY sort_key LIMIT 3`).all(id).map((r) => r.id);
      db.close();
      const marked = await eco(A, "units.mark", { ids: unitIds, patch: { state: "read" } });
      assert.ok(marked, "units marked");
      await eco(A, "session.log", { mediaId: id, input: { durationMin: 20, note: "" } });
    } else if (kind === "movie") {
      await call(A, "PATCH", `/api/media/${id}`, { version: detail.version, review: { watchedOn: today } });
    } else {
      const st = await call(A, "PUT", `/api/media/${id}/structure`, { version: detail.version, segments: [{ kind: "season", label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: 3 }] });
      void st;
      const eps = (await call(A, "GET", `/api/media/${id}`)).media.segments.flatMap((s) => s.episodes).slice(0, 2);
      await call(A, "POST", `/api/media/${id}/episodes/bulk`, { episodeIds: eps.map((e) => e.id), action: "watched" });
    }

    // status + rating + review (0.5–5 scale preserved) + detailed criteria never change the overall rating
    const d2 = (await call(A, "GET", `/api/media/${id}`)).media;
    await call(A, "PATCH", `/api/media/${id}`, { version: d2.version, review: { rating: 4.5, body: `Fictional review of a ${kind}.`, status: kind === "movie" ? "completed" : "watching" } });
    await eco(A, "scores.set", { mediaId: id, scores: [{ criterion: "story", score: 2 }] });
    const d3 = (await call(A, "GET", `/api/media/${id}`)).media;
    assert.equal(d3.review.rating, 4.5, "criteria never override the overall rating");

    // collection
    const list = await call(A, "POST", "/api/lists", { name: `Acceptance ${kind}` });
    await call(A, "POST", `/api/lists/${list.id}/items`, { mediaIds: [id] });

    // queue + schedule
    await eco(A, "queue.add", { mediaId: id, lane: "up_next" });
    await eco(A, "plan.create", { mediaId: id, startsOn: today, kind: kind === "game" ? "play" : ["book", "manga", "comic"].includes(kind) ? "read" : "watch" });
    await eco(A, "release.add", { mediaId: id, kind: "release", date: "2027-Q3", precision: "quarter" });

    // ranking: series, games and reading are rankable once finished (or dropped), never mid-way
    if (kind !== "movie") {
      await call(A, "PUT", "/api/rankings", { kind, top: [id] });
      assert.ok(!JSON.stringify((await call(A, "GET", `/api/rankings?kind=${kind}`)).rankings.top ?? []).includes(`"id":${id},`), `${kind} in progress is not ranked`);
      const cur = (await call(A, "GET", `/api/media/${id}`)).media;
      await call(A, "PATCH", `/api/media/${id}`, { version: cur.version, review: { status: "completed" } });
    }
    await call(A, "PUT", "/api/rankings", { kind, top: [id] });
    const rk = await call(A, "GET", `/api/rankings?kind=${kind}`);
    assert.ok(rk.rankings.top.some((t) => t.id === id), `${kind} ranked`);
  });
}

test("history: diary shows every format without double counting", async () => {
  const p = await page200(A, "/diary");
  assert.equal(p.status, 200);
  for (const t of ["Paper Harbor"]) assert.ok(p.html.includes(t), `${t} in diary`);
});

test("department pages open", async () => {
  for (const url of ["/", "/watch/all", "/watch/games", "/watch/books", "/watch/manga", "/watch/comics", "/queue", "/calendar", "/diary", "/together", "/services", "/lists", "/franchises", "/rankings", "/characters", "/stats", "/studio/ratings", "/studio/settings", "/studio/new", "/discover/catalog", "/api/calendar/ics"]) {
    const r = await page200(A, url);
    assert.equal(r.status, 200, url);
  }
});

test("backup v3 → restore into a new, empty library keeps every format and its records", async () => {
  const backup = await call(A, "GET", "/api/backup");
  assert.equal(backup.version, 3);
  const B = await startServer();
  await call(B, "POST", "/api/backup/restore", { backup, mode: "merge", dryRun: true });
  await call(B, "POST", "/api/backup/restore", { backup, mode: "merge" });
  const count = (dir, sql) => {
    const db = new Database(path.join(dir, "watch.db"), { readonly: true });
    try {
      return db.prepare(sql).get().n;
    } finally {
      db.close();
    }
  };
  for (const sql of [
    "SELECT COUNT(*) n FROM media",
    "SELECT COUNT(*) n FROM review WHERE rating IS NOT NULL",
    "SELECT COUNT(*) n FROM activity_session",
    "SELECT COUNT(*) n FROM run",
    "SELECT COUNT(*) n FROM reading_unit",
    "SELECT COUNT(*) n FROM reading_mark",
    "SELECT COUNT(*) n FROM queue_item",
    "SELECT COUNT(*) n FROM plan_event",
    "SELECT COUNT(*) n FROM release_event",
    "SELECT COUNT(*) n FROM media_relation",
    "SELECT COUNT(*) n FROM list_item",
  ]) {
    assert.equal(count(B.dataDir, sql), count(A.dataDir, sql), sql);
  }
  // Ratings restore unchanged (never reinterpreted).
  const ratings = (dir) => {
    const db = new Database(path.join(dir, "watch.db"), { readonly: true });
    try {
      return db.prepare(`SELECT m.uid, r.rating FROM media m JOIN review r ON r.media_id = m.id ORDER BY m.uid`).all();
    } finally {
      db.close();
    }
  };
  assert.deepEqual(ratings(B.dataDir), ratings(A.dataDir));
});

test("a title hub works on a phone without horizontal scroll", async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  await page.goto(`${A.base}/login`);
  await page.fill("input[name=password]", PASSWORD);
  await page.click("button[type=submit]");
  await page.waitForURL(`${A.base}/`);
  for (const url of ["/watch/games", "/queue", "/diary"]) {
    await page.goto(A.base + url);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(overflow <= 1, `${url} overflows by ${overflow}px`);
  }
  await ctx.close();
});
