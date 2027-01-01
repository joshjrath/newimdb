// Sprint 05 Workflow C end to end against a real production build: explore an anime franchise,
// record progress, discover a spoiler-safe character, rate it, add a moment and a journal entry.
// Browser checks run in Chromium only (iPhone-sized EMULATION; not WebKit, not a device).
// ALL DATA IS FICTIONAL and lives in a temporary DATA_DIR deleted afterwards.
// Run: npm run build && node --test --test-concurrency=1 e2e/s5-workflows.test.mjs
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
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "watch-e2e-s5wf-"));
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

async function ctxWithCookie(opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce", ...opts });
  const [name, value] = S.cookie.split("=");
  await ctx.addCookies([{ name, value, url: S.base }]);
  return ctx;
}

before(async () => {
  S = await startServer();
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  S?.proc.kill();
  if (S) fs.rmSync(S.dataDir, { recursive: true, force: true });
});

test("C. anime franchise: explore, record progress, discover a spoiler-safe character, rate it, add a moment and a journal entry", async () => {
  // A fictional anime with 12 episodes, in a fictional franchise.
  const created = await call("POST", "/api/media", {
    type: "anime",
    metadata: { title: "Fictional Lanternfall Chronicle", year: 2025 },
    review: { rating: 4, status: "watching" },
    segments: [{ kind: "season", label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: 12 }],
  });
  const mediaId = created.media.id;
  const eps = [...(await call("GET", `/api/media/${mediaId}`)).media.segments[0].episodes].sort((a, b) => a.number - b.number).map((e) => e.id);
  const fr = await eco("franchise.create", { name: "Fictional Lanternfall Universe", kind: "universe", mediaIds: [mediaId] });
  const frHref = `/franchises/${fr.id}`;

  // Explore the franchise (Universe Explorer).
  let h = await html(frHref);
  assert.match(h, /Fictional Lanternfall Chronicle/);
  assert.match(h, /You and this universe/);

  // Record progress: episodes 1–3.
  await call("POST", `/api/media/${mediaId}/episodes/bulk`, { episodeIds: eps.slice(0, 3), action: "watched" });

  // Two characters: one first appears in episode 2 (reached), one in episode 10 (not reached).
  const hero = await eco("character.add", { name: "Fictional Wren Aldine", mediaId, role: "protagonist" });
  await eco("character.first", { id: hero.id, mediaId, first: { episodeId: eps[1], certainty: "exact" } });
  const late = await eco("character.add", { name: "Fictional Morrow Vane", mediaId, role: "antagonist" });
  await eco("character.first", { id: late.id, mediaId, first: { episodeId: eps[9], certainty: "exact" } });

  // Discover: the reached character is visible; the later one appears in no page's HTML.
  for (const u of ["/characters", frHref, `/watch/anime/${mediaId}-fictional-lanternfall-chronicle`, "/search?q=fictional"]) {
    const page = await html(u);
    assert.doesNotMatch(page, /Morrow Vane/, `${u} must not reveal a character from episode 10`);
  }
  assert.match(await html("/characters"), /Fictional Wren Aldine/);

  // Rate the character, then add a moment with them.
  await eco("character.rate", { id: hero.id, rating: 4.5 });
  const moment = await eco("moment.create", { mediaId, title: "Fictional lantern bridge vow", kind: "emotional", episodeId: eps[2], characterIds: [hero.id] });

  // A journal entry linked to the franchise, the character and the moment.
  const entry = await eco("journal.create", {
    title: "Fictional: why Lanternfall landed",
    body: "Episode three's **bridge vow** made Wren my favourite.",
    datePrecision: "day",
    entryDate: "2026-12-30",
    links: [{ subject: "franchise", id: fr.id }, { subject: "character", id: hero.id }, { subject: "moment", id: moment.id }, { subject: "media", id: mediaId }],
  });
  assert.ok(entry.id > 0);

  // The entry shows on the franchise and character pages; the moment on the character page.
  h = await html(frHref);
  assert.match(h, /Fictional: why Lanternfall landed/);
  assert.doesNotMatch(h, /Morrow Vane/);
  const ch = await html(`/characters/${hero.id}`);
  assert.match(ch, /Fictional: why Lanternfall landed/);
  assert.match(ch, /Fictional lantern bridge vow/);

  // In a real browser at phone size (Chromium emulation): the franchise page renders the entry and
  // never the hidden character, and nothing scrolls sideways.
  const ctx = await ctxWithCookie({ ...devices["iPhone 13"] });
  const page = await ctx.newPage();
  await page.goto(S.base + frHref);
  await page.getByText("Fictional: why Lanternfall landed").first().waitFor();
  assert.equal(await page.evaluate(() => document.body.innerText.includes("Morrow Vane")), false);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), "no horizontal overflow");
  await ctx.close();

  // Nothing here changed the title rating; the character rating is recorded in history.
  assert.equal((await call("GET", `/api/media/${mediaId}`)).media.review.rating, 4);
  assert.equal(count(`SELECT COUNT(*) n FROM history_event WHERE kind = 'character_rated' AND subject_id = ?`, hero.id), 1);
  assert.equal(count(`SELECT COUNT(*) n FROM journal_link WHERE entry_id = ?`, entry.id), 4);
});
