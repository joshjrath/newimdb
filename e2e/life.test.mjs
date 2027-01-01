// Sprint 03 life area, end to end against a real production build: planner, services,
// together and notifications. Fictional data only, in a fresh temporary folder.
// Run: npm run build && node --test e2e/life.test.mjs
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
let S;
let browser;

before(async () => {
  const port = 4000 + Math.floor(Math.random() * 2000);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "watch-e2e-life-"));
  const proc = spawn(path.join(root, "node_modules/.bin/next"), ["start", "-p", String(port)], {
    cwd: root,
    env: { ...process.env, OWNER_PASSWORD_HASH: hash, DATA_DIR: dataDir, COOKIE_SECURE: "false", NODE_ENV: "production", BACKGROUND_JOBS: "off" },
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
  S = { base, dataDir, proc, cookie: r.headers.get("set-cookie").split(";")[0] };
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  S?.proc.kill();
});

async function call(method, url, body) {
  const r = await fetch(S.base + url, { method, headers: { "Content-Type": "application/json", Cookie: S.cookie, Origin: S.base }, body: body ? JSON.stringify(body) : undefined });
  const json = await r.json().catch(() => null);
  if (r.status >= 400) throw new Error(`${method} ${url} → ${r.status} ${JSON.stringify(json)}`);
  return json;
}
const eco = async (action, args) => (await call("POST", "/api/eco", { action, args })).result;
const rows = (sql) => {
  const db = new Database(path.join(S.dataDir, "watch.db"), { readonly: true });
  try {
    return db.prepare(sql).all();
  } finally {
    db.close();
  }
};
const ids = {};

test("setup: fictional titles in the queue", async () => {
  ids.film = (await call("POST", "/api/media", { type: "movie", metadata: { title: "Lighthouse Letters", year: 2020, runtimeMin: 100 } })).media.id;
  ids.game = (await call("POST", "/api/media", { type: "game", metadata: { title: "Moss Engine", year: 2022 } })).media.id;
  await eco("queue.add", { mediaId: ids.film, lane: "up_next" });
  await eco("queue.add", { mediaId: ids.game, lane: "high" });
});

test("planner: suggestions write nothing; approving is idempotent and undoable", async () => {
  const before = rows("SELECT COUNT(*) n FROM plan_event")[0].n;
  const p = await eco("planner.plan", { mode: "tonight", budgetMin: 180 });
  assert.equal(p.state, "ok");
  assert.equal(rows("SELECT COUNT(*) n FROM plan_event")[0].n, before, "suggesting never writes");
  const game = p.steps.find((s) => s.card.mediaId === ids.game);
  assert.equal(game.duration.basis, "unknown", "no invented game length");
  assert.equal(game.duration.minutes, null);
  const steps = p.steps.filter((s) => s.on).map((s) => ({ mediaId: s.card.mediaId, on: s.on, what: s.what, minutes: s.duration.minutes, kind: s.kind, startTime: s.startTime, spaceId: s.spaceId }));
  const a = await eco("planner.approve", { mode: "tonight", steps });
  const b = await eco("planner.approve", { mode: "tonight", steps });
  assert.equal(a.created.length, steps.length);
  assert.equal(b.created.length, 0, "no duplicates on a second approval");
  const u = await eco("planner.unapprove", { created: a.created });
  assert.equal(u.removed, steps.length);
  assert.equal(rows("SELECT COUNT(*) n FROM plan_event")[0].n, before);
});

test("services: no combined total without rates; no cancel/renew actions", async () => {
  await eco("service.save", { name: "Fable Stream", category: "streaming", costCents: 1000, currency: "USD", billing: "monthly" });
  await eco("service.save", { name: "Nordic Reads", category: "reading", costCents: 9000, currency: "SEK", billing: "monthly" });
  let s = await eco("services.insight", {});
  assert.equal(s.combined, null);
  await eco("services.rate", { currency: "SEK", base: "USD", rate: 0.1 });
  s = await eco("services.insight", {});
  assert.deepEqual(s.combined, { currency: "USD", monthlyCents: 1900, annualCents: 22800 });
  const r = await fetch(S.base + "/api/eco", { method: "POST", headers: { "Content-Type": "application/json", Cookie: S.cookie, Origin: S.base }, body: JSON.stringify({ action: "services.cancel", args: {} }) });
  assert.ok(r.status >= 400, "there is no cancel action");
});

test("together: slots and shared plan stay in the space", async () => {
  const sp = await eco("space.create", { name: "Porch Club", members: ["Kit"] });
  await eco("space.item", { id: sp.id, mediaId: ids.film, list: "watchlist" });
  await eco("together.slotAdd", { spaceId: sp.id, weekday: new Date().getDay(), startMin: 19 * 60, endMin: 22 * 60 });
  const t = await eco("together.insight", { spaceId: sp.id });
  assert.equal(t.state, "ok");
  assert.equal(t.next.steps[0].spaceId, sp.id);
  assert.match(t.rules.join(" "), /never taken to mean/);
});

test("notifications: off by default, then opt-in, deduplicated", async () => {
  assert.equal((await eco("notify.check", {})).status, "disabled");
  await eco("notify.prefs", { enabled: true, quietStart: "00:00", quietEnd: "00:00" });
  await eco("notify.check", {});
  const n1 = rows("SELECT COUNT(*) n FROM notification")[0].n;
  await eco("notify.check", {});
  assert.equal(rows("SELECT COUNT(*) n FROM notification")[0].n, n1, "dedup by key");
});

test("pages render and fit a phone", async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  await page.goto(`${S.base}/login`);
  await page.fill("input[name=password]", PASSWORD);
  await page.click("button[type=submit]");
  await page.waitForURL(`${S.base}/`);
  for (const url of ["/queue", "/services", "/together", "/notifications", "/studio/settings"]) {
    const res = await page.goto(S.base + url);
    assert.equal(res.status(), 200, url);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(overflow <= 1, `${url} overflows by ${overflow}px`);
  }
  await page.goto(S.base + "/queue");
  await page.getByRole("button", { name: "Suggest a plan" }).click();
  await page.waitForSelector(".lp-result, .lp-empty");
  await ctx.close();
});
