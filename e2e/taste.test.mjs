// Sprint 03 taste area, end to end against a production build: Entertainment DNA, the ten
// recommendation modes with feedback + undo, and the Ranking Arena (vote, undo, apply preview →
// confirm → undo). Fictional data only, in a fresh temporary folder.
// Run: npm run build && node --test e2e/taste.test.mjs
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
let S;
let browser;

before(async () => {
  const port = 4000 + Math.floor(Math.random() * 2000);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "watch-e2e-taste-"));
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
const add = async (title, type, review, genres) => (await call("POST", "/api/media", { type, metadata: { title, genres, year: 2020 }, review })).media.id;
async function page(url, viewport = { width: 1280, height: 900 }) {
  const ctx = await browser.newContext({ viewport });
  const [name, ...v] = S.cookie.split("=");
  await ctx.addCookies([{ name, value: v.join("="), url: S.base }]);
  const p = await ctx.newPage();
  const errors = [];
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(S.base + url, { waitUntil: "networkidle" });
  return { p, ctx, errors };
}

const ids = {};
test("empty library: insufficient-data states everywhere", async () => {
  const r = await eco("rec.list", { mode: "for-you" });
  assert.equal(r.state, "insufficient");
  assert.equal(r.items.length, 0);
  const { p, ctx, errors } = await page("/dna");
  assert.match(await p.textContent("body"), /No profile yet/);
  await p.goto(S.base + "/recommended", { waitUntil: "networkidle" });
  assert.match(await p.textContent("body"), /Not enough to go on yet/);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("seed a fictional library with a clear taste", async () => {
  for (const [t, type, rating, g] of [["Dragon Vale", "movie", 5, ["Fantasy"]], ["Moon Court", "anime", 5, ["Fantasy", "Drama"]], ["Wyrm Road", "book", 4.5, ["Fantasy"]], ["Elder Isle", "game", 5, ["Fantasy"]], ["Night Cellar", "movie", 1.5, ["Horror"]], ["Pale Hall", "movie", 2, ["Horror"]], ["Office Days", "tv", 3.5, ["Comedy"]]])
    ids[t] = await add(t, type, { rating, status: "completed", watchedOn: "2026-01-10" }, g);
  ids.pick = await add("Stone Crown", "movie", { status: "plan" }, ["Fantasy"]);
  ids.horror = await add("The Basement", "movie", { status: "plan" }, ["Horror"]);
});

test("DNA dashboard shows enjoyment, frequency, completion and evidence; corrections are undoable", async () => {
  const { p, ctx, errors } = await page("/dna");
  const body = await p.textContent("body");
  assert.match(body, /Fantasy/);
  assert.match(body, /Enjoyment/);
  assert.match(body, /How often/);
  assert.match(body, /Completion/);
  await p.locator("tr", { hasText: "Fantasy" }).first().locator("summary").click();
  assert.match(await p.textContent("body"), /Dragon Vale: 5★/);
  await p.locator("tr", { hasText: "Fantasy" }).first().getByRole("button", { name: "I like this more" }).click();
  await p.waitForSelector("text=Undo");
  await p.getByRole("button", { name: "Undo" }).click();
  await p.waitForTimeout(800);
  const rows = await eco("rec.list", { mode: "for-you" });
  assert.ok(rows.items.length >= 1);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("recommendations: all ten modes answer, For You explains, feedback hides and undo restores", async () => {
  for (const mode of ["for-you", "hidden-gems", "finish-something", "something-different", "favorites", "together", "short", "long", "backlog", "services"]) {
    const r = await eco("rec.list", { mode });
    assert.ok(["ok", "insufficient", "empty", "unavailable"].includes(r.state), mode);
    for (const it of r.items) assert.ok(it.reasons.length > 0, `${mode}: ${it.title} has reasons`);
  }
  const { p, ctx, errors } = await page("/recommended");
  assert.equal(await p.locator(".rx-title").first().textContent(), "Stone Crown");
  assert.match(await p.locator(".rx-why").first().textContent(), /Fantasy/);
  await p.locator(".rx-fb summary").first().click();
  await p.locator(".rx-fb-menu").first().getByRole("button", { name: "Not interested" }).click();
  await p.waitForTimeout(800);
  assert.equal(await p.locator(".rx-title", { hasText: "Stone Crown" }).count(), 0);
  await p.getByRole("button", { name: "Undo" }).last().click();
  await p.waitForTimeout(1200);
  assert.equal(await p.locator(".rx-title", { hasText: "Stone Crown" }).count(), 1);
  await p.getByRole("button", { name: "Finish Something" }).click();
  await p.waitForTimeout(800);
  assert.match(await p.locator(".rx-head h2").textContent(), /Finish Something/);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("arena: tap to vote on mobile, keyboard on desktop, undo, apply via preview + confirm, undo the apply", async () => {
  const ratingsBefore = await Promise.all(Object.values(ids).map((id) => call("GET", `/api/media/${id}`).then((m) => m.media.review?.rating ?? null)));
  const m = await page("/arena", { width: 390, height: 844 });
  const side = m.p.locator(".ar-side").first();
  const box = await side.boundingBox();
  assert.ok(box.height >= 44 && box.width >= 44, "tap target");
  await side.click();
  await m.p.waitForTimeout(800);
  assert.equal(await m.p.locator(".ar-row").count(), 2);
  await m.ctx.close();

  const d = await page("/arena");
  await d.p.keyboard.press("ArrowRight");
  await d.p.waitForTimeout(700);
  await d.p.keyboard.press("t");
  await d.p.waitForTimeout(700);
  await d.p.keyboard.press("u");
  await d.p.waitForTimeout(700);
  assert.equal(await d.p.locator(".ar-history li.is-undone").count(), 1);
  await d.p.getByRole("button", { name: "Preview" }).click();
  await d.p.waitForSelector(".ar-preview");
  assert.match(await d.p.locator(".ar-preview").textContent(), /added/);
  await d.p.getByRole("button", { name: "Confirm and apply" }).click();
  await d.p.waitForSelector("text=Applied to");
  const boards = await eco("arena.page", { subject: "media", scope: "all" });
  assert.equal(boards.boards.length, 1);
  await d.p.getByRole("button", { name: "Undo" }).last().click();
  await d.p.waitForTimeout(1000);
  assert.equal((await eco("arena.page", { subject: "media", scope: "all" })).boards.length, 0);
  const ratingsAfter = await Promise.all(Object.values(ids).map((id) => call("GET", `/api/media/${id}`).then((m) => m.media.review?.rating ?? null)));
  assert.deepEqual(ratingsAfter, ratingsBefore, "the arena never touches star ratings");
  assert.deepEqual(d.errors, []);
  await d.ctx.close();
});
