// Sprint 05 final review screenshots (and, optionally, short recordings) of the WHOLE product, Sprints 01–05.
// FICTIONAL demo data only, served from a scratch copy (never a real library). Chromium only: the tablet and
// phone sizes are viewport emulation, not Safari or real devices.
//
//   SHOTS_PASSWORD=... SHOTS_EMPTY_URL=http://localhost:3291 node scripts/demo/shots05.mjs <baseUrl> <outDir>
//   SHOTS_PASSWORD=... node scripts/demo/shots05.mjs <baseUrl> <recordingsDir> --record
//
// <baseUrl> serves a SCRATCH COPY of the Sprint 05 demo data (scripts/demo/sprint05.seed.ts). The run changes
// that copy (it makes picks, decides and undoes tournament matches, captures offline, revokes a scope...),
// so give every run a fresh copy. SHOTS_EMPTY_URL is a second server on an EMPTY scratch data folder, for
// honest empty states. Writes <outDir>/<viewport>/<name>.png and <outDir>/manifest.json: every capture with
// its route, description and the "fictional demo data" label, plus every screen that could NOT be captured
// and why (nothing is skipped silently), and every page error seen. --record writes four short .webm
// recordings at normal motion instead.
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const RECORD = args.includes("--record");
const [BASE, OUT] = args.filter((a) => !a.startsWith("--"));
if (!BASE || !OUT) {
  console.error("Usage: SHOTS_PASSWORD=... [SHOTS_EMPTY_URL=...] node scripts/demo/shots05.mjs <baseUrl> <outDir> [--record]");
  process.exit(2);
}
// The e2e suite's local test password is the default; pass SHOTS_PASSWORD for anything else.
const PASSWORD = process.env.SHOTS_PASSWORD || "e2e-owner-password-123";
const EMPTY = RECORD ? "" : process.env.SHOTS_EMPTY_URL || "";
const ONLY = (process.env.SHOTS_ONLY || "").split(",").filter(Boolean); // optional: limit to some viewports
const NAMES = (process.env.SHOTS_NAMES || "").split(",").filter(Boolean); // optional: re-take only these captures
const VPS = { desktop: { width: 1440, height: 900 }, tablet: { width: 820, height: 1180 }, mobile: { width: 390, height: 844 } };
const DATA = "fictional demo data";
const PROFILE_TOKEN = "fictional-demo-profile-link-starfall-tides1"; // the seed's unlisted demo link (fictional)
const REVOKED_TOKEN = "fictional-revoked-profile-link-starfall-old"; // the seed's revoked demo link

async function login(base) {
  const r = await fetch(base + "/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json", Origin: base }, body: JSON.stringify({ password: PASSWORD }) });
  if (!r.ok) throw new Error(`Login to ${base} failed (${r.status}). Is SHOTS_PASSWORD the server's OWNER_PASSWORD?`);
  const c = r.headers.get("set-cookie").split(";")[0];
  const i = c.indexOf("=");
  return { name: c.slice(0, i), value: c.slice(i + 1), url: base };
}
const cookie = await login(BASE);
const emptyCookie = EMPTY ? await login(EMPTY) : null;

async function call(method, url, body) {
  const r = await fetch(BASE + url, { method, headers: { "Content-Type": "application/json", Cookie: `${cookie.name}=${cookie.value}`, Origin: BASE }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => null);
  if (r.status >= 400) throw new Error(`${method} ${url} → ${r.status} ${JSON.stringify(j).slice(0, 200)}`);
  return j;
}
const eco = async (action, a = {}) => (await call("POST", "/api/eco", { action, args: a })).result;

// ---- Find the demo records' routes from the app itself (ids differ between bases) ----
async function html(route) {
  const r = await fetch(BASE + route, { headers: { Cookie: `${cookie.name}=${cookie.value}` } });
  if (!r.ok) throw new Error(`${route}: HTTP ${r.status}`);
  return r.text();
}
function anchors(page) {
  const out = [];
  for (const m of page.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)) out.push({ href: m[1].replace(/&amp;/g, "&"), text: m[2].replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim() });
  return out;
}
const found = {};
const missing = [];
async function discover(key, route, test) {
  try {
    const a = anchors(await html(route)).find(test);
    if (!a) throw new Error("link not found");
    found[key] = a.href.split("#")[0].split("?")[0];
  } catch (e) {
    missing.push(`${key} (${route}): ${e.message}`);
  }
}
const slug = (re) => (a) => re.test(a.href.split("?")[0]);
const idOf = (href) => href && Number(/\/(\d+)(?:-|$)/.exec(href)?.[1]);
await discover("movie", "/watch/movies", slug(/^\/watch\/movies\/\d+-paper-comet$/));
await discover("movie2", "/watch/movies", slug(/^\/watch\/movies\/\d+-the-glass-orchard$/));
await discover("tv", "/watch/tv", slug(/^\/watch\/tv\/\d+-harbor-nine$/));
await discover("anime", "/watch/anime", slug(/^\/watch\/anime\/\d+-starfall-tides$/));
await discover("game", "/watch/games", slug(/^\/watch\/games\/\d+-hollowlight$/));
await discover("book", "/watch/books", slug(/^\/watch\/books\/\d+-the-salt-cartographer$/));
await discover("manga", "/watch/manga", slug(/^\/watch\/manga\/\d+-blue-lantern-alley$/));
await discover("universe", "/franchises", (a) => /^\/franchises\/\d+$/.test(a.href) && /Starfall Universe/.test(a.text));
await discover("awards2026", "/awards", (a) => /^\/awards\/\d+$/.test(a.href) && /2026/.test(a.text));
await discover("nova", "/characters", (a) => /^\/characters\/\d+$/.test(a.href) && /Nova Reyes/.test(a.text));
await discover("guild", "/lore", (a) => /^\/lore\/\d+$/.test(a.href) && /Lantern Guild/.test(a.text));
await discover("draftDone", "/arena/drafts", (a) => /^\/arena\/drafts\/\d+$/.test(a.href) && /all-stars/.test(a.text));
await discover("draftRoom", "/arena/drafts", (a) => /^\/arena\/drafts\/\d+$/.test(a.href) && /Comfort films/.test(a.text));
await discover("tnDone", "/arena/tournaments", (a) => /^\/arena\/tournaments\/\d+$/.test(a.href) && /Best of 2026/.test(a.text));
await discover("tnGroups", "/arena/tournaments", (a) => /^\/arena\/tournaments\/\d+$/.test(a.href) && /character cup/.test(a.text));
await discover("matchup", "/arena/matchups", (a) => /^\/arena\/matchups\/\d+$/.test(a.href) && /Nova Reyes/.test(a.text));
await discover("journal", "/journal", (a) => /^\/journal\/\d+$/.test(a.href) && /Harbor Nine finale/.test(a.text));
await discover("journalShare", "/journal", (a) => /^\/journal\/\d+$/.test(a.href) && /Rewatching Starfall/.test(a.text));
await discover("together", "/together", (a) => /^\/together\/\d+$/.test(a.href));
await discover("list", "/lists", (a) => /^\/lists\/\d+$/.test(a.href));
const need = (k) => { if (!found[k]) throw new Error(`the demo record for "${k}" wasn't found (${missing.find((m) => m.startsWith(k)) ?? "run the Sprint 05 seed"})`); return found[k]; };

