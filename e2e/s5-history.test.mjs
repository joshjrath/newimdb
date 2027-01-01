// Sprint 05 history area, end to end against a real production build.
// Workflow B: add a title, complete it and rate it, then change the rating. The current rating is
// exact, the Time Machine shows the change at the real time, and nothing is invented before it.
// Also: /history, /history/compare and /insights/ratings render (desktop and phone-sized), and
// forecasts are never saved as ratings.
// Browser checks run in Chromium only (desktop, and iPhone-sized EMULATION at 390x844 — viewport,
// touch and user agent; this is not WebKit and not a physical device).
// ALL DATA IS FICTIONAL and lives in a fresh temporary DATA_DIR that is deleted afterwards.
// Run: npm run build && node --test --test-concurrency=1 e2e/s5-history.test.mjs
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
const PORT = Number(process.env.E2E_PORT || 3230 + Math.floor(Math.random() * 10));
let S, browser;

async function startServer() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "watch-e2e-s5hist-"));
  const proc = spawn(path.join(root, "node_modules/.bin/next"), ["start", "-p", String(PORT)], {
    cwd: root,
    env: { ...process.env, OWNER_PASSWORD_HASH: hash, DATA_DIR: dataDir, COOKIE_SECURE: "false", NODE_ENV: "production", BACKGROUND_JOBS: "off" },
    stdio: "ignore",
  });
  const base = `http://localhost:${PORT}`;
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
async function call(method, url, body) {
  const r = await fetch(S.base + url, { method, headers: { "Content-Type": "application/json", Cookie: S.cookie, Origin: S.base }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => null);
  if (r.status >= 400) throw new Error(`${method} ${url} → ${r.status} ${JSON.stringify(j)}`);
  return j;
}
const eco = async (action, args = {}) => (await call("POST", "/api/eco", { action, args })).result;
const rows = (sql, ...args) => {
  const db = new Database(path.join(S.dataDir, "watch.db"), { readonly: true });
  try {
    return db.prepare(sql).all(...args);
  } finally {
    db.close();
  }
};
async function page(opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce", ...opts });
  const [name, value] = S.cookie.split("=");
  await ctx.addCookies([{ name, value, url: S.base }]);
  const p = await ctx.newPage();
  const errors = [];
  p.on("pageerror", (e) => errors.push(String(e)));
  return { ctx, p, errors };
}

before(async () => {
  S = await startServer();
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  S?.proc.kill("SIGTERM");
  if (S) fs.rmSync(S.dataDir, { recursive: true, force: true });
});

test("Workflow B: complete a title, change its rating; history is exact and invents nothing", async () => {
  const t0 = new Date().toISOString();
  const created = await call("POST", "/api/media", { type: "movie", metadata: { title: "Harbour Lanterns", year: 2019, runtimeMin: 104, genres: ["Drama"] } });
  const id = created.media.id;
  let m = (await call("GET", `/api/media/${id}`)).media;
  m = (await call("PATCH", `/api/media/${id}`, { version: m.version, review: { status: "completed", rating: 3.5 } })).media;
  m = (await call("PATCH", `/api/media/${id}`, { version: m.version, review: { rating: 4.5 } })).media;
  const t1 = new Date().toISOString();
  assert.equal((await call("GET", `/api/media/${id}`)).media.review.rating, 4.5, "current rating is exact");

  const ev = rows(`SELECT kind, source, occurred_at AS at, before_json AS b, after_json AS a FROM history_event WHERE media_id = ? ORDER BY id`, id);
  const ratings = ev.filter((e) => e.kind === "rating_changed").map((e) => [JSON.parse(e.b).rating, JSON.parse(e.a).rating]);
  assert.deepEqual(ratings, [[null, 3.5], [3.5, 4.5]]);
  assert.ok(ev.some((e) => e.kind === "completed"));
  for (const e of ev) {
    assert.equal(e.source, "recorded");
    assert.ok(e.at >= t0 && e.at <= t1, `event time ${e.at} is the real time`);
  }

  // API: today has the change; nothing exists before today.
  const today = t1.slice(0, 10);
  const v = await eco("history.timeline", { zoom: "day", anchor: today });
  const entries = v.days.flatMap((d) => d.entries).filter((e) => e.mediaId === id);
  assert.ok(entries.some((e) => e.detail.includes("3.5★ → 4.5★") && e.basis === "recorded"));
  const past = await eco("history.timeline", { zoom: "custom", from: "2000-01-01", to: "2025-12-31" });
  assert.equal(past.total, 0, "nothing fabricated before the first record");

  // The page says so too.
  const { ctx, p, errors } = await page();
  await p.goto(`${S.base}/history?zoom=day&at=${today}`);
  await p.getByText("Rating changed 3.5★ → 4.5★").first().waitFor();
  assert.ok(await p.getByText("Harbour Lanterns").first().isVisible());
  await p.goto(`${S.base}/history?zoom=year&at=2020-06-01`);
  await p.getByText("Nothing recorded in this range").waitFor();
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("rating intelligence and compare render; forecasts are never saved", async () => {
  const mk = async (title, genres, rating) => {
    const c = await call("POST", "/api/media", { type: "anime", metadata: { title, year: 2021, runtimeMin: 24, genres }, review: rating == null ? { status: "plan" } : { status: "completed", rating } });
    return c.media.id;
  };
  await mk("Star Drift", ["Sci-Fi", "Drama"], 5);
  await mk("Comet Song", ["Sci-Fi"], 4.5);
  await mk("Orbit Kids", ["Sci-Fi", "Comedy"], 4.5);
  await mk("Slow Rain", ["Romance"], 2);
  await mk("Grey Letters", ["Romance"], 2.5);
  const target = await mk("Nebula Road", ["Sci-Fi", "Drama"], null);
  const before = JSON.stringify(rows(`SELECT media_id, rating, status FROM review ORDER BY media_id`));
  const pred = await eco("history.predict", { mediaId: target });
  assert.equal(pred.state, "ok");
  assert.ok(pred.forecast.stars >= 3);

  for (const vp of [{ viewport: { width: 1280, height: 900 } }, { ...devices["iPhone 13"], viewport: { width: 390, height: 844 } }]) {
    const { ctx, p, errors } = await page(vp);
    await p.goto(`${S.base}/insights/ratings`);
    await p.getByRole("heading", { name: "Rating intelligence" }).waitFor();
    await p.getByRole("heading", { name: "Predicted enjoyment" }).waitFor();
    assert.ok(await p.getByText("Nebula Road").first().isVisible());
    assert.ok(await p.getByText("No audience scores with known provenance").isVisible());
    await p.goto(`${S.base}/history/compare`);
    await p.getByRole("heading", { name: "Compare two periods" }).waitFor();
    await p.goto(`${S.base}/history?zoom=lifetime`);
    await p.getByRole("heading", { name: "Monthly snapshots" }).waitFor();
    const overflow = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(overflow <= 1, `no horizontal overflow (${overflow}px)`);
    assert.deepEqual(errors, []);
    await ctx.close();
  }
  assert.equal(JSON.stringify(rows(`SELECT media_id, rating, status FROM review ORDER BY media_id`)), before, "viewing forecasts saved nothing");
  // BACKGROUND_JOBS=off: opening the Time Machine took no snapshot.
  assert.equal(rows(`SELECT COUNT(*) n FROM taste_snapshot`)[0].n, 0);
});
