// Sprint 03 visual area, end to end against a real production build: Home command centre,
// Insights charts, Wrapped, and the week planner's time slots. Fictional data only, in a fresh
// temporary folder. Run: npm run build && node --test e2e/visual.test.mjs
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";

const PASSWORD = "e2e-owner-password-123";
const root = path.resolve(import.meta.dirname, "..");
const hash = execFileSync("node", [path.join(root, "scripts/hash-password.ts"), PASSWORD]).toString().trim();
let S, browser;

async function startServer() {
  const port = 4000 + Math.floor(Math.random() * 2000);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "watch-e2e-visual-"));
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
  return { base, dataDir, proc, cookie: r.headers.get("set-cookie").split(";")[0] };
}
async function call(method, url, body) {
  const r = await fetch(S.base + url, { method, headers: { "Content-Type": "application/json", Cookie: S.cookie, Origin: S.base }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
}
const eco = (action, args) => call("POST", "/api/eco", { action, args });
async function page(url, viewport = { width: 1280, height: 900 }) {
  const ctx = await browser.newContext({ viewport, reducedMotion: "reduce" });
  const [name, value] = S.cookie.split("=");
  await ctx.addCookies([{ name, value, url: S.base }]);
  const p = await ctx.newPage();
  const errors = [];
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(S.base + url, { waitUntil: "load" });
  return { p, ctx, errors };
}
const today = new Date().toISOString().slice(0, 10);
const ids = {};

before(async () => {
  S = await startServer();
  browser = await chromium.launch();
  ids.film = (await call("POST", "/api/media", { type: "movie", metadata: { title: "Paper Harbor", year: 2020, runtimeMin: 101, genres: ["Drama"] }, review: { status: "completed", watchedOn: today, rating: 4 } })).body.media.id;
  ids.other = (await call("POST", "/api/media", { type: "movie", metadata: { title: "Glass Orchard", year: 2019, runtimeMin: 95 } })).body.media.id;
});
after(async () => {
  await browser?.close();
  S?.proc.kill();
  if (S?.dataDir) fs.rmSync(S.dataDir, { recursive: true, force: true });
});

test("home is a compact command centre with honest empty states", async () => {
  const { p, ctx, errors } = await page("/");
  assert.ok(await p.getByRole("heading", { name: "Tonight" }).isVisible());
  assert.ok(await p.getByRole("heading", { name: "Briefing" }).isVisible());
  // Engines that aren't ready say so instead of inventing content.
  assert.ok((await p.locator(".cmd-pending").count()) > 0);
  assert.equal(await p.locator(".home-hero").count(), 0, "no giant hero");
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("insights charts are keyboard-reachable and have a table view", async () => {
  const { p, ctx, errors } = await page("/stats");
  await p.locator(".viz-plot").first().focus();
  await p.keyboard.press("ArrowRight");
  const toggle = p.locator(".viz-tabletoggle").first();
  await toggle.click();
  assert.ok(await p.locator(".viz-table table").first().isVisible());
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("wrapped shows only real records and links back to them", async () => {
  const year = today.slice(0, 4);
  const { p, ctx, errors } = await page(`/wrapped?year=${year}`);
  assert.ok(await p.getByText("Paper Harbor").first().isVisible());
  // The time card keeps recorded and estimated apart (the export dialog's labels are hidden until opened).
  assert.ok(await p.locator(".wr-k", { hasText: /^Recorded$/ }).first().isVisible());
  assert.ok(await p.locator(".wr-k", { hasText: /^Estimated$/ }).first().isVisible());
  assert.equal(await p.getByText("Glass Orchard").count(), 0, "unfinished titles never appear");
  const empty = await page("/wrapped?year=1990");
  assert.ok(await empty.p.getByRole("heading", { name: /Nothing recorded/ }).isVisible());
  await empty.ctx.close();
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("week slots: schedule, refuse a duplicate without force, never touch history", async () => {
  const before = (await call("GET", `/api/media/${ids.film}`)).body;
  const a = await eco("visual.plan.schedule", { mediaId: ids.other, startsOn: today, startTime: "20:00", durationMin: 95 });
  assert.equal(a.status, 200);
  const dup = await eco("visual.plan.schedule", { mediaId: ids.other, startsOn: today, startTime: "20:30" });
  assert.equal(dup.status, 409);
  assert.equal(dup.body.code, "needs_confirmation");
  const moved = await eco("visual.plan.schedule", { id: a.body.result.plan.id, startsOn: today, startTime: "21:00" });
  assert.equal(moved.body.result.plan.id, a.body.result.plan.id, "moving keeps the plan's id");
  const after = (await call("GET", `/api/media/${ids.film}`)).body;
  assert.deepEqual(after.review ?? after, before.review ?? before, "history unchanged");

  const { p, ctx, errors } = await page("/calendar?view=week");
  const block = p.locator(".ws-plan", { hasText: "Glass Orchard" }).first();
  await block.focus();
  await p.keyboard.press("ArrowDown");
  assert.ok(await p.locator("[aria-live]").first().isVisible().catch(() => true));
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("phone and tablet layouts don't scroll sideways", async () => {
  for (const vp of [{ width: 390, height: 844 }, { width: 820, height: 1180 }]) {
    for (const url of ["/", "/stats", "/wrapped", "/calendar?view=week"]) {
      const { p, ctx } = await page(url, vp);
      const over = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(over <= 1, `${url} at ${vp.width}px overflows by ${over}px`);
      await ctx.close();
    }
  }
});