// ---- Capture harness ----
const browser = await chromium.launch();
const shots = [];
const notCaptured = [];
const errors = [];
const recordings = [];

const ERROR_TEXT = "text=/Application error|This page couldn.t load|couldn.t start this page|Internal Server Error/";
async function run(base, ck, vp, size, fn, opts = {}) {
  const ctx = await browser.newContext({ viewport: size, deviceScaleFactor: opts.video ? 1 : 2, reducedMotion: opts.video ? "no-preference" : "reduce", hasTouch: vp === "mobile", isMobile: vp === "mobile", ...(opts.video ? { recordVideo: { dir: opts.video, size } } : {}) });
  if (ck) await ctx.addCookies([ck]);
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(`${vp} ${p.url()}: ${e.message.split("\n")[0]}`));
  if (process.env.SHOTS_DEBUG) p.on("console", (m) => m.type() === "error" && console.error(`console ${vp} ${p.url()}: ${m.text().slice(0, 600)}`));
  // The "update complete" card and transient toasts ("Result saved.") would sit over every capture; the error-state
  // capture keeps its toast on purpose (keepToasts).
  let keepToasts = Boolean(opts.video); // recordings show toasts as they happen
  // Hidden with a style rule, never removed: React owns those nodes, and removing them under it crashes the page.
  const clean = () => p.evaluate((k) => {
    let st = document.getElementById("shots-hide");
    if (!st) { st = document.createElement("style"); st.id = "shots-hide"; document.head.appendChild(st); }
    st.textContent = k ? ".update-card{display:none !important}" : ".update-card,.toasts{display:none !important}";
  }, keepToasts).catch(() => {});
  const settle = async () => { await p.waitForLoadState("networkidle", { timeout: 6000 }).catch(() => {}); await p.waitForTimeout(opts.video ? 600 : 400); await clean(); };
  const go = async (route, okStatus = 400) => {
    const res = await p.goto(base + route, { waitUntil: "load", timeout: 45000 });
    if (res && res.status() >= okStatus) throw new Error(`HTTP ${res.status()} for ${route}`);
    await settle();
    const bad = await p.locator(ERROR_TEXT).count();
    if (bad) throw new Error(`error page shown for ${route}`);
    return res;
  };
  const shot = async (name, route, desc, full = true, el = null) => {
    if (!OUT || RECORD) return;
    await clean();
    if (name !== "not_found" && (await p.locator(ERROR_TEXT).count())) throw new Error(`an error page is showing on ${route}`);
    const file = `${OUT}/${vp}/${name}.png`;
    // In a full-page capture the floating Capture button and the phone tab bar (both fixed) land mid-page
    // over content: hide them there (they stay in viewport-sized captures, where they sit as you'd see them).
    // Full-page captures start from the top, or sticky bars land mid-image.
    if (full && !el) { await p.evaluate(() => window.scrollTo(0, 0)); await p.waitForTimeout(250); }
    const hideFab = full && !el ? await p.addStyleTag({ content: ".cap-fab,.tabbar{visibility:hidden !important}" }).catch(() => null) : null;
    if (el) await el.screenshot({ path: file });
    else await p.screenshot({ path: file, fullPage: full });
    if (hideFab) await hideFab.evaluate((n) => n.remove()).catch(() => {});
    shots.push({ file: `${vp}/${name}.png`, route, desc, viewport: vp, data: DATA });
  };
  const tryDo = async (name, route, fn2) => {
    if (opts.pass && (opts.pass === 2) !== MUTATING.has(name)) return;
    if (NAMES.length && !NAMES.includes(name)) return;
    try { await fn2(); } catch (e) { if (process.env.SHOTS_DEBUG) console.error(e); notCaptured.push({ name, route, viewport: vp, reason: String(e.message).split("\n")[0] }); }
  };
  let video = null;
  try { await fn({ p, ctx, go, shot, tryDo, settle, clean, setKeepToasts: (v) => { keepToasts = v; } }); } finally { video = p.video(); await ctx.close(); }
  return video ? await video.path() : null;
}

