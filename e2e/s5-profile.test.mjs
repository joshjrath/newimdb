// Sprint 05 journal area, end to end against a real production build.
//   Workflow E — Entertainment Profile: build a profile, share it selectively through an unlisted
//   link, inspect it as a COMPLETELY UNAUTHENTICATED browser context (page HTML, headers, direct
//   URLs, id guessing), revoke the link, toggle public mode and indexing.
//   Workflow C (journal part) — from a title page, write a journal entry linked to a character and
//   a moment.
// Browser checks run in Chromium only (desktop, and iPhone-sized EMULATION at 390x844 — viewport,
// touch and user agent; not WebKit, not a physical device).
// ALL DATA IS FICTIONAL and lives in a fresh temporary DATA_DIR deleted afterwards.
// Run: npm run build && node --test --test-concurrency=1 e2e/s5-profile.test.mjs
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, devices } from "playwright";

const PASSWORD = "e2e-owner-password-123";
const root = path.resolve(import.meta.dirname, "..");
const hash = execFileSync("node", [path.join(root, "scripts/hash-password.ts"), PASSWORD]).toString().trim();
const SHOTS = process.env.E2E_SHOTS_DIR || null; // optional: where to save screenshots
let S, browser;

async function startServer() {
  const port = 3250 + Math.floor(Math.random() * 10);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "watch-e2e-s5jr-"));
  const proc = spawn(path.join(root, "node_modules/.bin/next"), ["start", "-p", String(port)], {
    cwd: root,
    env: { ...process.env, OWNER_PASSWORD_HASH: hash, DATA_DIR: dataDir, COOKIE_SECURE: "false", NODE_ENV: "production", BACKGROUND_JOBS: "off", PORT: String(port) },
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
/** A request with NO cookie at all (an anonymous visitor). Redirects are not followed. */
const anon = (url, init = {}) => fetch(S.base + url, { redirect: "manual", ...init });

// A valid 1×1 PNG (the upload endpoint checks magic bytes).
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
async function upload() {
  const fd = new FormData();
  fd.append("file", new Blob([PNG], { type: "image/png" }), "x.png");
  const r = await fetch(`${S.base}/api/uploads`, { method: "POST", headers: { Cookie: S.cookie, Origin: S.base }, body: fd });
  assert.equal(r.status, 200);
  return (await r.json()).url;
}

const SECRET = {
  privateReview: "FICTIONAL-SECRET-PRIVATE-REVIEW",
  journal: "FICTIONAL-SECRET-JOURNAL-TEXT",
  characterNote: "FICTIONAL-SECRET-CHARACTER-NOTE",
  listNote: "FICTIONAL-SECRET-LIST-NOTE",
  memory: "FICTIONAL-SECRET-MEMORY",
  hiddenCharacter: "Fictional Secret Traitor",
};
const ids = {};

function scanForPrivate(text, where) {
  for (const [k, v] of Object.entries(SECRET)) assert.ok(!text.includes(v), `${where}: leaked ${k}`);
  assert.ok(!text.includes(ids.journalUpload), `${where}: leaked the journal attachment URL`);
  assert.ok(!/\/api\/uploads\//.test(text), `${where}: exposes an /api/uploads URL`);
  assert.ok(!/\/api\/eco/.test(text), `${where}: references the owner API`);
  assert.ok(!text.includes(ids.avatarUpload), `${where}: exposes the raw avatar upload name`);
}

before(async () => {
  S = await startServer();
  browser = await chromium.launch();
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
});
after(async () => {
  await browser?.close();
  S?.proc.kill();
  if (S?.dataDir) fs.rmSync(S.dataDir, { recursive: true, force: true });
});

test("E0. seed fictional library with private records that must never leak", async () => {
  const shown = await call("POST", "/api/media", { type: "movie", metadata: { title: "Fictional Lantern Road", year: 2021 }, review: { rating: 5, status: "completed" } });
  ids.shown = shown.media.id;
  const reviewed = await call("POST", "/api/media", { type: "movie", metadata: { title: "Fictional Quiet Harbour", year: 2019 }, review: { rating: 4.5, status: "completed", body: "A gentle film I'm happy to share." } });
  ids.reviewed = reviewed.media.id;
  const priv = await call("POST", "/api/media", { type: "movie", metadata: { title: "Fictional Private Picture" }, review: { rating: 2, status: "completed", body: SECRET.privateReview } });
  ids.private = priv.media.id;
  const anime = await call("POST", "/api/media", { type: "anime", metadata: { title: "Fictional Tide Academy", year: 2024 }, review: { status: "watching" }, segments: [{ kind: "season", label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: 12 }] });
  ids.anime = anime.media.id;
  const hero = await eco("character.add", { name: "Fictional Captain Mira" });
  ids.hero = hero.id;
  await eco("character.rate", { id: ids.hero, rating: 5 });
  const traitor = await eco("character.add", { name: SECRET.hiddenCharacter, mediaId: ids.anime, role: "antagonist", firstSort: 11 });
  ids.traitor = traitor.id;
  // Journal entry with an attachment, a memory and a note: all private.
  ids.journalUpload = await upload();
  const j = await eco("journal.create", { title: "Private night", body: SECRET.journal, datePrecision: "day", entryDate: "2026-04-02" });
  await eco("journal.attach", { entryId: j.id, url: ids.journalUpload });
  await eco("memory.create", { title: SECRET.memory });
  const moment = await eco("moment.create", { mediaId: ids.anime, title: "Fictional harbour farewell", spoiler: "none" });
  ids.moment = moment.id;
});

test("E1. owner builds a profile and shares selectively through an unlisted link", async () => {
  ids.avatarUpload = await upload();
  await eco("profile.update", { displayName: "Fictional Viewer", bio: "Films, anime and long walks.", accent: "mint", avatarUrl: ids.avatarUpload });
  await eco("profile.items", { section: "titles", ids: [ids.shown] });
  await eco("profile.items", { section: "reviews", ids: [ids.reviewed] });
  await eco("profile.items", { section: "characters", ids: [ids.hero, ids.traitor] });
  // Becoming reachable needs explicit confirmation.
  const r = await ecoRaw("profile.update", { visibility: "unlisted" });
  assert.equal(r.status, 409);
  await eco("profile.update", { visibility: "unlisted", confirm: true });
  const link = await eco("profile.link.create", { label: "For a friend" });
  assert.match(link.token, /^[A-Za-z0-9_-]{43}$/);
  ids.token = link.token;
  ids.linkId = link.link.id;
  const g = await eco("profile.get");
  assert.ok(!JSON.stringify(g).includes(link.token), "the token is shown once, never listed again");
  // The owner preview renders the same projection.
  assert.equal(g.preview.displayName, "Fictional Viewer");
});

test("E2. an unauthenticated browser sees only what was shared", async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } }); // no cookies at all
  const page = await ctx.newPage();
  const res = await page.goto(`${S.base}/p/${ids.token}`);
  assert.equal(res.status(), 200);
  const h = res.headers();
  assert.match(h["x-robots-tag"] ?? "", /noindex/);
  assert.match(h["cache-control"] ?? "", /no-store/);
  const content = await page.content();
  assert.match(content, /<meta name="robots" content="[^"]*noindex/);
  assert.ok(content.includes("Fictional Viewer"));
  assert.ok(content.includes("Fictional Lantern Road"));
  assert.ok(content.includes("A gentle film I&#x27;m happy to share.") || content.includes("A gentle film I'm happy to share."));
  assert.ok(content.includes("Fictional Captain Mira"));
  assert.ok(!content.includes("Fictional Private Picture"), "an unselected review's title is absent");
  scanForPrivate(content, "unlisted page HTML");
  // No navigation into the private app.
  assert.equal(await page.locator('a[href^="/journal"], a[href^="/watch"], a[href^="/profile"]').count(), 0);
  // Images load through the link's own routes.
  const avatar = await page.locator(".pp-avatar").getAttribute("src");
  assert.match(avatar, new RegExp(`^/p/${ids.token}/img/avatar\\?v=`));
  const img = await anon(avatar);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get("content-type"), "image/png");
  assert.match(img.headers.get("cache-control"), /no-store/);
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "profile-unlisted-desktop.png"), fullPage: true });
  // Mobile (Chromium emulation).
  const m = await browser.newContext({ ...devices["iPhone 13"], viewport: { width: 390, height: 844 } });
  const mp = await m.newPage();
  await mp.goto(`${S.base}/p/${ids.token}`);
  const ov = await mp.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
  assert.ok(ov.sw <= ov.iw + 1, `no horizontal overflow on mobile (${ov.sw} > ${ov.iw})`);
  if (SHOTS) await mp.screenshot({ path: path.join(SHOTS, "profile-unlisted-mobile.png"), fullPage: true });
  await m.close();
  await ctx.close();
});

