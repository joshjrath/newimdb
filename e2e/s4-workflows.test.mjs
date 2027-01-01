// Sprint 04 cross-area workflows, end to end against a real production build: anime depth,
// imports that never change your ratings, memories shared with Ash HQ, franchise research
// suggestions for Specular HQ, offline Quick Capture conflicts, annual awards, and the new pages.
// Browser checks run in Chromium only (desktop, and iPhone-sized EMULATION at 390x844 — viewport,
// touch and user agent; this is not WebKit and not a physical device).
// ALL DATA IS FICTIONAL: every title, character, memory and note below is invented for this test
// and lives in a fresh temporary DATA_DIR that is deleted afterwards.
// Run: npm run build && node --test --test-concurrency=1 e2e/s4-workflows.test.mjs
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { chromium, devices } from "playwright";

const PASSWORD = "e2e-owner-password-123";
const root = path.resolve(import.meta.dirname, "..");
const hash = execFileSync("node", [path.join(root, "scripts/hash-password.ts"), PASSWORD]).toString().trim();
let S, browser;

async function startServer() {
  const port = 4000 + Math.floor(Math.random() * 2000);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "watch-e2e-s4wf-"));
  const proc = spawn(path.join(root, "node_modules/.bin/next"), ["start", "-p", String(port)], {
    cwd: root,
    env: { ...process.env, OWNER_PASSWORD_HASH: hash, DATA_DIR: dataDir, COOKIE_SECURE: "false", NODE_ENV: "production", BACKGROUND_JOBS: "off" },
    stdio: "ignore",
  });
  const base = `http://localhost:${port}`;
  for (let i = 0; i < 300; i++) {
    try {
      if ((await fetch(`${base}/login`)).ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  const r = await fetch(`${base}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json", Origin: base }, body: JSON.stringify({ password: PASSWORD }) });
  assert.equal(r.status, 200);
  return { base, dataDir, proc, cookie: r.headers.get("set-cookie").split(";")[0] };
}
async function raw(method, url, body, headers = {}) {
  const r = await fetch(S.base + url, { method, headers: { "Content-Type": "application/json", Cookie: S.cookie, Origin: S.base, ...headers }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => null), headers: r.headers };
}
async function call(method, url, body) {
  const r = await raw(method, url, body);
  if (r.status >= 400) throw new Error(`${method} ${url} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
const eco = async (action, args = {}) => (await call("POST", "/api/eco", { action, args })).result;
const ecoRaw = (action, args = {}) => raw("POST", "/api/eco", { action, args });
const html = async (url) => {
  const r = await fetch(S.base + url, { headers: { Cookie: S.cookie } });
  assert.equal(r.status, 200, `GET ${url}`);
  return r.text();
};
/** Read-only look at the database, only for effects no API exposes (counts of rows elsewhere). */
const rows = (sql, ...args) => {
  const db = new Database(path.join(S.dataDir, "watch.db"), { readonly: true });
  try {
    return db.prepare(sql).all(...args);
  } finally {
    db.close();
  }
};
const count = (sql, ...args) => rows(sql, ...args)[0].n;
/**
 * Bridge feeds are server-to-server: bearer token only, never the owner's cookie. In production
 * they require HTTPS; this server is plain HTTP on localhost, so the request carries the
 * x-forwarded-proto header a TLS-terminating proxy would add (the check itself is asserted below).
 */
async function feed(resource, token, { https = true } = {}) {
  const r = await fetch(`${S.base}/api/bridge/v1/feeds/${resource}`, { headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(https ? { "x-forwarded-proto": "https" } : {}) } });
  return { status: r.status, body: await r.json().catch(() => null) };
}
async function ctxWithCookie(opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce", ...opts });
  const [name, value] = S.cookie.split("=");
  await ctx.addCookies([{ name, value, url: S.base }]);
  return ctx;
}
/** iPhone-sized emulation in Chromium (390x844 viewport, touch, iPhone user agent). Not WebKit. */
const IPHONE = { ...devices["iPhone 13"], viewport: { width: 390, height: 844 } };
async function overflow(p) {
  return p.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
}
const futureDay = (days) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const ids = {};

before(async () => {
  S = await startServer();
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  S?.proc.kill();
  if (S?.dataDir) fs.rmSync(S.dataDir, { recursive: true, force: true });
});

// ------------------------------------------------------------------------------------------------
test("1. anime: arc, episodes, episode review, arc rating, character rank, moment; title rating untouched; spoiler-safe characters", async () => {
  const created = await call("POST", "/api/media", {
    type: "anime",
    metadata: { title: "Fictional Ember Tide Academy", year: 2024 },
    review: { rating: 4, status: "watching" },
    segments: [{ kind: "season", label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: 12 }],
  });
  ids.anime = created.media.id;
  const detail = (await call("GET", `/api/media/${ids.anime}`)).media;
  const seg = detail.segments[0];
  const eps = [...seg.episodes].sort((a, b) => a.number - b.number);
  assert.equal(eps.length, 12);
  ids.animeSeg = seg.id;
  ids.animeEps = eps.map((e) => e.id);
  const titleRating = () => call("GET", `/api/media/${ids.anime}`).then((r) => r.media.review?.rating ?? null);
  assert.equal(await titleRating(), 4);

  // Story part (arc) over episodes 1–6.
  const part = await eco("anime.part.create", { mediaId: ids.anime, name: "Fictional Harbor Arc", kind: "arc", ranges: [{ fromPos: 1, toPos: 6 }] });
  ids.arc = part.id;
  const parts = await eco("anime.parts", { mediaId: ids.anime });
  assert.ok(JSON.stringify(parts).includes("Fictional Harbor Arc"));

  // Episodes 1–6 watched.
  await call("POST", `/api/media/${ids.anime}/episodes/bulk`, { episodeIds: ids.animeEps.slice(0, 6), action: "watched" });
  const after6 = (await call("GET", `/api/media/${ids.anime}`)).media.segments[0].episodes.sort((a, b) => a.number - b.number);
  assert.deepEqual(after6.map((e) => e.state), [...Array(6).fill("watched"), ...Array(6).fill("unwatched")]);

  // Episode review + an episode rating, arc rating.
  await eco("anime.episode.review", { episodeId: ids.animeEps[2], body: "Fictional episode review: the lighthouse chase holds up." });
  const rev = await eco("anime.episode.reviewGet", { episodeId: ids.animeEps[2] });
  assert.match(JSON.stringify(rev.review), /lighthouse chase/);
  await call("PATCH", `/api/media/${ids.anime}/episodes/${ids.animeEps[1]}`, { rating: 1.5 });
  await eco("anime.part.rate", { id: ids.arc, rating: 2.5, review: "Fictional arc review." });
  const partsRated = await eco("anime.parts", { mediaId: ids.anime });
  assert.match(JSON.stringify(partsRated), /"rating":2\.5/);

  // A character with a role, rated and ranked.
  const rhee = await eco("character.add", { name: "Fictional Captain Rhee", mediaId: ids.anime, role: "protagonist" });
  ids.rhee = rhee.id;
  // Protagonists aren't automatically spoiler-safe: record where they first appear (episode 1).
  await eco("character.first", { id: ids.rhee, mediaId: ids.anime, first: { episodeId: ids.animeEps[0], certainty: "exact" } });
  await eco("character.rate", { id: ids.rhee, rating: 5 });
  const board = await eco("character.leaderboard", { board: "protagonists" });
  assert.equal(board[0].id, ids.rhee);
  assert.equal(board[0].rank, 1);
  assert.equal(board[0].value, 5);

  // A moment in episode 3 with that character.
  const moment = await eco("moment.create", { mediaId: ids.anime, title: "Fictional rooftop promise", kind: "emotional", episodeId: ids.animeEps[2], characterIds: [ids.rhee] });
  ids.moment = moment.id;
  const moments = await eco("moment.list", { mediaId: ids.anime });
  const m = (moments.items ?? moments).find((x) => x.id === ids.moment);
  assert.ok(m, "moment listed");
  assert.match(JSON.stringify(m), new RegExp(`"episodeId":${ids.animeEps[2]}`));
  assert.match(JSON.stringify(m), /Fictional Captain Rhee/);

  // Arc / episode / character ratings never change the overall title rating.
  assert.equal(await titleRating(), 4, "overall title rating unchanged");

  // Spoiler protection, server side: first appears in episode 10 (unwatched) → not in any HTML.
  const veil = await eco("character.add", { name: "Fictional Veiled Qorvath", mediaId: ids.anime, role: "antagonist" });
  ids.qorvath = veil.id;
  await eco("character.firstBy", { id: ids.qorvath, mediaId: ids.anime, first: { segmentId: ids.animeSeg, episodeNumber: 10, certainty: "exact" } });
  ids.animeHref = `/watch/anime/${ids.anime}-fictional-ember-tide-academy`;
  // (Search pages echo the query, so search uses a word every fictional name contains.)
  for (const u of ["/characters", "/characters?view=boards", ids.animeHref, "/search?q=fictional", "/moments"]) {
    const h = await html(u);
    assert.doesNotMatch(h, /Qorvath/, `${u} must not contain the unrevealed character`);
  }
  const hidden = await eco("search.query", { q: "Qorvath" });
  assert.doesNotMatch(JSON.stringify(hidden.hits), /Qorvath/, "search can't probe a hidden name");
  assert.ok(hidden.withheld >= 1, "search says something was withheld");
  assert.match(await html(ids.animeHref), /Fictional Captain Rhee/, "revealed character is shown on the title page");
  assert.match(await html("/characters"), /Fictional Captain Rhee/);

  // Progress is the contiguous frontier: jumping ahead to episode 10 alone unlocks nothing (as the
  // unit tests in tests/s4-remed-spoilers.test.ts assert; SPOILER_ARCHITECTURE.md's sentence that
  // an out-of-order episode "reveals itself" disagrees). Once 7–10 are watched, the character appears.
  await call("PATCH", `/api/media/${ids.anime}/episodes/${ids.animeEps[9]}`, { state: "watched" });
  assert.doesNotMatch(await html("/characters"), /Qorvath/, "watching only episode 10 out of order reveals nothing");
  await call("POST", `/api/media/${ids.anime}/episodes/bulk`, { episodeIds: ids.animeEps.slice(6, 9), action: "watched" });
  assert.match(await html("/characters"), /Fictional Veiled Qorvath/, "appears on /characters once episode 10 is watched");
  assert.match(await html(ids.animeHref), /Fictional Veiled Qorvath/, "appears on the title page once episode 10 is watched");
  assert.equal(await titleRating(), 4);

  // Title page on an iPhone-sized Chromium viewport: visible, no sideways scroll, no page errors.
  const ctx = await ctxWithCookie(IPHONE);
  const p = await ctx.newPage();
  const errors = [];
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(S.base + ids.animeHref);
  assert.ok(await p.getByRole("heading", { name: "Fictional Ember Tide Academy", level: 1 }).isVisible());
  const w = await overflow(p);
  assert.ok(w.sw <= w.iw + 1, `title page ${w.sw}px wide in ${w.iw}px`);
  assert.deepEqual(errors, []);
  await ctx.close();
});

// ------------------------------------------------------------------------------------------------
test("2. game import (file fixture, never live): preview → apply keeps your rating, review and dates; rollback removes only what it created", async () => {
  ids.game = (await call("POST", "/api/media", {
    type: "game",
    metadata: { title: "Fictional Lanternfall" },
    review: { rating: 4.5, body: "Fictional game review: the bell tower finale.", watchedOn: "2026-03-01", status: "completed" },
  })).media.id;
  const mediaCount = async () => (await call("GET", "/api/media?pageSize=200")).total;
  const before = (await call("GET", `/api/media/${ids.game}`)).media;
  const totalBefore = await mediaCount();

  // A Steam-like GetOwnedGames JSON file supplied by the owner. Fictional app ids and titles.
  const fixture = JSON.stringify({ response: { game_count: 3, games: [
    { appid: 9100001, name: "Fictional Lanternfall", playtime_forever: 1835, rtime_last_played: 1767225600 },
    { appid: 9100002, name: "Fictional Orbital Gardener", playtime_forever: 240 },
    { appid: 9100003, name: "Fictional Ninefold Keep", playtime_forever: 0 },
  ] } });
  const sources = await eco("import.sources");
  assert.notEqual(sources.find((s) => s.source === "steam").status, "live", "no live Steam configured in this test");

  const prev = await eco("import.preview", { source: "steam", text: fixture, fileName: "fictional-steam-fixture.json" });
  assert.equal(prev.sourceStatus, "file", "labelled as a file import");
  assert.notEqual(prev.sourceStatus, "live");
  assert.equal(prev.counts.total, 3);
  assert.equal(prev.counts.create, 2);
  const mine = prev.sample.find((r) => r.item.title === "Fictional Lanternfall");
  assert.equal(mine.mediaId, ids.game);
  // Preview writes nothing.
  assert.equal(await mediaCount(), totalBefore);

  // Link the existing game and even ask to fill every field: yours is never overwritten.
  const res = await eco("import.apply", { batchId: prev.batchId, decisions: [{ n: mine.n, action: "link", fill: ["rating", "status", "watchedOn", "review"] }] });
  assert.equal(res.created, 2);
  assert.equal(res.linked, 1);
  assert.equal(res.filled, 0);
  const afterApply = (await call("GET", `/api/media/${ids.game}`)).media;
  for (const k of ["rating", "body", "watchedOn", "status"]) assert.deepEqual(afterApply.review[k], before.review[k], `review.${k} unchanged`);
  assert.equal(await mediaCount(), totalBefore + 2);
  const list = await eco("import.list");
  const b = list.find((x) => x.id === prev.batchId);
  assert.equal(b.status, "applied");
  assert.equal(b.source_status, "file");
  // The Imports page labels it as a file import, never "Live".
  const page = await html("/studio/imports");
  assert.doesNotMatch(page, /Steam \(live\)/);

  // Rollback: the two created games go; your game and its values stay.
  const rb = await eco("import.rollback", { batchId: prev.batchId });
  assert.equal(rb.removed, 2);
  assert.equal(await mediaCount(), totalBefore);
  const afterRb = (await call("GET", `/api/media/${ids.game}`)).media;
  for (const k of ["rating", "body", "watchedOn", "status"]) assert.deepEqual(afterRb.review[k], before.review[k], `review.${k} unchanged after rollback`);
  const titles = (await call("GET", "/api/media?pageSize=200")).items.map((i) => i.title);
  assert.ok(!titles.includes("Fictional Orbital Gardener") && !titles.includes("Fictional Ninefold Keep"));
  assert.equal(count(`SELECT COUNT(*) n FROM media_external_id WHERE provider LIKE 'import:%' OR provider = 'steam'`), 0, "import links removed");
});

// ------------------------------------------------------------------------------------------------
test("3. memory approved for Ash HQ: nothing before approval, only approved memories after, a delete event on withdrawal", async () => {
  const conn = await eco("bridge.create", { app: "ash_hq", label: "Fictional Ash HQ (test)" });
  ids.ash = conn.connection.id;
  ids.ashToken = conn.token;
  await eco("bridge.scope", { id: ids.ash, scope: "entertainment.memories.read", granted: true });

  const shared = await eco("memory.create", { title: "Fictional night at the Lantern Fair", body: "Fictional: we watched the finale on the pier.", kind: "memory", place: "Fictional Pier Nine", datePrecision: "day", onDay: "2026-08-14", links: [{ subject: "media", id: ids.anime }] });
  const secret = await eco("memory.create", { title: "Fictional private memory never shared", body: "Fictional private body.", kind: "memory" });
  ids.memory = shared.id;

  // Before approval: no outbound events, empty feed.
  const hist0 = await eco("bridge.history", { id: ids.ash });
  assert.equal(hist0.items.filter((e) => e.resource === "memories").length, 0, "no memory events before approval");
  const f0 = await feed("memories", ids.ashToken);
  assert.equal(f0.status, 200);
  assert.deepEqual(f0.body.items, []);
  assert.deepEqual(f0.body.tombstones, []);

  // Without the token, or over plain HTTP, the feed refuses.
  assert.equal((await feed("memories", null)).status, 401);
  assert.equal((await feed("memories", ids.ashToken, { https: false })).status, 400);

  // Approving needs explicit confirmation.
  assert.equal((await ecoRaw("memory.share", { id: ids.memory, approved: true })).status, 409);
  await eco("memory.share", { id: ids.memory, approved: true, confirm: true });
  const hist1 = await eco("bridge.history", { id: ids.ash });
  assert.equal(hist1.items.filter((e) => e.resource === "memories" && e.type === "upsert" && e.direction === "out").length, 1);

  const f1 = await feed("memories", ids.ashToken);
  assert.equal(f1.body.items.length, 1);
  const item = f1.body.items[0];
  assert.match(item.id, /^eos:memory:/);
  assert.equal(item.data.title, "Fictional night at the Lantern Fair");
  assert.equal(item.data.titles[0].title, "Fictional Ember Tide Academy");
  const text = JSON.stringify(f1.body);
  assert.doesNotMatch(text, /Pier Nine/, "no places");
  assert.doesNotMatch(text, /private memory never shared/, "no unapproved memories");
  assert.doesNotMatch(text, /lighthouse chase|bell tower finale|Fictional arc review/, "no review text");
  assert.doesNotMatch(text, /"rating"/, "no ratings");
  assert.ok(!("place" in item.data));
  // Scopes not granted stay closed.
  for (const r of ["activity", "completions", "stats"]) assert.equal((await feed(r, ids.ashToken)).status, 403, `${r} not granted`);

  // Withdraw: the feed drops it and carries a tombstone; a delete event is recorded.
  await eco("memory.share", { id: ids.memory, approved: false });
  const f2 = await feed("memories", ids.ashToken);
  assert.deepEqual(f2.body.items, []);
  assert.deepEqual(f2.body.tombstones.map((t) => t.id), [item.id]);
  const hist2 = await eco("bridge.history", { id: ids.ash });
  assert.equal(hist2.items.filter((e) => e.resource === "memories" && e.type === "delete" && e.resource_id === item.id).length, 1, "delete event");
  assert.ok(secret.id);
});

// ------------------------------------------------------------------------------------------------
test("4. franchise release → research suggestion for Specular HQ: suggestion only, no assignment, no personal data", async () => {
  ids.starwell = (await call("POST", "/api/media", { type: "movie", metadata: { title: "Fictional Starwell Rising", year: 2027 } })).media.id;
  const fr = await eco("franchise.create", { name: "Fictional Starwell Saga", mediaIds: [ids.starwell] });
  ids.franchise = fr.id;
  await eco("release.add", { mediaId: ids.starwell, kind: "cinema", title: "Fictional premiere", date: futureDay(200), precision: "day", status: "scheduled" });
  await eco("wiki.create", { title: "Fictional research: Starwell audience notes", body: "Fictional business research note.", businessRelevant: true, subject: { subject: "franchise", id: ids.franchise } });
  await eco("wiki.create", { title: "Fictional private theory about Qorvath", body: "Fictional private wiki body." });

  const conn = await eco("bridge.create", { app: "specular_hq", label: "Fictional Specular HQ (test)" });
  ids.hq = conn.connection.id;
  const token = conn.token;
  for (const scope of ["entertainment.research.read", "entertainment.franchises.read", "entertainment.releases.read"]) await eco("bridge.scope", { id: ids.hq, scope, granted: true });
  // Personal scopes can't even be granted to Specular HQ.
  for (const scope of ["entertainment.memories.read", "entertainment.activity.read", "entertainment.stats.read"]) assert.equal((await ecoRaw("bridge.scope", { id: ids.hq, scope, granted: true })).status, 400, scope);

  const snapshot = () => ({
    plans: count(`SELECT COUNT(*) n FROM plan_event`),
    notifications: count(`SELECT COUNT(*) n FROM notification`),
    queue: count(`SELECT COUNT(*) n FROM queue_item`),
    goals: count(`SELECT COUNT(*) n FROM goal`),
    // Outbound notices that could be pushed to another app (feed pulls are logged separately as 'feed.pull').
    outbound: count(`SELECT COUNT(*) n FROM bridge_event WHERE direction = 'out' AND type IN ('upsert', 'delete') AND (connection_id = ? OR connection_id IS NULL)`, ids.hq),
  });
  const before = snapshot();

  const r = await feed("research", token);
  assert.equal(r.status, 200);
  const sugg = r.body.items.filter((i) => i.type === "research_suggestion");
  assert.equal(sugg.length, 1);
  assert.equal(sugg[0].data.franchise, "Fictional Starwell Saga");
  assert.equal(sugg[0].data.title, "Fictional Starwell Rising");
  assert.equal(sugg[0].data.assignment, null);
  assert.equal(sugg[0].data.action, "none");
  assert.equal(sugg[0].provenance.basis, "derived");
  assert.match(r.body.notice, /Nothing here is an assignment/);
  const notes = r.body.items.filter((i) => i.type === "research_note").map((i) => i.data.title);
  assert.deepEqual(notes, ["Fictional research: Starwell audience notes"]);

  const s = await eco("bridge.suggestions");
  assert.equal(s.researchSuggestions.length, 1);
  assert.equal(s.researchSuggestions[0].assignment, null);

  const fz = await feed("franchises", token);
  assert.deepEqual(fz.body.items.map((i) => i.data.name), ["Fictional Starwell Saga"]);
  const rl = await feed("releases", token);
  assert.ok(rl.body.items.some((i) => i.data.title.title === "Fictional Starwell Rising"));

  // Nothing created here, nothing pushed to another app.
  assert.deepEqual(snapshot(), before, "no plan, notification, queue item, goal or outbound event was created");
  // No Ash/personal data reaches Specular HQ.
  for (const res of ["memories", "activity", "completions", "stats", "watchlist", "interests"]) assert.equal((await feed(res, token)).status, 403, `${res} closed to Specular HQ`);
  const all = JSON.stringify([r.body, fz.body, rl.body]);
  assert.doesNotMatch(all, /Lantern Fair|Pier Nine|private memory|private theory|Qorvath|lighthouse chase|bell tower|Captain Rhee/);
  assert.doesNotMatch(all, /"rating"|"review"|"body":"Fictional private/);
  // The research note body is business material you flagged; the private note is absent.
  assert.doesNotMatch(all, /Fictional private wiki body/);
});

// ------------------------------------------------------------------------------------------------
test("5. offline Quick Capture: queued while offline, the same episode marked on another device, conflict shown, recorded once", async () => {
  const show = await call("POST", "/api/media", { type: "tv", metadata: { title: "Fictional Saltmarsh Signals", year: 2025 }, review: { status: "watching" }, segments: [{ kind: "season", label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: 4 }] });
  ids.show = show.media.id;
  const eps = () => call("GET", `/api/media/${ids.show}`).then((r) => r.media.segments[0].episodes.sort((a, b) => a.number - b.number));
  const [e1, e2, e3] = await eps();
  await call("PATCH", `/api/media/${ids.show}/episodes/${e1.id}`, { state: "watched" });

  const ctx = await ctxWithCookie();
  const p = await ctx.newPage();
  const errors = [];
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(S.base + "/queue");
  // The device runtime registers the service worker (production build) and the offline queue.
  await p.evaluate(() => navigator.serviceWorker.ready.then((r) => r.active?.state));
  await p.waitForFunction(() => Boolean(globalThis.__specularQueue));

  // Open Quick Capture while online (it loads what's next), then lose the connection.
  await p.locator(".topline").getByRole("button", { name: "Quick capture: log something" }).click();
  const row = p.locator(".cap-list li", { hasText: "Fictional Saltmarsh Signals" });
  await row.waitFor();
  assert.match(await row.innerText(), /S1 · E2|E2/);
  await ctx.setOffline(true);
  await row.getByRole("button", { name: "Done ✓" }).click();
  await p.getByText("You're offline: saved on this device").first().waitFor();
  await p.locator(".dv-chip", { hasText: "Offline · 1 saved on this device" }).waitFor(); // Sprint 05 wording (was "Offline · 1 waiting")
  const queued = await p.evaluate(async () => {
    const db = await new Promise((res, rej) => { const r = indexedDB.open("specular-device"); r.onsuccess = () => res(r.result); r.onerror = rej; });
    return new Promise((res) => { const t = db.transaction("queue").objectStore("queue").getAll(); t.onsuccess = () => res(t.result); });
  });
  assert.equal(queued.length, 1);
  assert.equal(queued[0].action, "capture.nextEpisode");
  assert.equal(queued[0].args.episodeId, e2.id, "the exact episode the device saw as next");
  assert.equal(queued[0].state === "pending" || queued[0].state === "failed", true);

  // Meanwhile, another device marks that same episode watched (with a rating).
  await call("PATCH", `/api/media/${ids.show}/episodes/${e2.id}`, { state: "watched", rating: 4 });
  const serverMark = rows(`SELECT watched_at FROM episode_assessment WHERE episode_id = ?`, e2.id)[0].watched_at;

  // Back online: the queue flushes by itself and comes back as a conflict.
  await ctx.setOffline(false);
  const stateOf = () => p.evaluate(async () => {
    const db = await new Promise((res) => { const r = indexedDB.open("specular-device"); r.onsuccess = () => res(r.result); });
    return new Promise((res) => { const t = db.transaction("queue").objectStore("queue").getAll(); t.onsuccess = () => res(t.result.map((o) => ({ state: o.state, message: o.message }))); });
  });
  // (Polled from here: page.waitForFunction doesn't await an async predicate.)
  let ops = [];
  for (let i = 0; i < 100 && !(ops.length === 1 && ops[0].state === "conflict"); i++) {
    await p.waitForTimeout(200);
    ops = await stateOf();
  }
  assert.equal(ops.length, 1);
  assert.equal(ops[0].state, "conflict", `queued op came back as a conflict (got ${JSON.stringify(ops)})`);
  const [op] = ops;
  assert.match(op.message, /already marked watched/);
  assert.match(op.message, /Nothing was overwritten/);
  await p.locator(".dv-chip", { hasText: "1 not yet on the server" }).waitFor(); // Sprint 05 wording (was "1 waiting to sync"): a conflict is unsaved work

  // Shown to the user on the sync panel, with a choice.
  await p.goto(S.base + "/studio/devices");
  const conflict = p.locator(".dv-op.s-conflict");
  await conflict.waitFor();
  assert.match(await conflict.innerText(), /already marked watched/);
  await p.getByRole("button", { name: "Keep the server's version" }).click();
  await p.waitForFunction(() => !document.querySelector(".dv-op.s-conflict"));

  // Recorded exactly once, nothing overwritten, nothing else marked.
  const after = await eps();
  assert.equal(after[1].state, "watched");
  assert.equal(after[1].rating, 4, "the other device's rating is kept");
  assert.equal(after[2].state, "unwatched", "the capture did not spill onto episode 3");
  assert.equal(count(`SELECT COUNT(*) n FROM episode_assessment WHERE episode_id = ?`, e2.id), 1);
  assert.equal(rows(`SELECT watched_at FROM episode_assessment WHERE episode_id = ?`, e2.id)[0].watched_at, serverMark, "watched time not overwritten by the queued capture");
  assert.deepEqual(rows(`SELECT status FROM sync_receipt WHERE op_id = ?`, queued[0].opId).map((r) => r.status), ["conflict"]);
  assert.equal(e3.state, "unwatched");
  assert.deepEqual(errors, []);
  await ctx.close();
});

// ------------------------------------------------------------------------------------------------
test("6. annual awards: categories, nominees, votes, a winner you choose, finalize; nothing auto-picked; Wrapped links; Arena unaffected", async () => {
  const arenaBefore = await eco("arena.view", { subject: "media", scope: "all" });
  const year = 2026;
  const { id } = await eco("awards.create", { year, name: "Fictional Specular Awards 2026", withDefaults: false });
  ids.ceremony = id;
  const best = await eco("awards.category.add", { ceremonyId: id, name: "Fictional Best Series", subject: "media", kinds: ["anime", "tv"] });
  const cast = await eco("awards.category.add", { ceremonyId: id, name: "Fictional Best Character", subject: "character" });
  const n1 = await eco("awards.nominate", { categoryId: best.id, subject: "media", subjectId: ids.anime });
  const n2 = await eco("awards.nominate", { categoryId: best.id, subject: "media", subjectId: ids.show });
  await eco("awards.nominate", { categoryId: cast.id, subject: "character", subjectId: ids.rhee });
  await eco("awards.nominate", { categoryId: cast.id, subject: "character", subjectId: ids.qorvath });

  let v = await eco("awards.view", { id });
  assert.equal(v.status, "draft");
  for (const c of v.categories) {
    assert.equal(c.winner, null, `${c.name}: no winner before you choose one`);
    assert.ok(c.nominees.every((n) => n.status === "nominee"));
  }
  // Votes only inform; they never pick a winner.
  await eco("awards.vote", { categoryId: best.id, left: ids.anime, right: ids.show, result: "left" });
  await eco("awards.vote", { categoryId: best.id, left: ids.show, right: ids.anime, result: "right" });
  await eco("awards.vote", { categoryId: cast.id, left: ids.rhee, right: ids.qorvath, result: "left" });
  v = await eco("awards.view", { id });
  assert.ok(v.categories.every((c) => c.winner === null), "votes don't auto-pick");
  assert.equal(v.categories.find((c) => c.id === best.id).voteCount, 2);

  await eco("awards.status", { id: n1.id, status: "winner" });
  await eco("awards.finalize", { id });
  v = await eco("awards.view", { id });
  assert.equal(v.status, "final");
  const bestV = v.categories.find((c) => c.id === best.id);
  assert.equal(bestV.winner.id, n1.id);
  assert.equal(bestV.nominees.find((n) => n.id === n2.id).status, "nominee");
  assert.equal(v.categories.find((c) => c.id === cast.id).winner, null, "a category without your choice stays without a winner after finalizing");
  // Finalized ceremonies are read-only.
  assert.equal((await ecoRaw("awards.status", { id: n2.id, status: "winner" })).status, 409);

  // Archive lists it; Wrapped for that year links to the ceremony.
  const awardsHtml = await html("/awards");
  const archive = awardsHtml.slice(awardsHtml.indexOf('id="ar-h"')).replace(/<!-- -->/g, "");
  assert.match(archive, /Fictional Specular Awards 2026/);
  assert.match(archive, /1 winner chosen/);
  assert.match(await html(`/wrapped?year=${year}`), new RegExp(`href="/awards/${id}"`));

  // Arena rankings exclude award votes.
  const arenaAfter = await eco("arena.view", { subject: "media", scope: "all" });
  assert.equal(arenaAfter.total, arenaBefore.total);
  assert.deepEqual(arenaAfter.standings, arenaBefore.standings);
  const charArena = await eco("arena.view", { subject: "character", scope: "all" });
  assert.equal(charArena.total, 0);
  assert.equal((await eco("character.profile", { id: ids.rhee })).arena, null, "award votes don't give a character an Arena record");

  // The ceremony page on an iPhone-sized Chromium viewport.
  const ctx = await ctxWithCookie(IPHONE);
  const p = await ctx.newPage();
  await p.goto(`${S.base}/awards/${id}`);
  assert.ok(await p.getByText("Fictional Best Series").first().isVisible());
  const w = await overflow(p);
  assert.ok(w.sw <= w.iw + 1, `ceremony page ${w.sw}px wide in ${w.iw}px`);
  await ctx.close();
});

// ------------------------------------------------------------------------------------------------
/** Pages and where their department sub-navigation link lives (null: standalone page, no shell). */
const PAGES = [
  ["/anime", ".dept-sub-pages"], ["/anime/season", ".dept-sub-pages"], ["/anime/insights", ".an-nav"],
  ["/games", ".dept-sub-pages"], ["/reading", ".dept-sub-pages"], ["/collection", ".dept-sub-pages"], ["/challenges", ".dept-sub-pages"],
  ["/characters", ".dept-sub-pages"], ["/lore", ".dept-sub-pages"], ["/lab", ".dept-sub-pages"], ["/compare", ".dept-sub-pages"],
  ["/hall", ".dept-sub-pages"], ["/awards", ".dept-sub-pages"], ["/moments", ".dept-sub-pages"], ["/memories", ".dept-sub-pages"],
  ["/wiki", ".dept-sub-pages"], ["/search?q=fictional", ".dept-sub-pages"],
  ["/studio/review", "nav.studio"], ["/studio/imports", "nav.studio"], ["/studio/connections", "nav.studio"],
  ["/studio/recently-deleted", "nav.studio"], ["/studio/devices", "nav.studio"], ["/offline", null],
];

test("7. Sprint 04 pages: 200, no page errors, no sideways scroll at 390x844 (Chromium iPhone-sized emulation), sub-navigation present", async () => {
  const ctx = await ctxWithCookie(IPHONE);
  const p = await ctx.newPage();
  const bad = [];
  for (const [u, nav] of PAGES) {
    const errors = [];
    const onErr = (e) => errors.push(String(e));
    p.on("pageerror", onErr);
    const res = await p.goto(S.base + u, { waitUntil: "load" });
    await p.waitForTimeout(150);
    p.off("pageerror", onErr);
    if (res.status() !== 200) bad.push(`${u}: HTTP ${res.status()}`);
    if (errors.length) bad.push(`${u}: page errors ${errors.join(" | ")}`);
    const w = await overflow(p);
    if (w.sw > w.iw + 1) bad.push(`${u}: ${w.sw}px wide in a ${w.iw}px viewport`);
    const href = u.split("?")[0];
    if (nav) {
      if (!(await p.locator(`${nav} a[href="${href}"]`).count())) bad.push(`${u}: no "${href}" link in ${nav}`);
    } else if (await p.locator(".rail").count()) bad.push(`${u}: standalone page unexpectedly has the app shell`);
  }
  await ctx.close();
  assert.deepEqual(bad, []);
  // Search finds the fictional data (and nothing unrevealed: Qorvath was revealed in test 1).
  assert.match(await html("/search?q=fictional"), /Fictional Ember Tide Academy/);
});