// ---- Shared flows (used by stills and recordings) ----
const nameOf = (vp) => ({ desktop: "desktop", tablet: "tablet", mobile: "phone" })[vp] ?? vp;
async function newTournament(label) {
  const ids = [];
  for (const k of ["movie", "movie2", "tv", "game", "anime", "book", "manga"]) if (found[k]) ids.push(idOf(found[k]));
  const extra = anchors(await html("/watch/movies")).map((a) => idOf(a.href)).filter((n) => n && !ids.includes(n));
  while (ids.length < 8 && extra.length) ids.push(extra.shift());
  const { id } = await eco("play.tournament.create", { name: `Comfort picks cup — ${label} (fictional demo)`, entrants: ids.slice(0, 8).map((entityId) => ({ entity: "media", entityId })), format: "single", seeding: "manual", description: "A fictional bracket made for the review screenshots.", start: true });
  return `/arena/tournaments/${id}`;
}
async function newShow(title) {
  const show = await call("POST", "/api/media", { type: "tv", metadata: { title, year: 2026 }, review: { status: "watching" }, segments: [{ kind: "season", label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: 6 }] });
  const list = (await call("GET", `/api/media/${show.media.id}`)).media.segments[0].episodes.sort((a, b) => a.number - b.number);
  await call("PATCH", `/api/media/${show.media.id}/episodes/${list[0].id}`, { state: "watched" });
  return show.media.id;
}
const queueOf = (p) =>
  p.evaluate(async () => {
    const db = await new Promise((res, rej) => { const r = indexedDB.open("specular-device"); r.onsuccess = () => res(r.result); r.onerror = rej; });
    if (!db.objectStoreNames.contains("queue")) return [];
    return new Promise((res) => { const t = db.transaction("queue").objectStore("queue").getAll(); t.onsuccess = () => res(t.result.map((o) => ({ state: o.state }))); });
  });
async function until(p, fn, what, tries = 100) {
  for (let i = 0; i < tries; i++) { if (fn(await queueOf(p))) return; await p.waitForTimeout(200); }
  throw new Error(`timed out waiting: ${what}`);
}
async function openCapture(p, title) {
  await p.goto(BASE + "/queue", { waitUntil: "load" });
  await p.waitForFunction(() => Boolean(globalThis.__specularQueue), null, { timeout: 15000 });
  await p.addStyleTag({ content: ".update-card{display:none !important}" }).catch(() => {});
  await p.getByRole("button", { name: "Quick capture: log something" }).first().click();
  const row = p.locator(".cap-list li", { hasText: title });
  await row.waitFor({ timeout: 10000 });
  return row;
}
/** Two devices mark the same episode offline; the other device saves first, so this one gets a conflict. */
async function syncConflict(p, ctx, vp, size, hooks = {}) {
  const title = `Tidewater Relay — ${nameOf(vp)} (fictional demo)`;
  await newShow(title);
  const other = await browser.newContext({ viewport: size, reducedMotion: "reduce" });
  await other.addCookies([cookie]);
  const op = await other.newPage();
  try {
    const rowP = await openCapture(p, title);
    const rowO = await openCapture(op, title);
    await hooks.captureOpen?.();
    await ctx.setOffline(true);
    await other.setOffline(true);
    await rowP.getByRole("button", { name: "Done ✓" }).click();
    await rowO.getByRole("button", { name: "Done ✓" }).click();
    await p.getByText("You're offline: saved on this device").first().waitFor({ state: "attached", timeout: 8000 });
    await p.locator(".dv-chip", { hasText: /saved on this device/ }).first().waitFor({ timeout: 8000 });
    await hooks.offline?.();
    await other.setOffline(false);
    await until(op, (q) => q[0]?.state === "synced", "the other device's capture is saved");
    await ctx.setOffline(false);
    await until(p, (q) => q[0]?.state === "conflict", "this device gets a conflict");
    await p.goto(BASE + "/studio/devices", { waitUntil: "load" });
    const conflict = p.locator('.dv-op[data-state="conflict"]').first();
    await conflict.waitFor({ timeout: 10000 });
    await p.addStyleTag({ content: ".update-card{display:none !important}" }).catch(() => {});
    await conflict.scrollIntoViewIfNeeded();
    await p.waitForTimeout(400);
    await hooks.conflict?.(conflict);
    await conflict.getByRole("button", { name: "Keep the server's version" }).click();
    await until(p, (q) => q[0]?.state === "resolved", "resolved");
    await p.getByTestId("sync-summary").first().waitFor({ timeout: 8000 });
    await p.waitForTimeout(400);
    await hooks.resolved?.();
  } finally {
    await other.close();
  }
}
const readyMatch = (p, scope = "") => p.locator(`${scope}[data-testid="match"][data-ready="1"]`).first();