test("E3. direct URLs and id guessing are refused to anonymous visitors", async () => {
  const uploadName = ids.journalUpload.split("/").pop();
  // Owner API and uploads: 401.
  assert.equal((await anon("/api/eco", { method: "POST", headers: { "Content-Type": "application/json", Origin: S.base }, body: JSON.stringify({ action: "profile.get", args: {} }) })).status, 401);
  assert.equal((await anon("/api/eco", { method: "POST", headers: { "Content-Type": "application/json", Origin: S.base }, body: JSON.stringify({ action: "journal.list", args: {} }) })).status, 401);
  assert.equal((await anon(`/api/uploads/${uploadName}`)).status, 401);
  assert.equal((await anon(`/api/uploads/${ids.avatarUpload.split("/").pop()}`)).status, 401);
  assert.equal((await anon(`/api/media/${ids.private}`)).status, 401);
  // Owner pages redirect to sign-in.
  for (const u of ["/journal", "/journal/1", "/journal/new", "/profile", "/profile/img/avatar", `/watch/movies/${ids.private}`, "/studio"]) {
    const r = await anon(u);
    assert.ok([307, 308, 302, 401].includes(r.status), `${u} → ${r.status}`);
    if (r.status !== 401) assert.match(r.headers.get("location") ?? "", /\/login/);
  }
  // Unlisted is not public.
  assert.equal((await anon("/u")).status, 404);
  assert.equal((await anon("/u/img/avatar")).status, 404);
  assert.deepEqual(await (await anon("/u/robots")).json(), { index: false });
  // Guessing tokens and image keys.
  assert.equal((await anon(`/p/${crypto.randomBytes(32).toString("base64url")}`)).status, 404);
  assert.equal((await anon(`/p/${ids.token.slice(0, 20)}`)).status, 307); // wrong shape: not a public path at all → sign-in
  const guessKey = crypto.createHash("sha256").update(ids.journalUpload).digest("hex").slice(0, 20);
  assert.equal((await anon(`/p/${ids.token}/img/poster?k=${guessKey}`)).status, 404);
  assert.equal((await anon(`/p/${ids.token}/img/poster?k=${"0".repeat(20)}`)).status, 404);
  assert.equal((await anon(`/p/${ids.token}/img/poster?k=../../etc/passwd`)).status, 404);
  assert.equal((await anon(`/p/${ids.token}/img/journal`)).status, 307); // not a public path
  // Paths next to the public ones stay private.
  for (const u of ["/u/anything", "/p", `/p/${ids.token}/extra`, "/universe/1"]) {
    const r = await anon(u);
    assert.ok([307, 308, 302].includes(r.status), `${u} must not be public (got ${r.status})`);
  }
});

