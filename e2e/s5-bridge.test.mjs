// Sprint 05 Ecosystem Bridge workflows, end to end against a real production build:
//  F. approved (synthetic) Ash HQ availability influences a planner suggestion; revoking stops it.
//  G. approve a research suggestion, a synthetic Specular HQ counterpart syncs it; no assignment,
//     schedule, publishing or anything else is created.
//  I. revoking a permission with queued events cancels them, and the UI shows them as cancelled.
// The counterparts are SYNTHETIC: this test plays Ash HQ and Specular HQ itself, over the real
// bridge HTTP endpoints with real tokens and signatures. No real app is contacted.
// Browser checks: Chromium only (desktop, and iPhone-sized EMULATION 390x844 — not WebKit).
// ALL DATA IS FICTIONAL and lives in a temporary DATA_DIR deleted afterwards.
// Run: npm run build && node --test --test-concurrency=1 e2e/s5-bridge.test.mjs
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { chromium, devices } from "playwright";

const PASSWORD = "e2e-owner-password-123";
const root = path.resolve(import.meta.dirname, "..");
const hash = execFileSync("node", [path.join(root, "scripts/hash-password.ts"), PASSWORD]).toString().trim();
const SHOTS = process.env.E2E_SHOTS_DIR || null; // optional: where to save screenshots
let S, browser;