// =====================================================================================================
if (RECORD) {
  fs.mkdirSync(OUT, { recursive: true });
  const rec = async (name, vp, desc, fn) => {
    const dir = path.join(OUT, `.tmp-${name}`);
    fs.mkdirSync(dir, { recursive: true });
    const t0 = Date.now();
    try {
      const file = await run(BASE, cookie, vp, VPS[vp], fn, { video: dir });
      if (file) { fs.renameSync(file, path.join(OUT, `${name}.webm`)); recordings.push({ file: `${name}.webm`, viewport: vp, desc, seconds: Math.round((Date.now() - t0) / 1000), data: DATA }); }
    } catch (e) {
      notCaptured.push({ name, route: "recording", viewport: vp, reason: String(e.message).split("\n")[0] });
    }
    fs.rmSync(dir, { recursive: true, force: true });
  };
  await rec("tournament-mobile", "mobile", "Phone (390×844, Chromium emulation): a fictional tournament decided stage by stage, then a result undone", async ({ p, go }) => {
    const r = await newTournament("recording");
    await go(r);
    for (let i = 0; i < 7; i++) {
      const m = readyMatch(p, ".bk-col:visible ");
      if (!(await m.count())) break;
      await m.scrollIntoViewIfNeeded();
      await p.waitForTimeout(500);
      await m.locator("button.bk-side").first().tap();
      await p.waitForTimeout(900);
    }
    await p.getByTestId("champion").waitFor({ timeout: 8000 }).catch(() => {});
    await p.waitForTimeout(1200);
    const reopen = p.getByRole("button", { name: "Reopen to change results" });
    if (await reopen.count()) { await reopen.click(); await p.waitForTimeout(800); }
    await p.locator('.bk-col:visible [data-testid="match"][data-decided="1"]').last().getByRole("button", { name: /Match details/ }).click();
    await p.waitForTimeout(700);
    await p.locator("dialog[open]").getByRole("button", { name: "Undo result" }).click();
    await p.waitForTimeout(1500);
  });
  await rec("search", "desktop", "Desktop: open the command palette, type, open a fictional result", async ({ p, go }) => {
    await go("/");
    await p.waitForTimeout(600);
    await p.keyboard.press("Control+k");
    await p.waitForTimeout(500);
    await p.keyboard.type("lantern", { delay: 140 });
    await p.waitForTimeout(1500);
    const opt = p.locator(".palette [role=option]").filter({ hasText: /Lantern/ }).first();
    if (await opt.count()) await opt.click(); else await p.keyboard.press("Enter");
    await p.waitForLoadState("load");
    await p.waitForTimeout(2500);
  });
  await rec("rating", "desktop", "Desktop: rate a fictional film with stars, then score a criterion in Rating Lab", async ({ p, go }) => {
    const id = idOf(need("movie2"));
    await go(need("movie2"));
    const stars = p.getByRole("slider", { name: "Your rating" }).first();
    await stars.scrollIntoViewIfNeeded();
    await p.waitForTimeout(700);
    await stars.locator("button.half.l").nth(4).click(); // 4.5★ (the demo film starts at 4★)
    await p.waitForTimeout(1500);
    await go(`/lab?title=${id}`);
    await p.waitForTimeout(600);
    const crit = p.getByRole("slider").nth(1);
    await crit.scrollIntoViewIfNeeded();
    await p.waitForTimeout(500);
    await crit.locator("button.half.r").nth(3).click().catch(async () => { await crit.focus(); await p.keyboard.press("4"); });
    await p.waitForTimeout(2000);
  });
  await rec("sync-recovery", "mobile", "Phone (Chromium emulation): capture offline, come back online to a conflict (another device saved first), resolve it", async ({ p, ctx }) => {
    await syncConflict(p, ctx, "mobile", VPS.mobile, {
      offline: () => p.waitForTimeout(1500),
      conflict: () => p.waitForTimeout(2000),
      resolved: () => p.waitForTimeout(2000),
    });
  });
  await browser.close();
  fs.writeFileSync(path.join(OUT, "recordings.json"), JSON.stringify({ note: "Fictional demo data, Chromium only; phone recordings are viewport emulation.", recordings, notCaptured, errors }, null, 2));
  console.log(`recordings: ${recordings.length}${recordings.map((r) => `\n  ${r.file} ~${r.seconds}s`).join("")}\nnot recorded: ${notCaptured.length}${notCaptured.map((m) => `\n  ${m.name}: ${m.reason}`).join("")}\npage errors: ${errors.length}${errors.map((e) => `\n  ${e}`).join("")}`);
  process.exit(0);
}

// ---- One-off setup on the scratch copy: a draft in progress (picks made for the draft room) ----
try {
  const room = idOf(need("draftRoom"));
  const d = await eco("play.draft.get", { id: room });
  if (!(d.picks?.length)) {
    const cands = await eco("play.draft.candidates", { id: room });
    const list = (cands.candidates ?? cands.items ?? cands).slice?.(0, 3) ?? [];
    for (const c of list) await eco("play.draft.pick", { id: room, ref: c.ref ?? { entity: c.entity ?? "media", entityId: c.entityId ?? c.id } });
  }
} catch (e) {
  missing.push(`draftRoom picks: ${e.message}`);
}

const PAGES = [
  // Home & library
  ["home", "/", "Home: continue, tonight, releases, goals (fictional library)"],
  ["library_all", "/watch/all", "Library: every kind in one place"],
  ["shelf_movies", "/watch/movies", "Library shelf: movies"],
  ["shelf_tv", "/watch/tv", "Library shelf: TV"],
  ["shelf_anime", "/watch/anime", "Library shelf: anime"],
  ["shelf_games", "/watch/games", "Library shelf: games"],
  ["shelf_books", "/watch/books", "Library shelf: books"],
  ["shelf_manga", "/watch/manga", "Library shelf: manga"],
  ["anime_hq", "/anime", "Anime HQ: watching, airing, arcs and manga progress"],
  ["anime_season", "/anime/season", "Seasonal anime browse (fictional cached catalogue)"],
  ["games_hq", "/games", "Games HQ"],
  ["reading_hq", "/reading", "Reading HQ: books, audiobooks, manga, webtoons"],
  ["discover", "/recommended", "Discover: recommended for you, from your own ratings"],
  ["calendar", "/calendar", "Calendar: releases, plans and what you did"],
  ["search", "/search?q=lantern", "Search everything: titles, characters, lore, moments, wiki, journal"],
  // Universes, characters, rankings
  ["franchises", "/franchises", "Franchises & universes"],
  ["characters", "/characters", "Characters with criteria leaderboards (later characters hidden)"],
  ["lore", "/lore", "Factions & lore"],
  ["lab", "/lab", "Rating Lab: templates and criteria"],
  ["rankings", "/rankings", "Rankings: your boards"],
  ["awards", "/awards", "Specular Awards archive"],
  ["hall", "/hall", "Hall of Fame"],
  ["arena", "/arena", "Arena: head-to-head, drafts, tournaments, matchups"],
  ["drafts", "/arena/drafts", "Drafts list"],
  ["tournaments", "/arena/tournaments", "Tournaments list"],
  ["matchups", "/arena/matchups", "Matchups list"],
  ["compare", "/compare", "Compare"],
  // Collections
  ["lists", "/lists", "Lists"],
  ["collection", "/collection", "Collection Room"],
  ["challenges", "/challenges", "Challenges & goals"],
  ["together", "/together", "Together: private shared spaces"],
  // History & writing
  ["moments", "/moments", "Moments"],
  ["memories", "/memories", "Memory Vault"],
  ["wiki", "/wiki", "Personal wiki"],
  ["wiki_note", "/wiki/starfall-world-guide", "Wiki note with backlinks"],
  ["journal", "/journal", "Journal: private reflections (one excerpt approved for Ash HQ)"],
  ["diary", "/diary", "Diary: everything logged, day by day"],
  ["history_month", "/history?zoom=month&at=2026-12-01", "Time Machine: December 2026"],
  ["history_year", "/history?zoom=year&at=2026-01-01", "Time Machine: the year 2026, with taste evolution"],
  ["history_lifetime", "/history?zoom=lifetime", "Time Machine: lifetime, with monthly taste snapshots"],
  ["history_compare", "/history/compare?a=2025-01-01_2025-12-31&b=2026-01-01_2026-12-31", "Compare periods: 2025 vs 2026 (honest about thin data)"],
  // Insights
  ["stats", "/stats", "Stats"],
  ["insights_ratings", "/insights/ratings", "Rating intelligence: tendencies, audience comparison (external ratings labelled FIXTURE)"],
  ["dna", "/dna", "Entertainment (Taste) DNA"],
  ["wrapped", "/wrapped?year=2026", "Wrapped 2026"],
  ["anime_insights", "/anime/insights", "Anime insights"],
  ["notifications", "/notifications", "Notifications"],
  // Studio
  ["studio", "/studio", "Studio: manage titles"],
  ["profile", "/profile", "Profile editor with live preview (unlisted, one active link, one revoked)"],
  ["connections", "/studio/connections", "Connected apps: Ash HQ and Specular HQ (mock counterparts, provisional protocol)"],
  ["health", "/studio/health", "Library health: duplicates, gaps, an orphaned boss rating to re-attach"],
  ["review", "/studio/review", "Metadata review: nothing changes until approved"],
  ["backups", "/studio/import", "Import & backup: backup and restore"],
  ["settings", "/studio/settings", "Settings: spoilers, display, assistant, people"],
  ["devices", "/studio/devices", "Devices & sync center: receipts waiting for you (a conflict and a rejected change), offline captures"],
  ["recently_deleted", "/studio/recently-deleted", "Recently deleted"],
  ["services", "/services", "Services"],
  ["offline", "/offline", "The offline page"],
];

