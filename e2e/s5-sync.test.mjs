// Sprint 05 — Workflow A: offline capture and synchronisation recovery, end to end against a real
// production build. Chromium only (desktop viewport; Chromium is not WebKit, and offline is
// Playwright's network emulation, not a real radio).
// ALL DATA IS FICTIONAL and lives in a fresh temporary DATA_DIR that is deleted afterwards.
// Run: npm run build && node --test --test-concurrency=1 e2e/s5-sync.test.mjs
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { chromium } from "playwright";

const PASSWORD = "e2e-owner-password-123";
const PORT = Number(process.env.S5_SYNC_PORT || 3210);
const root = path.resolve(import.meta.dirname, "..");
let S, browser;

async function login(base) {
  const r = await fetch(`${base}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json", Origin: base }, body: JSON.stringify({ password: PASSWORD }) });
  assert.equal(r.status, 200);
  return r.headers.get("set-cookie").split(";")[0];
}
async function startServer() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "watch-e2e-s5sync-"));
  const proc = spawn(path.join(root, "node_modules/.bin/next"), ["start", "-p", String(PORT)], {
    cwd: root,
    env: { ...process.env, OWNER_PASSWORD: PASSWORD, OWNER_PASSWORD_HASH: "", DATA_DIR: dataDir, COOKIE_SECURE: "false", NODE_ENV: "production", BACKGROUND_JOBS: "off" },
    stdio: "ignore",
  });
  const base = `http://localhost:${PORT}`;
  for (let i = 0; i < 300; i++) {
    try {
      if ((await fetch(`${base}/login`)).ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  return { base, dataDir, proc, cookie: await login(base) };
}
async function call(method, url, body) {
  const r = await fetch(S.base + url, { method, headers: { "Content-Type": "application/json", Cookie: S.cookie, Origin: S.base }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => null);
  if (r.status >= 400) throw new Error(`${method} ${url} → ${r.status} ${JSON.stringify(j)}`);
  return j;
}
const eco = async (action, args = {}) => (await call("POST", "/api/eco", { action, args })).result;
/** Read-only look at the database, for effects no API exposes. */
const rows = (sql, ...args) => {
  const db = new Database(path.join(S.dataDir, "watch.db"), { readonly: true });
  try {
    return db.prepare(sql).all(...args);
  } finally {
    db.close();
  }
};
const count = (sql, ...args) => rows(sql, ...args)[0].n;

async function device() {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce", acceptDownloads: true });
  const [name, value] = S.cookie.split("=");
  await ctx.addCookies([{ name, value, url: S.base }]);
  const p = await ctx.newPage();
  const errors = [];
  p.on("pageerror", (e) => errors.push(String(e)));
  return { ctx, p, errors };
}
/** This device's queue, straight from IndexedDB. */
const queueOf = (p) =>
  p.evaluate(async () => {
    const db = await new Promise((res, rej) => { const r = indexedDB.open("specular-device"); r.onsuccess = () => res(r.result); r.onerror = rej; });
    if (!db.objectStoreNames.contains("queue")) return [];
    return new Promise((res) => { const t = db.transaction("queue").objectStore("queue").getAll(); t.onsuccess = () => res(t.result.map((o) => ({ opId: o.opId, state: o.state, action: o.action, args: o.args, message: o.message, server: o.server }))); });
  });
/** Poll (page.waitForFunction can't await an async predicate). */
async function until(p, fn, what, tries = 150) {
  let last;
  for (let i = 0; i < tries; i++) {
    last = await queueOf(p);
    if (fn(last)) return last;
    await p.waitForTimeout(200);
  }
  assert.fail(`${what} (queue: ${JSON.stringify(last)})`);
}
async function newShow(title, episodes = 5) {
  const show = await call("POST", "/api/media", { type: "tv", metadata: { title, year: 2026 }, review: { status: "watching" }, segments: [{ kind: "season", label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: episodes }] });
  const eps = async () => (await call("GET", `/api/media/${show.media.id}`)).media.segments[0].episodes.sort((a, b) => a.number - b.number);
  const list = await eps();
  await call("PATCH", `/api/media/${show.media.id}/episodes/${list[0].id}`, { state: "watched" });
  return { id: show.media.id, eps, list };
}
/** Open Quick Capture (online), so it knows the next episode, and return that title's row. */
async function openCapture(p, title) {
  await p.goto(S.base + "/queue");
  await p.waitForFunction(() => Boolean(globalThis.__specularQueue));
  await p.locator(".topline").getByRole("button", { name: "Quick capture: log something" }).click();
  const row = p.locator(".cap-list li", { hasText: title });
  await row.waitFor();
  return row;
}

before(async () => {
  S = await startServer();
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  S?.proc.kill();
  if (S?.dataDir) fs.rmSync(S.dataDir, { recursive: true, force: true });
});

test("A1. capture offline → interrupted sync (server applied, reply lost) → retry → 'duplicate': exactly one record, honest states", async () => {
  const show = await newShow("Fictional Tidewater Relay");
  const d = await device();
  const row = await openCapture(d.p, "Fictional Tidewater Relay");
  assert.match(await row.innerText(), /S1 · E2|E2/);

  await d.ctx.setOffline(true);
  await row.getByRole("button", { name: "Done ✓" }).click();
  await d.p.getByText("You're offline: saved on this device").first().waitFor();
  await d.p.locator(".dv-chip", { hasText: "Offline · 1 saved on this device" }).waitFor();
  const [queued] = await queueOf(d.p);
  assert.equal(queued.action, "capture.nextEpisode");
  assert.equal(queued.args.episodeId, show.list[1].id, "the exact episode is pinned at capture time");
  assert.equal(count(`SELECT COUNT(*) n FROM sync_receipt WHERE op_id = ?`, queued.opId), 0, "nothing reached the server while offline");

  // The server processes the request but the reply never arrives.
  let processed = 0;
  await d.p.route("**/api/sync", async (route) => {
    if (processed === 0) {
      await route.fetch(); // reaches the server and is applied…
      processed++;
    }
    await route.abort("connectionreset"); // …but the device never hears back (and stays cut off until we say so)
  });
  await d.ctx.setOffline(false);
  await until(d.p, (q) => q[0]?.state === "failed", "the interrupted op stays on the device as 'failed'");
  assert.ok(processed >= 1);
  assert.equal(count(`SELECT COUNT(*) n FROM episode_assessment WHERE episode_id = ? AND state = 'watched'`, show.list[1].id), 1, "the server did apply it");
  assert.deepEqual(rows(`SELECT status FROM sync_receipt WHERE op_id = ?`, queued.opId).map((r) => r.status), ["applied"]);

  // The device still calls it unsaved, and offers a retry.
  await d.p.goto(S.base + "/studio/devices");
  const op = d.p.locator('.dv-op[data-state="failed"]');
  await op.waitFor();
  assert.match(await op.innerText(), /Saved on this device \(not yet on the server\)/);
  assert.equal(processed, 1, "exactly one request reached the server");
  await d.p.unroute("**/api/sync"); // connection restored
  await op.getByRole("button", { name: "Retry now" }).click();
  await until(d.p, (q) => q[0]?.state === "synced", "the retry is confirmed as saved");
  await d.p.getByTestId("sync-summary").filter({ hasText: "Everything on this device is saved to the server." }).waitFor();
  const history = d.p.locator(".dv-history");
  await history.locator("summary").click();
  assert.match(await history.innerText(), /Saved to the server/);

  // Exactly one intended record, nothing spilled onto the next episode.
  const after = await show.eps();
  assert.equal(after[1].state, "watched");
  assert.equal(after[2].state, "unwatched");
  assert.equal(count(`SELECT COUNT(*) n FROM episode_assessment WHERE episode_id = ?`, show.list[1].id), 1);
  assert.equal(count(`SELECT COUNT(*) n FROM sync_receipt WHERE op_id = ?`, queued.opId), 1);
  // The server's own record shows the real outcome.
  const rec = (await eco("sync.receipts", { filter: "all" })).receipts.find((r) => r.opId === queued.opId);
  assert.equal(rec.status, "applied");
  assert.deepEqual(d.errors, []);
  await d.ctx.close();
});

test("A2. two devices mark the same episode offline: one saves, the other shows a conflict that stays until resolved; one record", async () => {
  const show = await newShow("Fictional Harbour Lanterns");
  const phone = await device();
  const tablet = await device();
  const rowP = await openCapture(phone.p, "Fictional Harbour Lanterns");
  const rowT = await openCapture(tablet.p, "Fictional Harbour Lanterns");
  await phone.ctx.setOffline(true);
  await tablet.ctx.setOffline(true);
  await rowP.getByRole("button", { name: "Done ✓" }).click();
  await rowT.getByRole("button", { name: "Done ✓" }).click();
  await phone.p.getByText("You're offline: saved on this device").first().waitFor();
  await tablet.p.getByText("You're offline: saved on this device").first().waitFor();
  const [tq] = await queueOf(tablet.p);
  assert.equal(tq.args.episodeId, show.list[1].id);

  await phone.ctx.setOffline(false);
  await until(phone.p, (q) => q[0]?.state === "synced", "the first device's capture is saved");
  const serverMark = rows(`SELECT watched_at FROM episode_assessment WHERE episode_id = ?`, show.list[1].id)[0].watched_at;

  await tablet.ctx.setOffline(false);
  const [c] = await until(tablet.p, (q) => q[0]?.state === "conflict", "the second device gets a conflict");
  assert.match(c.message, /already marked watched/);
  assert.equal(c.server.canApplyMine, false, "nothing of it can overwrite the first device's mark");

  // A reload and a re-sync don't turn it into 'saved': it stays a conflict.
  await tablet.p.goto(S.base + "/studio/devices");
  await tablet.p.waitForTimeout(800);
  assert.equal((await queueOf(tablet.p))[0].state, "conflict");
  await tablet.p.locator(".dv-chip", { hasText: "1 not yet on the server" }).waitFor();
  const conflict = tablet.p.locator('.dv-op[data-state="conflict"]');
  await conflict.waitFor();
  assert.match(await conflict.innerText(), /Not applied — needs your choice/);
  assert.match(await conflict.innerText(), /On the server now: Fictional Harbour Lanterns/);
  assert.equal(await conflict.getByRole("button", { name: "Apply mine as a new change" }).count(), 0);
  // The server's page lists it as waiting.
  const open = (await eco("sync.receipts", { filter: "open" })).receipts.filter((r) => r.opId === tq.opId);
  assert.equal(open.length, 1);
  assert.equal(open[0].status, "conflict");

  await conflict.getByRole("button", { name: "Keep the server's version" }).click();
  await until(tablet.p, (q) => q[0]?.state === "resolved", "resolved by keeping the server's version");
  await tablet.p.getByTestId("sync-summary").filter({ hasText: "Everything on this device is saved to the server." }).waitFor();

  assert.equal(count(`SELECT COUNT(*) n FROM episode_assessment WHERE episode_id = ?`, show.list[1].id), 1);
  assert.equal(rows(`SELECT watched_at FROM episode_assessment WHERE episode_id = ?`, show.list[1].id)[0].watched_at, serverMark, "watched time not overwritten");
  assert.equal((await show.eps())[2].state, "unwatched");
  assert.deepEqual(rows(`SELECT status, resolution, resolved_at IS NOT NULL AS r FROM sync_receipt WHERE op_id = ?`, tq.opId), [{ status: "conflict", resolution: "server", r: 1 }]);
  assert.equal((await eco("sync.receipts", { filter: "open" })).receipts.filter((r) => r.opId === tq.opId).length, 0);
  assert.deepEqual([...phone.errors, ...tablet.errors], []);
  await phone.ctx.close();
  await tablet.ctx.close();
});

test("A3. session expires while changes are queued: the queue is kept, you sign in again, and it syncs", async () => {
  const show = await newShow("Fictional Lamplighter Almanac");
  const d = await device();
  const row = await openCapture(d.p, "Fictional Lamplighter Almanac");
  await d.ctx.setOffline(true);
  await row.getByRole("button", { name: "Done ✓" }).click();
  await d.p.getByText("You're offline: saved on this device").first().waitFor();
  const [queued] = await queueOf(d.p);

  await d.ctx.clearCookies(); // the session is gone (expired / signed out elsewhere)
  await d.ctx.setOffline(false);
  const chip = d.p.locator(".dv-chip.auth");
  await chip.waitFor();
  assert.match(await chip.innerText(), /Session ended · sign in to send 1 change/);
  assert.equal((await queueOf(d.p))[0].state, "pending", "kept exactly as it was");
  assert.equal(count(`SELECT COUNT(*) n FROM sync_receipt WHERE op_id = ?`, queued.opId), 0);

  await chip.click();
  await d.p.waitForURL(/\/login/);
  await d.p.locator('input[name="password"]').fill(PASSWORD);
  await d.p.getByRole("button", { name: "Sign in", exact: true }).click();
  await d.p.waitForURL(/\/studio\/devices/);
  await until(d.p, (q) => q[0]?.state === "synced", "synced after signing in again");
  assert.equal((await show.eps())[1].state, "watched");
  assert.equal(count(`SELECT COUNT(*) n FROM episode_assessment WHERE episode_id = ?`, show.list[1].id), 1);
  assert.equal((await show.eps())[2].state, "unwatched");
  assert.deepEqual(d.errors, []);
  await d.ctx.close();
});

test("A4. sign-out with an unsynced change: warned, export offered, then this device's queue and caches are cleared", async () => {
  await newShow("Fictional Quayside Radio");
  const d = await device();
  const row = await openCapture(d.p, "Fictional Quayside Radio");
  await d.ctx.setOffline(true);
  await row.getByRole("button", { name: "Done ✓" }).click();
  await d.p.getByText("You're offline: saved on this device").first().waitFor();
  const [queued] = await queueOf(d.p);
  await d.ctx.setOffline(false);
  await until(d.p, (q) => q[0]?.state === "synced", "synced");
  // Another change, made while sending is impossible, so it stays unsynced while we sign out.
  await d.p.route("**/api/sync", (route) => route.abort("internetdisconnected"));
  await d.p.evaluate(() => globalThis.__specularQueue.enqueue({ opId: "e2e-unsynced-note-0001", deviceId: "e2e-device", action: "capture.note", args: { text: "Fictional note kept on the device", opId: "e2e-unsynced-note-0001", deviceId: "e2e-device" }, createdAt: new Date().toISOString() }));
  await until(d.p, (q) => q.some((o) => o.opId === "e2e-unsynced-note-0001" && (o.state === "pending" || o.state === "failed")), "the note is held on the device");

  await d.p.goto(S.base + "/studio/devices");
  await d.p.getByTestId("sign-out").first().click();
  const sheet = d.p.locator("dialog.sheet[open]");
  await sheet.waitFor();
  assert.match(await sheet.innerText(), /1 change is saved only on this device/);
  const [download] = await Promise.all([d.p.waitForEvent("download"), sheet.getByRole("button", { name: "Export to a file" }).click()]);
  const file = JSON.parse(fs.readFileSync(await download.path(), "utf8"));
  assert.equal(file.format, "specular-unsynced-changes");
  assert.deepEqual(file.ops.map((o) => o.args.text), ["Fictional note kept on the device"]);
  assert.ok(!file.ops.some((o) => o.opId === queued.opId), "only unsynced changes are exported");
  await sheet.getByRole("button", { name: "Sign out and remove it" }).click();
  await d.p.waitForURL(/\/login/);
  const left = await d.p.evaluate(async () => {
    const db = await new Promise((res) => { const r = indexedDB.open("specular-device"); r.onsuccess = () => res(r.result); });
    const n = (s) => new Promise((res) => { const t = db.transaction(s).objectStore(s).count(); t.onsuccess = () => res(t.result); });
    // Whatever the service worker holds after sign-out may only be public build files (the login
    // page's own scripts and styles get cached again as it loads); no shell, no pages, no API data.
    const held = [];
    for (const k of (await caches.keys()).filter((k) => k.startsWith("specular-"))) for (const r of await (await caches.open(k)).keys()) held.push(new URL(r.url).pathname);
    return { queue: await n("queue"), library: await n("library"), private: held.filter((p) => !p.startsWith("/_next/static/") && !p.startsWith("/icons/")) };
  });
  assert.deepEqual(left, { queue: 0, library: 0, private: [] });
  assert.equal(count(`SELECT COUNT(*) n FROM wiki_note WHERE body = 'Fictional note kept on the device'`), 0, "the unsent note never reached the server");
  assert.deepEqual(d.errors, []);
  await d.ctx.close();
});