async function startServer() {
  const port = Number(process.env.E2E_PORT || 3220 + Math.floor(Math.random() * 10));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "watch-e2e-s5bridge-"));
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
async function raw(method, url, body) {
  const r = await fetch(S.base + url, { method, headers: { "Content-Type": "application/json", Cookie: S.cookie, Origin: S.base }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
}
async function call(method, url, body) {
  const r = await raw(method, url, body);
  if (r.status >= 400) throw new Error(`${method} ${url} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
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
const count = (sql, ...args) => rows(sql, ...args)[0].n;

/** A synthetic counterpart app (Ash HQ or Specular HQ) speaking the provisional protocol. */
function counterpart(app, token) {
  const key = crypto.createHash("sha256").update(token).digest("hex");
  // Bridge endpoints require HTTPS in production; this server is plain HTTP on localhost, so the
  // requests carry the header a TLS-terminating proxy would add.
  const H = { authorization: `Bearer ${token}`, "x-bridge-protocol": "0.1", "x-forwarded-proto": "https" };
  const signed = (body) => {
    const ts = String(Math.floor(Date.now() / 1000));
    const nonce = crypto.randomBytes(16).toString("base64url");
    return { ...H, "content-type": "application/json", "x-bridge-timestamp": ts, "x-bridge-nonce": nonce, "x-bridge-signature": "sha256=" + crypto.createHmac("sha256", key).update(`${ts}.${nonce}.${body}`).digest("hex") };
  };
  return {
    async send(resource, id, data) {
      const ev = { protocol: "0.1", event_id: `${app}-${crypto.randomUUID()}`, type: "upsert", resource, resource_id: id, origin_app: app, lineage: [app], occurred_at: new Date().toISOString(), tz: "UTC", schema_version: "1", version: new Date().toISOString(), data };
      const body = JSON.stringify(ev);
      const r = await fetch(`${S.base}/api/bridge/v1/events`, { method: "POST", headers: signed(body), body });
      const j = await r.json();
      assert.equal(r.status, 200, JSON.stringify(j));
      // Per-event acknowledgement: this event, this exact content, an outcome.
      assert.equal(j.eventId, ev.event_id);
      assert.equal(j.payloadHash, crypto.createHash("sha256").update(body).digest("hex"));
      return j;
    },
    async feed(resource, q = {}) {
      const r = await fetch(`${S.base}/api/bridge/v1/feeds/${resource}?${new URLSearchParams(q)}`, { headers: H });
      return { status: r.status, body: await r.json() };
    },
    async ack(resource, checkpoint) {
      const body = JSON.stringify({ checkpoint });
      const r = await fetch(`${S.base}/api/bridge/v1/feeds/${resource}/ack`, { method: "POST", headers: signed(body), body });
      return r.status;
    },
  };
}
const hhmm = (d) => `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
const futureDay = (days) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
async function ctx(opts = {}) {
  const c = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce", ...opts });
  const [name, value] = S.cookie.split("=");
  await c.addCookies([{ name, value, url: S.base }]);
  return c;
}
const IPHONE = { ...devices["iPhone 13"], viewport: { width: 390, height: 844 } };
const shot = async (page, name) => SHOTS && page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });
const ids = {};

before(async () => {
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  S = await startServer();
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  S?.proc.kill();
  if (S?.dataDir) fs.rmSync(S.dataDir, { recursive: true, force: true });
});

// ------------------------------------------------------------------------------------------------
test("F. approved synthetic Ash HQ availability shapes a planner suggestion; revoking stops it at once", async () => {
  const film = (await call("POST", "/api/media", { type: "movie", metadata: { title: "Fictional Lantern Harbour", year: 2026, runtimeMin: 104 } })).media;
  await eco("queue.add", { mediaId: film.id });
  const conn = await eco("bridge.create", { app: "ash_hq", label: "Fictional Ash HQ (synthetic)" });
  ids.ash = conn.connection.id;
  ids.ashToken = conn.token;
  const ash = counterpart("ash_hq", conn.token);

  // Without the permission the window is refused and nothing influences the planner.
  const now = new Date();
  const win = { start: hhmm(new Date(now.getTime() - 5 * 60_000)), end: hhmm(new Date(now.getTime() + 150 * 60_000)), tz: "UTC", valid_until: new Date(now.getTime() + 86_400_000).toISOString().replace(/\.\d+Z$/, "Z") };
  const refused = await ash.send("leisure_window", "ash-lw-e2e", win);
  assert.equal(refused.outcome, "rejected");
  assert.equal((await eco("planner.plan", { mode: "tonight" })).ecosystem, undefined);

  await eco("bridge.scope", { id: ids.ash, scope: "life.leisure_windows.read", granted: true });
  assert.equal((await ash.send("leisure_window", "ash-lw-e2e", win)).outcome, "accepted");
  const plansBefore = count(`SELECT COUNT(*) n FROM plan_event`);
  const p = await eco("planner.plan", { mode: "tonight" });
  assert.ok(p.ecosystem, "hint present while authorised");
  assert.equal(p.ecosystem.size, "long");
  assert.equal(p.ecosystem.suggestion.title, "Fictional Lantern Harbour");
  assert.equal(p.ecosystem.suggestionOnly, true);
  assert.match(p.ecosystem.note, /nothing is added to your calendar/);

  // The planner UI shows it, labelled as coming from Ash HQ.
  const c = await ctx();
  const page = await c.newPage();
  await page.goto(`${S.base}/queue`);
  await page.getByRole("button", { name: "Suggest a plan" }).click();
  const hint = page.getByTestId("leisure-hint");
  await hint.waitFor();
  assert.match(await hint.innerText(), /Fictional Lantern Harbour/);
  assert.match(await hint.innerText(), /Ash HQ/);
  await shot(page, "bridge-planner-leisure-hint");

  // Revoke just that permission (not the connection): the hint disappears on the next request.
  await eco("bridge.scope", { id: ids.ash, scope: "life.leisure_windows.read", granted: false });
  assert.equal((await eco("planner.plan", { mode: "tonight" })).ecosystem, undefined);
  assert.deepEqual((await eco("bridge.leisure")).windows, []);
  await page.reload();
  await page.getByRole("button", { name: "Suggest a plan" }).click();
  await page.locator(".lp-result, .lp-empty").first().waitFor();
  assert.equal(await page.getByTestId("leisure-hint").count(), 0);
  // The copy is kept as a retained historical copy (default retention), not used.
  const copies = await eco("bridge.copiesState", { id: ids.ash });
  assert.equal(copies.counts.retained, 1);
  assert.equal(copies.counts.active, 0);
  assert.equal(count(`SELECT COUNT(*) n FROM plan_event`), plansBefore, "no calendar commitments created");
  await c.close();
});

// ------------------------------------------------------------------------------------------------
test("G. approved research reaches a synthetic Specular HQ; no assignment, schedule or publishing anywhere", async () => {
  const movie = (await call("POST", "/api/media", { type: "movie", metadata: { title: "Fictional Starwell Rising", year: 2027 } })).media;
  const fr = await eco("franchise.create", { name: "Fictional Starwell Saga", mediaIds: [movie.id] });
  await eco("release.add", { mediaId: movie.id, kind: "cinema", title: "Fictional premiere", date: futureDay(200), precision: "day", status: "scheduled" });
  const conn = await eco("bridge.create", { app: "specular_hq", label: "Fictional Specular HQ (synthetic)" });
  ids.hq = conn.connection.id;
  for (const scope of ["entertainment.research.read", "business.research_requests.read"]) await eco("bridge.scope", { id: ids.hq, scope, granted: true });
  const hq = counterpart("specular_hq", conn.token);
  await hq.send("research_request", "shq-rr-e2e", { topic: "Fictional Starwell Saga", priority: "high", detail: "Fictional: audience research" });

  const snapshot = () => ({
    plans: count(`SELECT COUNT(*) n FROM plan_event`),
    notifications: count(`SELECT COUNT(*) n FROM notification`),
    queue: count(`SELECT COUNT(*) n FROM queue_item`),
    goals: count(`SELECT COUNT(*) n FROM goal`),
  });
  const before = snapshot();

  // Approve in the UI.
  const c = await ctx();
  const page = await c.newPage();
  await page.goto(`${S.base}/studio/connections`);
  const work = page.locator("section.bx-work");
  assert.match(await work.innerText(), /Research request:\s*Fictional Starwell Saga/);
  await page.getByRole("button", { name: "Approve for Specular HQ" }).click();
  await page.getByRole("button", { name: "Withdraw" }).waitFor();
  await shot(page, "bridge-research-approved");
  await c.close();

  // The synthetic Specular HQ syncs: snapshot → checkpoint → acknowledge.
  const snap = await hq.feed("research", { mode: "snapshot" });
  assert.equal(snap.status, 200);
  const approved = snap.body.items.filter((i) => i.type === "approved_research");
  assert.equal(approved.length, 1);
  assert.equal(approved[0].data.franchise, "Fictional Starwell Saga");
  for (const k of ["assignment", "deadline", "schedule"]) assert.equal(approved[0].data[k], null, k);
  assert.equal(approved[0].data.action, "none");
  assert.doesNotMatch(JSON.stringify(snap.body), /"rating"|review|journal/i);
  assert.ok(snap.body.end_of_feed && snap.body.checkpoint);
  assert.equal(await hq.ack("research", snap.body.checkpoint), 200);
  const changes = await hq.feed("research", { mode: "changes", since: "acked" });
  assert.equal(changes.status, 200);

  // A signed notice was queued for Specular HQ (delivery needs its address and token, which this test doesn't configure).
  const hist = await eco("bridge.events", { id: ids.hq });
  assert.ok(hist.items.some((e) => e.resource === "research" && e.direction === "out" && e.type === "upsert"));
  assert.deepEqual(snapshot(), before, "nothing created: no plan, notification, queue item or goal");
  // Specular HQ can never read personal feeds.
  for (const r of ["activity", "memories", "journal_excerpt"]) assert.equal((await hq.feed(r)).status, 403, r);
  assert.ok(fr.id);
});

// ------------------------------------------------------------------------------------------------
test("I. revoking a permission cancels queued events; the UI shows them as cancelled", async () => {
  await eco("bridge.scope", { id: ids.ash, scope: "entertainment.memories.read", granted: true });
  const mem = await eco("memory.create", { title: "Fictional night at the Lantern Fair", body: "Fictional body.", kind: "memory" });
  await eco("memory.share", { id: mem.id, approved: true, confirm: true });
  const pending = await eco("bridge.events", { id: ids.ash, filter: "waiting" });
  assert.equal(pending.items.filter((e) => e.resource === "memories").length, 1);

  const c = await ctx(IPHONE);
  const page = await c.newPage();
  await page.goto(`${S.base}/studio/connections`);
  const card = page.locator(`section[data-connection="${ids.ash}"]`);
  await card.getByRole("button", { name: "Manage" }).click();
  const sw = card.locator("label.bx-scope", { hasText: "entertainment.memories.read" }).locator("input");
  await sw.click({ force: true }); // controlled input: flips once the server confirms
  await page.getByText(/1 queued event cancelled \(never sent\)/).waitFor();
  await card.getByRole("tab", { name: "Sync history" }).click();
  await card.getByRole("button", { name: "Cancelled / suspended" }).click();
  const row = card.locator(".bx-ev.s-cancelled").first();
  await row.waitFor();
  assert.match(await row.innerText(), /cancelled/i);
  assert.match(await row.innerText(), /revoked before delivery/);
  const o = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
  assert.ok(o.sw <= o.iw + 1, `no horizontal overflow on a phone-sized screen (${o.sw} > ${o.iw})`);
  await shot(page, "bridge-cancelled-events-mobile");
  await c.close();

  const db = rows(`SELECT status, error FROM bridge_event WHERE connection_id = ? AND resource = 'memories' AND direction = 'out'`, ids.ash);
  assert.deepEqual(db.map((r) => r.status), ["cancelled"]);
  // The connection card counts it.
  const st = await eco("bridge.status");
  assert.equal(st.connections.find((x) => x.id === ids.ash).queue.cancelled, 1);
});