// Flows that add or change records in the scratch copy run in a second pass, after every viewport's other
// captures, so no viewport's pages show another viewport's test records (a bracket, a show, a memory).
const MUTATING = new Set(["tournament_live", "connections_manage", "offline_capture", "rating_stars"]);
for (const pass of [1, 2])
for (const [vp, size] of Object.entries(VPS)) {
  if (ONLY.length && !ONLY.includes(vp)) continue;
  fs.mkdirSync(`${OUT}/${vp}`, { recursive: true });
  await run(BASE, cookie, vp, size, async ({ p, ctx, go, shot, tryDo, settle, clean, setKeepToasts }) => {
    for (const [name, route, desc] of PAGES) await tryDo(name, route, async () => { await go(route); await shot(name, route, desc); });

    // ---- Titles ----
    for (const [name, key, desc] of [
      ["title_movie", "movie", "Film details: rating, criteria, characters, queue, collection, moments, journal"],
      ["title_tv", "tv", "TV show details"],
      ["title_anime", "anime", "Anime details: sagas/arcs, episode intelligence, themes, credits, adaptation"],
      ["title_game", "game", "Game details: playthrough, quests, bosses, endings, achievements (recorded time only)"],
      ["title_book", "book", "Book details with page progress"],
      ["title_manga", "manga", "Manga details with chapter tracking"],
    ]) await tryDo(name, key, async () => { const r = need(key); await go(r); await shot(name, r, desc); });
    await tryDo("anime_episodes", "anime title", async () => {
      const r = need("anime");
      await go(r);
      const tab = p.getByRole("tab", { name: "Episode guide" }).first();
      await tab.scrollIntoViewIfNeeded();
      await tab.click();
      await p.locator(".an-ep-row").first().waitFor({ timeout: 10000 });
      await p.locator(".an-ep-row").first().scrollIntoViewIfNeeded();
      await p.waitForTimeout(300);
      await shot("anime_episodes", r, "Episode tracking: the anime episode guide (canon/filler/recap with provenance, watched state)", false);
    });
    await tryDo("manga_chapters", "manga title", async () => {
      const r = need("manga");
      await go(r);
      const el = p.locator("section, .panel").filter({ hasText: /Chapter/i }).first();
      await el.scrollIntoViewIfNeeded();
      await p.waitForTimeout(300);
      await shot("manga_chapters", r, "Chapter tracking on a manga", false);
    });
    await tryDo("rating_stars", "movie title", async () => {
      const r = need("movie2");
      await go(r);
      const stars = p.getByRole("slider", { name: "Your rating" }).first();
      await stars.scrollIntoViewIfNeeded();
      await stars.locator("button.half.l").nth(4).click(); // 4.5★ (the demo film starts at 4★)
      await p.waitForTimeout(900);
      await clean();
      await shot("rating_stars", r, "Rating interaction: four and a half stars given to a fictional film (was 4) (half-star steps, keyboard arrows)", false);
    });
    await tryDo("lab_title", "lab", async () => { const r = `/lab?title=${idOf(need("anime"))}`; await go(r); await shot("lab_title", r, "Rating Lab for one title: criteria scores, arc/season ratings, opinion history"); });

    // ---- Universe ----
    await tryDo("universe", "universe", async () => {
      const r = need("universe");
      await go(r);
      await shot("universe", r, "Universe page: order, map, characters, lore, sagas, moments");
      const map = p.locator("section[aria-labelledby=uv-map]").first();
      await map.scrollIntoViewIfNeeded();
      const summary = map.locator("details.ux-uv-mapwrap > summary").first();
      if ((await summary.count()) && !(await map.locator("details.ux-uv-mapwrap").first().evaluate((e) => e.open))) await summary.click();
      await p.waitForTimeout(300);
      await shot("universe_graph", r, "Universe Explorer: relationship map (and the same connections as an accessible list)", false, map);
      const list = map.locator("details.an-details").filter({ hasText: "Connections as a list" }).first();
      if (!(await list.evaluate((e) => e.open))) await list.locator("summary").click();
      await list.scrollIntoViewIfNeeded();
      await p.waitForTimeout(200);
      await shot("universe_list", r, "Universe Explorer: connections as a list", false, list);
      const you = p.locator("section.ux-uv-you").first();
      await you.scrollIntoViewIfNeeded();
      await shot("universe_you", r, "\"You and this universe\": your activity, favourites, memories, journal in this universe", false, you);
    });
    await tryDo("character", "character", async () => { const r = need("nova"); await go(r); await shot("character", r, "Character profile: aliases, versions, criteria, relations (later ones withheld)"); });
    await tryDo("lore_entity", "lore", async () => { const r = need("guild"); await go(r); await shot("lore_entity", r, "Lore entity: faction with linked characters"); });
    await tryDo("awards_2026", "awards", async () => { const r = need("awards2026"); await go(r); await shot("awards_2026", r, "Specular Awards 2026: finalised ceremony"); });

    // ---- Play: drafts, tournaments, matchups ----
    await tryDo("draft_room", "draft room", async () => { const r = need("draftRoom"); await go(r); await shot("draft_room", r, "Draft room: seats, order and candidates (spoiler-safe), a few picks made"); });
    await tryDo("draft_complete", "draft", async () => { const r = need("draftDone"); await go(r); await shot("draft_complete", r, "A completed draft: teams by seat, slots, a custom pick"); });
    await tryDo("tournament_complete", "tournament", async () => { const r = need("tnDone"); await go(r); await shot("tournament_complete", r, "A finished tournament with its champion (results never change ratings)"); });
    await tryDo("tournament_groups", "tournament", async () => { const r = need("tnGroups"); await go(r); await shot("tournament_groups", r, "A group-stage character tournament in progress"); });
    await tryDo("tournament_live", "new tournament", async () => {
      const r = await newTournament(nameOf(vp));
      await go(r);
      if (vp === "mobile") {
        await shot("tournament_stage_1", r, "Phone: stage view, one round at a time (round tabs)", false);
        for (let i = 0; i < 4; i++) { const m = readyMatch(p, ".bk-col:visible "); if (!(await m.count())) break; await m.locator("button.bk-side").first().tap(); await p.waitForTimeout(400); }
        await settle();
        await p.evaluate(() => window.scrollTo(0, 0));
        await shot("tournament_stage_2", r, "Phone: quarterfinals decided, the semifinal stage opens", false);
        for (let i = 0; i < 2; i++) { const m = readyMatch(p, ".bk-col:visible "); if (!(await m.count())) break; await m.locator("button.bk-side").last().tap(); await p.waitForTimeout(400); }
        await settle();
        await p.evaluate(() => window.scrollTo(0, 0));
        await shot("tournament_stage_3", r, "Phone: the final stage", false);
      } else {
        for (let i = 0; i < 3; i++) { const m = readyMatch(p); if (!(await m.count())) break; await m.locator("button.bk-side").first().click(); await p.waitForTimeout(400); }
        await settle();
        await shot("tournament_bracket", r, "Bracket in progress: three quarterfinals decided");
      }
      if (vp === "mobile") { await p.getByRole("tab", { name: /Semifinals/ }).first().click(); await p.waitForTimeout(300); }
      // Centre it first: on a phone the fixed tab bar would otherwise sit over the button.
      const more = p.locator(`${vp === "mobile" ? ".bk-col:visible " : ""}[data-testid="match"][data-decided="1"]`).first().getByRole("button", { name: /Match details/ });
      await more.evaluate((e) => e.scrollIntoView({ block: "center" }));
      await more.click();
      const dlg = p.locator("dialog[open]");
      await dlg.waitFor({ timeout: 5000 });
      await p.waitForTimeout(300);
      await shot("tournament_match_sheet", r, "Match details: note, tiebreak, undo", false);
      await dlg.getByRole("button", { name: "Undo result" }).click();
      await dlg.waitFor({ state: "detached", timeout: 5000 }).catch(() => {});
      await settle();
      await shot("tournament_after_undo", r, "After undo: the result (and anything after it) reopened; logged in History", vp !== "mobile");
    });
    await tryDo("matchup", "matchup", async () => { const r = need("matchup"); await go(r); await shot("matchup", r, "Matchup: factors with basis (documented, inferred), conclusion"); });

    // ---- Journal ----
    await tryDo("journal_entry", "journal", async () => { const r = need("journal"); await go(r); await shot("journal_entry", r, "Journal entry with links, attachment and an approved excerpt"); });
    await tryDo("journal_editor", "/journal/new", async () => {
      const r = `/journal/new?media=${idOf(need("anime"))}`;
      await go(r);
      const ta = p.locator("textarea.jr-textarea").first();
      await p.getByPlaceholder("A few words for this entry").fill("A quiet rewatch (fictional)");
      await ta.fill("The **lighthouse** episode still lands.\n\n- the music\n- the harbour at dawn");
      await p.waitForTimeout(600);
      await shot("journal_editor", r, "Journal editor: Markdown with live preview, linked title, moods (not saved)");
    });
    await tryDo("journal_share", "journal", async () => {
      const r = need("journalShare");
      await go(r);
      await p.getByRole("button", { name: "Share an excerpt with Ash HQ…" }).click();
      await p.getByRole("textbox", { name: "Excerpt" }).fill("Ten years later and the harbour arc still gets me.");
      await p.getByRole("button", { name: "Review what will be shared" }).click();
      await p.getByText("Exactly this text will be shared").waitFor({ timeout: 5000 });
      await p.waitForTimeout(300);
      await shot("journal_share_confirm", r, "Share-excerpt confirmation: exactly this text, only to Ash HQ, nothing else from the entry (not approved here)", false);
    });

    // ---- Planner, Assistant ----
    await tryDo("queue_plan", "/queue", async () => {
      await go("/queue");
      await p.getByRole("button", { name: "Suggest a plan" }).click();
      await p.locator(".lp-result, .lp-empty").first().waitFor({ timeout: 10000 });
      await p.waitForTimeout(400);
      await shot("queue_plan", "/queue", "Planner: a suggested plan for tonight (Ash HQ free-time window, labelled; nothing scheduled until you add it)");
    });
    await tryDo("assistant", "/assistant", async () => {
      await go("/assistant");
      await p.getByPlaceholder("Ask about your library…").fill("How has my taste changed since 2025?");
      await p.getByRole("button", { name: "Ask", exact: true }).click();
      await p.getByText("Understood as:").first().waitFor({ timeout: 10000 });
      await p.waitForTimeout(400);
      await shot("assistant_taste", "/assistant", "Assistant: \"How has my taste changed since 2025?\" — honestly says there isn't enough dated data before 2026");
      await p.getByPlaceholder("Ask about your library…").first().fill("What's closest to finishing?");
      await p.getByRole("button", { name: "Ask", exact: true }).first().click();
      await p.waitForTimeout(1800);
      await shot("assistant_finishing", "/assistant", "Assistant: \"What's closest to finishing?\" answered from your records");
    });
    await tryDo("together_space", "together", async () => { const r = need("together"); await go(r); await shot("together_space", r, "A shared viewing space with shared progress"); });

    // ---- Profile ----
    await tryDo("profile_preview", "/profile", async () => {
      await go("/profile");
      const pv = p.locator(".pe-preview").first();
      await pv.scrollIntoViewIfNeeded();
      await shot("profile_preview", "/profile", "Profile editor: the live preview of exactly what visitors see", false, pv);
    });

    // ---- Connected apps ----
    await tryDo("connections_manage", "/studio/connections", async () => {
      const ashId = (await eco("bridge.status")).connections?.find?.((c) => c.app === "ash_hq")?.id ?? 1;
      await eco("bridge.scope", { id: ashId, scope: "entertainment.memories.read", granted: true });
      const mem = await eco("memory.create", { title: `Lantern Fair night — ${nameOf(vp)} (fictional demo)`, body: "A fictional memory for the review screenshots.", kind: "memory" });
      await eco("memory.share", { id: mem.id, approved: true, confirm: true });
      await go("/studio/connections");
      const card = p.locator(`section[data-connection="${ashId}"]`).first();
      await card.getByRole("button", { name: "Manage" }).click();
      await p.waitForTimeout(500);
      await card.scrollIntoViewIfNeeded();
      await shot("connections_permissions", "/studio/connections", "Connected apps → Permissions: every scope named in plain words", false, card);
      const sw = card.locator("label.bx-scope", { hasText: "entertainment.memories.read" }).locator("input");
      await sw.click();
      await p.getByText(/queued event.* cancelled/).first().waitFor({ state: "attached", timeout: 8000 }); // a toast (hidden in captures)
      await card.getByRole("tab", { name: "Sync history" }).click();
      await card.getByRole("button", { name: "Cancelled / suspended" }).click();
      await card.locator(".bx-ev.s-cancelled").first().waitFor({ timeout: 8000 });
      await p.waitForTimeout(300);
      await shot("connections_history_cancelled", "/studio/connections", "Sync history after revoking the memories scope: the queued event is cancelled (never sent)", false, card);
      await card.getByRole("tab", { name: /Received copies/ }).click();
      await p.waitForTimeout(500);
      await shot("connections_copies", "/studio/connections", "Received copies from Ash HQ and what happens to them if you disconnect", false, card);
      await card.getByRole("tab", { name: "Settings" }).click();
      await card.getByRole("button", { name: "Disconnect…" }).click();
      const sheet = p.locator("dialog[open]").first();
      await sheet.waitFor({ timeout: 5000 });
      await p.waitForTimeout(400);
      await shot("connections_disconnect", "/studio/connections", "Disconnect sheet: what stops, what's kept, what's deleted (not confirmed)", false);
      await p.keyboard.press("Escape");
    });

    // ---- Imports, settings ----
    await tryDo("imports_dry_run", "/studio/imports", async () => {
      await go("/studio/imports");
      const row = p.locator("li, tr").filter({ hasText: /AniList/i }).filter({ has: p.getByRole("button", { name: "Open" }) }).first();
      await row.getByRole("button", { name: "Open" }).click();
      await p.waitForTimeout(800);
      const chip = p.getByRole("button", { name: /^Differences/ }).first();
      if (await chip.count()) { await chip.click(); await p.waitForTimeout(600); }
      await shot("imports_dry_run", "/studio/imports", "Imports: AniList dry run (fictional fixture) with a conflict awaiting review");
    });
    await tryDo("spoiler_rules", "/studio/settings", async () => {
      await go("/studio/settings");
      const sec = p.locator("section, .panel, .card").filter({ has: p.getByRole("heading", { name: "Spoiler rules" }) }).last();
      await sec.scrollIntoViewIfNeeded();
      await shot("spoiler_rules", "/studio/settings", "Spoiler rules settings", false, sec);
    });

    // ---- Overlays ----
    await tryDo("palette", "/ (command palette)", async () => {
      await go("/");
      if (vp === "desktop") await p.keyboard.press("Control+k");
      else await p.locator("button.search-trigger, .tabbar button[aria-label*=Search], button[aria-label*=Search]").first().click();
      await p.locator(".palette").first().waitFor({ timeout: 5000 });
      await p.keyboard.type("lantern");
      await p.waitForTimeout(900);
      await shot("palette", "/ (command palette)", "Command palette open: places, actions and fictional titles for \"lantern\"", false);
      await p.keyboard.press("Escape");
    });
    await tryDo("quick_capture", "/", async () => {
      await go("/");
      await p.getByRole("button", { name: "Quick capture: log something" }).first().click();
      await p.locator(".cap-body").waitFor({ timeout: 8000 });
      await p.waitForTimeout(700);
      await shot("quick_capture", "/", "Quick Capture open: one-tap next episode, film, chapter, session, note", false);
    });
    if (vp === "mobile")
      await tryDo("more_sheet", "/", async () => {
        await go("/");
        await p.locator(".tab-more").first().click();
        await p.locator("dialog.more-sheet[open]").waitFor({ timeout: 5000 });
        await p.waitForTimeout(700);
        await shot("more_sheet", "/", "Phone: the More sheet with every place", false);
      });
    await tryDo("error_state", "/queue (simulated failure)", async () => {
      await go("/queue");
      await p.route("**/api/eco", (route) => route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "The server is busy right now. Nothing was changed." }) }));
      setKeepToasts(true);
      await clean();
      await p.getByRole("button", { name: "Suggest a plan" }).click();
      await p.locator(".toast.error").first().waitFor({ timeout: 5000 });
      await p.waitForTimeout(300);
      await shot("error_state", "/queue (simulated failure)", "An error state: an action fails (server reply simulated as 503 in the browser) and says nothing was changed", false);
      setKeepToasts(false);
      await p.unroute("**/api/eco");
    });
    await tryDo("not_found", "/no-such-page", async () => { await go("/no-such-page-fictional", 500); await shot("not_found", "/no-such-page-fictional", "Not-found page", false); });

    // ---- Offline capture and sync conflict ----
    await tryDo("offline_capture", "/queue (offline) → /studio/devices", async () => {
      await syncConflict(p, ctx, vp, size, {
        offline: async () => { setKeepToasts(true); await clean(); await shot("offline_capture", "/queue (offline)", "Offline: a capture is kept on this device (\"Saved on this device\" chip) until it can sync", false); setKeepToasts(false); },
        conflict: async (c) => { await clean(); await shot("sync_conflict", "/studio/devices", "Back online: another device saved the same episode first, so this one shows a conflict that needs your choice", false); },
        resolved: async () => { await clean(); await shot("sync_resolved", "/studio/devices", "Conflict resolved by keeping the server's version; everything on this device is saved", false); },
      });
    });
  }, { pass });
  if (pass === 2) continue;

  // ---- Signed out / no cookies ----
  await run(BASE, null, vp, size, async ({ go, shot, tryDo }) => {
    await tryDo("login", "/login", async () => { await go("/login"); await shot("login", "/login", "Sign-in with password and passkey option", false); });
    await tryDo("public_profile", "/p/<token>", async () => { const r = `/p/${PROFILE_TOKEN}`; await go(r); await shot("public_profile", "/p/<unlisted demo link>", "The unlisted public profile, opened WITHOUT any cookies (what a visitor sees)"); });
    await tryDo("revoked_link", "/p/<revoked>", async () => {
      const r = `/p/${REVOKED_TOKEN}`;
      const res = await go(r, 600);
      if (res.status() !== 404) throw new Error(`expected 404, got ${res.status()}`);
      await shot("revoked_link", "/p/<revoked demo link>", "A revoked profile link: a plain 404, nothing about the profile revealed", false);
    });
  });

  // ---- Honest empty states, from a second server on an empty scratch database ----
  if (!emptyCookie) notCaptured.push({ name: "empty_*", route: "-", viewport: vp, reason: "SHOTS_EMPTY_URL not given (a second server on an empty database)" });
  else
    await run(EMPTY, emptyCookie, vp, size, async ({ go, shot, tryDo }) => {
      for (const [name, route, desc] of [
        ["empty_home", "/", "EMPTY DATABASE: Home before anything is added"],
        ["empty_journal", "/journal", "EMPTY DATABASE: Journal"],
        ["empty_history", "/history", "EMPTY DATABASE: Time Machine, nothing invented"],
        ["empty_tournaments", "/arena/tournaments", "EMPTY DATABASE: Tournaments"],
        ["empty_drafts", "/arena/drafts", "EMPTY DATABASE: Drafts"],
        ["empty_profile", "/profile", "EMPTY DATABASE: Profile (private by default)"],
        ["empty_connections", "/studio/connections", "EMPTY DATABASE: Connected apps, none connected"],
        ["empty_insights_ratings", "/insights/ratings", "EMPTY DATABASE: Rating intelligence, not enough data"],
      ]) await tryDo(name, route, async () => { await go(route); await shot(name, route, desc); });
    });
}
await browser.close();