test("E4. revoking the link removes the page and its images immediately", async () => {
  await eco("profile.link.revoke", { id: ids.linkId });
  const r = await anon(`/p/${ids.token}`);
  assert.equal(r.status, 404);
  const body = await r.text();
  assert.ok(!body.includes("Fictional Viewer") && !body.includes("Fictional Lantern Road"), "content is gone");
  const img = await anon(`/p/${ids.token}/img/avatar`);
  assert.equal(img.status, 410);
  // A second link still works, and switching to private turns it off.
  const l2 = await eco("profile.link.create", { label: "Second" });
  assert.equal((await anon(`/p/${l2.token}`)).status, 200);
  await eco("profile.update", { visibility: "private" });
  assert.equal((await anon(`/p/${l2.token}`)).status, 404);
});

test("E5. public mode: /u appears, noindex unless allowed, and disappears when private", async () => {
  assert.equal((await ecoRaw("profile.update", { visibility: "public" })).status, 409);
  await eco("profile.update", { visibility: "public", confirm: true });
  let r = await anon("/u");
  assert.equal(r.status, 200);
  assert.match(r.headers.get("x-robots-tag") ?? "", /noindex/);
  let text = await r.text();
  assert.match(text, /<meta name="robots" content="[^"]*noindex/);
  scanForPrivate(text, "public page HTML");
  assert.ok(text.includes("Fictional Lantern Road"));
  assert.equal((await anon("/u/img/avatar")).status, 200);
  // Allow indexing: the noindex header and meta go away.
  await eco("profile.update", { allowIndex: true });
  assert.deepEqual(await (await anon("/u/robots")).json(), { index: true });
  r = await anon("/u");
  assert.ok(!/noindex/.test(r.headers.get("x-robots-tag") ?? ""), `X-Robots-Tag is ${r.headers.get("x-robots-tag")}`);
  text = await r.text();
  assert.ok(!/<meta name="robots" content="[^"]*noindex/.test(text));
  await eco("profile.update", { allowIndex: false });
  assert.match((await anon("/u")).headers.get("x-robots-tag") ?? "", /noindex/);
  // Public but a hidden section: the section is gone for visitors.
  const g = await eco("profile.get");
  await eco("profile.update", { sections: g.profile.sections.map((s) => (s.key === "reviews" ? { ...s, visible: false } : s)) });
  text = await (await anon("/u")).text();
  assert.ok(!text.includes("A gentle film"));
  // Back to private: /u is gone.
  await eco("profile.update", { visibility: "private" });
  assert.equal((await anon("/u")).status, 404);
  assert.equal((await anon("/u/img/avatar")).status, 404);
});

test("E6. owner profile editor and preview render; preview shows the same projection", async () => {
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 }, reducedMotion: "reduce" });
  const [name, value] = S.cookie.split("=");
  await ctx.addCookies([{ name, value, url: S.base }]);
  const page = await ctx.newPage();
  const res = await page.goto(`${S.base}/profile`);
  assert.equal(res.status(), 200);
  await page.getByRole("heading", { name: "Entertainment Profile" }).waitFor();
  const preview = page.locator(".pe-preview");
  await preview.getByText("Fictional Viewer").first().waitFor();
  assert.equal(await preview.getByText(SECRET.hiddenCharacter).count(), 0, "hidden character not in preview");
  // Reorder a section with the arrow buttons (touch-friendly, no drag).
  await page.getByRole("button", { name: "Move Favourite characters up" }).click();
  await page.waitForTimeout(400);
  const order = (await eco("profile.get")).profile.sections.map((s) => s.key);
  assert.ok(order.indexOf("characters") < order.indexOf("franchises"));
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "profile-editor-desktop.png"), fullPage: true });
  await ctx.close();
});

test("C. from a title page, write a journal entry linked to a character and a moment", async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce" });
  const [name, value] = S.cookie.split("=");
  await ctx.addCookies([{ name, value, url: S.base }]);
  const page = await ctx.newPage();
  const detail = (await call("GET", `/api/media/${ids.anime}`)).media;
  await page.goto(`${S.base}/watch/anime/${ids.anime}`);
  await page.waitForURL(/\/watch\/anime\//);
  const panel = page.locator(".jr-for");
  await panel.scrollIntoViewIfNeeded();
  await panel.getByRole("link", { name: /Write about this/ }).click();
  await page.waitForURL(/\/journal\/new\?media=/);
  // The title is already linked.
  await page.locator(".jr-link-chips").getByText(detail.title).waitFor();
  await page.getByPlaceholder("A few words for this entry").fill("The harbour farewell");
  await page.locator("textarea.jr-textarea").fill("It ended **beautifully**. Captain Mira was everything.\n\n- the light\n- the music");
  // Live preview uses the same renderer.
  await page.locator(".jr-preview strong").getByText("beautifully").waitFor();
  const picker = page.getByRole("combobox", { name: "Link to…" });
  await picker.fill("Captain Mira");
  await page.getByRole("option", { name: /Fictional Captain Mira/ }).click();
  await picker.fill("harbour farewell");
  await page.getByRole("option", { name: /Fictional harbour farewell/ }).click();
  await page.getByRole("button", { name: "moved" }).click();
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "journal-editor-desktop.png"), fullPage: true });
  await page.getByRole("button", { name: "Add to journal" }).click();
  await page.waitForURL(/\/journal\/\d+$/);
  const id = Number(page.url().split("/").pop());
  const e = await eco("journal.get", { id });
  assert.deepEqual(e.links.map((l) => l.subject).sort(), ["character", "media", "moment"]);
  assert.equal(e.links.find((l) => l.subject === "character").id, ids.hero);
  assert.equal(e.links.find((l) => l.subject === "moment").id, ids.moment);
  assert.deepEqual(e.moods, ["moved"]);
  await page.locator(".jr-body strong").getByText("beautifully").waitFor();
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "journal-entry-desktop.png"), fullPage: true });
  // The entry now appears on the title page, the character page, and in the journal.
  await page.goto(`${S.base}/watch/anime/${ids.anime}`);
  await page.locator(".jr-for").getByText("The harbour farewell").waitFor();
  await page.goto(`${S.base}/characters/${ids.hero}`);
  await page.locator(".jr-for").getByText("The harbour farewell").waitFor();
  await page.goto(`${S.base}/journal`);
  await page.getByRole("heading", { name: "The harbour farewell" }).waitFor();
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "journal-list-desktop.png"), fullPage: true });
  // Mobile journal (Chromium emulation): no horizontal overflow.
  const m = await browser.newContext({ ...devices["iPhone 13"], viewport: { width: 390, height: 844 } });
  await m.addCookies([{ name, value, url: S.base }]);
  const mp = await m.newPage();
  for (const u of ["/journal", `/journal/${id}`, "/journal/new", "/profile"]) {
    await mp.goto(`${S.base}${u}`);
    const ov = await mp.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
    assert.ok(ov.sw <= ov.iw + 1, `${u}: horizontal overflow on mobile (${ov.sw} > ${ov.iw})`);
    if (SHOTS) await mp.screenshot({ path: path.join(SHOTS, `mobile-${u.replace(/\W+/g, "-").replace(/^-|-$/g, "") || "root"}.png`), fullPage: true });
  }
  await m.close();
  await ctx.close();
});

test("C2. journal excerpt approval from the entry page", async () => {
  const list = await eco("journal.list", { q: "harbour farewell" });
  const id = list.items[0].id;
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce" });
  const [name, value] = S.cookie.split("=");
  await ctx.addCookies([{ name, value, url: S.base }]);
  const page = await ctx.newPage();
  await page.goto(`${S.base}/journal/${id}`);
  await page.getByRole("button", { name: "Share an excerpt with Ash HQ…" }).click();
  await page.getByRole("textbox", { name: "Excerpt" }).fill("It ended beautifully.");
  await page.getByRole("button", { name: "Review what will be shared" }).click();
  await page.getByText("Exactly this text will be shared").waitFor();
  await page.getByRole("button", { name: "Approve and share" }).click();
  await page.getByText("Approved for Ash HQ").waitFor();
  assert.equal((await eco("journal.get", { id })).shareExcerpt, "It ended beautifully.");
  await page.getByRole("button", { name: "Withdraw approval" }).click();
  await page.getByRole("button", { name: "Share an excerpt with Ash HQ…" }).waitFor();
  assert.equal((await eco("journal.get", { id })).shareExcerpt, null);
  await ctx.close();
});