for (const m of missing) notCaptured.push({ name: "discovery", route: "-", viewport: "all", reason: m });
const manifest = {
  note: "All screenshots use FICTIONAL demo data (scripts/demo/sprint05.seed.ts on the Sprint 04 demo) in a scratch copy, never the owner's library. Chromium only: tablet (820×1180) and mobile (390×844) are viewport emulation, not Safari or real devices. Connected apps are mock counterparts on the provisional protocol; external ratings are labelled FIXTURE. The sandbox date is 2027-01-01; activity is dated mostly in 2026. The run itself adds a few fictional records to its scratch copy (draft picks, a bracket per viewport, a show and a memory per viewport for the offline/conflict and cancelled-event flows). Full-page captures hide the fixed Capture button and phone tab bar (viewport-sized captures show them). Empty-state screens come from a second server on an empty scratch database and are labelled EMPTY DATABASE.",
  shots,
  notCaptured,
  errors,
};
fs.writeFileSync(`${OUT}/manifest.json`, JSON.stringify(manifest, null, 2));
console.log(`shots: ${shots.length}\nnot captured: ${notCaptured.length}${notCaptured.map((m) => `\n  ${m.viewport} ${m.name}: ${m.reason}`).join("")}\npage errors: ${errors.length}${errors.slice(0, 20).map((e) => `\n  ${e}`).join("")}`);
