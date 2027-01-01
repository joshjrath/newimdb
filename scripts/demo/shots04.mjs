// Sprint 04 review screenshots. FICTIONAL demo data only, served from a scratch copy (never a real library).
//
//   SHOTS_PASSWORD=... node scripts/demo/shots04.mjs <baseUrl> <outDir>
//   (optional) SHOTS_EMPTY_URL=http://localhost:3101  a second server on an EMPTY scratch database, for honest empty states
//
// Build the data with scripts/demo/sprint04.seed.ts first. Writes <outDir>/<viewport>/<name>.png and
// <outDir>/manifest.json: every capture with its route and description, plus every screen that could
// NOT be captured and why (nothing is skipped silently). Chromium only.
import { chromium } from "playwright";
import fs from "node:fs";

const [BASE, OUT] = process.argv.slice(2);
if (!BASE || !OUT) {
  console.error("Usage: SHOTS_PASSWORD=... node scripts/demo/shots04.mjs <baseUrl> <outDir>");
  process.exit(2);
}
// The e2e suite's local test password is the default; pass SHOTS_PASSWORD for anything else.
const PASSWORD = process.env.SHOTS_PASSWORD || "e2e-owner-password-123";
const EMPTY = process.env.SHOTS_EMPTY_URL || "";
const VPS = { desktop: { width: 1440, height: 900 }, tablet: { width: 820, height: 1180 }, mobile: { width: 390, height: 844 } };
const DATA = "fictional demo data";

async function login(base) {
  const r = await fetch(base + "/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json", Origin: base }, body: JSON.stringify({ password: PASSWORD }) });
  if (!r.ok) throw new Error(`Login to ${base} failed (${r.status}). Is SHOTS_PASSWORD the server's OWNER_PASSWORD?`);
  const c = r.headers.get("set-cookie").split(";")[0];
  const i = c.indexOf("=");
  return { name: c.slice(0, i), value: c.slice(i + 1), url: base };
}
const cookie = await login(BASE);
const emptyCookie = EMPTY ? await login(EMPTY) : null;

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
await discover("anime", "/watch/anime", slug(/^\/watch\/anime\/\d+-starfall-tides$/));
await discover("game", "/games", slug(/^\/watch\/games\/\d+-hollowlight$/));
await discover("vn", "/games", slug(/^\/watch\/games\/\d+-letters-under-moonglass$/));
await discover("audiobook", "/reading", slug(/\/\d+-the-orchard-keeper-?s-voice$/));
await discover("webtoon", "/reading", slug(/\/\d+-rooftop-signal$/));
await discover("universe", "/franchises", (a) => /^\/franchises\/\d+$/.test(a.href) && /Starfall Universe/.test(a.text));
await discover("awards2026", "/awards", (a) => /^\/awards\/\d+$/.test(a.href) && /2026/.test(a.text));
await discover("awards2027", "/awards", (a) => /^\/awards\/\d+$/.test(a.href) && /2027/.test(a.text));
await discover("nova", "/characters", (a) => /^\/characters\/\d+$/.test(a.href) && /Nova Reyes/.test(a.text));
await discover("iris", "/characters", (a) => /^\/characters\/\d+$/.test(a.href) && /Iris Vantor/.test(a.text));
await discover("guild", "/lore", (a) => /^\/lore\/\d+$/.test(a.href) && /Lantern Guild/.test(a.text));
const idOf = (href) => href && Number(/\/(\d+)(?:-|$)/.exec(href)?.[1]);
const movieId = async (re) => idOf(anchors(await html("/watch/movies")).find(slug(re))?.href);
const comet = await movieId(/^\/watch\/movies\/\d+-paper-comet$/).catch(() => null);
const orchard = await movieId(/^\/watch\/movies\/\d+-the-glass-orchard$/).catch(() => null);
const need = (k) => { if (!found[k]) throw new Error(`the demo record for "${k}" wasn't found (${missing.find((m) => m.startsWith(k)) ?? "run the Sprint 04 seed"})`); return found[k]; };

// ---- Capture ----
const browser = await chromium.launch();
const shots = [];
const notCaptured = [];
const errors = [];

async function run(base, ck, vp, size, fn) {
  const ctx = await browser.newContext({ viewport: size, deviceScaleFactor: 2, reducedMotion: "reduce" });
  if (ck) await ctx.addCookies([ck]);
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(`${vp} ${p.url()}: ${e.message.split("\n")[0]}`));
  const clean = () => p.evaluate(() => document.querySelectorAll(".update-card").forEach((e) => e.remove())).catch(() => {});
  const settle = async () => { await p.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {}); await p.waitForTimeout(400); await clean(); };
  const go = async (route) => {
    const res = await p.goto(base + route, { waitUntil: "load", timeout: 45000 });
    if (res && res.status() >= 400) throw new Error(`HTTP ${res.status()} for ${route}`);
    await settle();
    const bad = await p.locator("text=/Application error|This page couldn.t load|Internal Server Error/").count();
    if (bad) throw new Error(`error page shown for ${route}`);
  };
  const shot = async (name, route, desc, full = true, el = null) => {
    await clean();
    const path = `${OUT}/${vp}/${name}.png`;
    // In a full-page capture the floating Capture button and the phone tab bar (both fixed) land mid-page
    // over content: hide them there (they stay in viewport-sized captures, where they sit as you'd see them).
    // Full-page captures start from the top, or sticky bars land mid-image.
    if (full && !el) { await p.evaluate(() => window.scrollTo(0, 0)); await p.waitForTimeout(250); }
    const hideFab = full && !el ? await p.addStyleTag({ content: ".cap-fab,.tabbar{visibility:hidden !important}" }).catch(() => null) : null;
    if (el) await el.screenshot({ path });
    else await p.screenshot({ path, fullPage: full });
    if (hideFab) await hideFab.evaluate((n) => n.remove()).catch(() => {});
    shots.push({ file: `${vp}/${name}.png`, route, desc, viewport: vp, data: DATA });
  };
  const tryDo = async (name, route, fn2) => {
    try { await fn2(); } catch (e) { notCaptured.push({ name, route, viewport: vp, reason: String(e.message).split("\n")[0] }); }
  };
  try { await fn({ p, ctx, go, shot, tryDo, settle }); } finally { await ctx.close(); }
}

async function openEpisodeGuide(p) {
  const tab = p.getByRole("tab", { name: "Episode guide" }).first();
  await tab.scrollIntoViewIfNeeded();
  await tab.click();
  await p.locator(".an-ep-row").first().waitFor({ timeout: 10000 });
}

const PAGES = [
  ["home", "/", "Home with a customised layout (Quick capture first, Pulse hidden)"],
  ["anime_hq", "/anime", "Anime HQ: watching, airing, arcs and manga progress"],
  ["anime_season", "/anime/season", "Seasonal anime browse (fictional cached catalogue)"],
  ["anime_insights", "/anime/insights", "Anime insights"],
  ["characters", "/characters", "Characters with criteria leaderboards; a character beyond your progress is a hidden placeholder"],
  ["lore", "/lore", "Factions & lore (a later-revealed organisation is counted, not named)"],
  ["lab", "/lab", "Rating Lab: templates and criteria across titles"],
  ["compare", "/compare", "Compare: saved comparisons"],
  ["hall", "/hall", "Hall of Fame"],
  ["awards", "/awards", "Specular Awards archive (2026 finalised, 2027 draft)"],
  ["moments", "/moments", "Moments with collections"],
  ["memories", "/memories", "Memory Vault: undated memories stay undated; two approved for Ash HQ"],
  ["wiki", "/wiki", "Personal wiki: personal notes, theories, verified notes, one withheld"],
  ["search", "/search?q=lantern", "Search 2.0: titles, characters, lore, moments, memories, wiki, episodes"],
  ["review", "/studio/review", "Metadata Review: missing artwork, possible duplicates, gaps (nothing changes until approved)"],
  ["games", "/games", "Games overview"],
  ["reading", "/reading", "Reading: books, audiobooks, manga, webtoons"],
  ["collection", "/collection", "Collection Room: editions, shelves, wishlist, recorded prices per currency"],
  ["challenges", "/challenges", "Challenges: active (reminder on), completed and archived"],
  ["connections", "/studio/connections", "Connected apps: Ash HQ and Specular HQ (mock counterparts, provisional protocol)"],
  ["recently_deleted", "/studio/recently-deleted", "Recently deleted: exact restores for 14 days"],
  ["devices", "/studio/devices", "Devices & offline: install steps, sync queue, passkeys, notifications"],
  ["offline", "/offline", "The offline page"],
];

for (const [vp, size] of Object.entries(VPS)) {
  fs.mkdirSync(`${OUT}/${vp}`, { recursive: true });
  await run(BASE, cookie, vp, size, async ({ p, ctx, go, shot, tryDo, settle }) => {
    for (const [name, route, desc] of PAGES) await tryDo(name, route, async () => { await go(route); await shot(name, route, desc); });

    await tryDo("home_capture", "/", async () => {
      await go("/");
      await p.getByRole("button", { name: "Quick capture: log something" }).first().click();
      await p.locator(".cap-body").waitFor({ timeout: 8000 });
      await p.waitForTimeout(700);
      await shot("home_capture", "/", "Quick Capture sheet open (one-tap next episode, film, chapter, session, note)", false);
    });

    await tryDo("title_anime", "anime title", async () => {
      const r = need("anime");
      await go(r);
      await shot("title_anime", r, "Anime title: sagas/arcs, episode intelligence (canon/filler/recap with provenance), themes, credits, adaptation, paginated episodes");
    });
    await tryDo("title_anime_episodes_p2", "anime title", async () => {
      const r = need("anime");
      await go(r);
      await openEpisodeGuide(p);
      const next = p.getByRole("button", { name: "Next →" }).first();
      await next.scrollIntoViewIfNeeded();
      await next.click();
      await settle();
      const list = p.locator(".an-ep-row").first();
      await list.scrollIntoViewIfNeeded();
      await shot("title_anime_episodes_p2", r, "Paginated episode list, page 2", false);
    });
    await tryDo("episode_correction", "anime title", async () => {
      const r = need("anime");
      await go(r);
      await openEpisodeGuide(p);
      const row = p.locator(".an-ep-row").first();
      await row.scrollIntoViewIfNeeded();
      await row.click();
      const save = p.getByRole("button", { name: "Save correction" }).first();
      await save.waitFor({ timeout: 8000 });
      await save.scrollIntoViewIfNeeded();
      await p.waitForTimeout(300);
      await shot("episode_correction", r, "Episode correction flow: canon/filler/recap label, your correction is kept over provider data; review and rewatch log", false);
    });

    await tryDo("universe_graph", "universe", async () => {
      const r = need("universe");
      await go(r);
      await shot("universe", r, "Franchise universe page: order, connections, Universe Explorer, characters, lore, sagas, moments");
      const map = p.locator("section[aria-labelledby=uv-map]").first();
      await map.scrollIntoViewIfNeeded();
      await shot("universe_graph", r, "Universe Explorer: relationship map (source, sequel, side story, companion, remake, alternate timeline, your own link)", false, map);
    });
    await tryDo("universe_list", "universe", async () => {
      const r = need("universe");
      await go(r);
      const d = p.locator("details.an-details").first();
      if (!(await d.evaluate((e) => e.open))) await d.locator("summary").click();
      await d.scrollIntoViewIfNeeded();
      await p.waitForTimeout(200);
      await shot("universe_list", r, "Universe Explorer: the same connections as an accessible list", false, d);
    });

    await tryDo("character_profile", "character", async () => { const r = need("nova"); await go(r); await shot("character_profile", r, "Character profile: aliases, versions, criteria, relations (later ones withheld), affiliations, voice credits"); });
    await tryDo("character_profile_2", "character", async () => { const r = need("iris"); await go(r); await shot("character_profile_2", r, "Character profile: a mentor with faction links"); });
    await tryDo("lore_entity", "lore", async () => { const r = need("guild"); await go(r); await shot("lore_entity", r, "Lore entity: faction with linked characters and places"); });
    await tryDo("lab_title", "lab", async () => { const id = idOf(need("anime")); const r = `/lab?title=${id}`; await go(r); await shot("lab_title", r, "Rating Lab for one title: criteria scores, arc/season ratings, history (overall rating untouched)"); });
    await tryDo("compare_view", "compare", async () => {
      if (!comet || !orchard) throw new Error("the fictional films weren't found");
      const r = `/compare?s=media:${idOf(need("anime"))},media:${comet},media:${orchard}`;
      await go(r);
      await shot("compare_view", r, "Comparison: opinion, records (recorded vs estimated time) and metadata kept apart");
    });
    await tryDo("awards_2026", "awards", async () => { const r = need("awards2026"); await go(r); await shot("awards_2026", r, "Specular Awards 2026: finalised ceremony with categories, nominees and hand-picked winners (read-only)"); });
    await tryDo("awards_2027_voting", "awards", async () => {
      const r = need("awards2027");
      await go(r);
      const v = p.locator(".dp-vote-side").first();
      await v.waitFor({ timeout: 8000 });
      await v.scrollIntoViewIfNeeded();
      await shot("awards_2027_voting", r, "Specular Awards 2027 draft: head-to-head voting helps rank nominees, never picks the winner; other categories still empty", false);
    });
    await tryDo("moments_log", "/moments", async () => {
      await go("/moments");
      await p.getByRole("button", { name: "+ Log a moment" }).click();
      await p.waitForTimeout(600);
      await shot("moments_log", "/moments", "Moments: logging sheet open", false);
    });
    await tryDo("memories_share", "/memories", async () => {
      await go("/memories");
      await p.getByRole("button", { name: "Approve for Ash HQ…" }).first().click();
      const d = p.getByRole("alertdialog", { name: "Approve for Ash HQ" }).first();
      await d.waitFor({ timeout: 5000 });
      await d.scrollIntoViewIfNeeded();
      await p.waitForTimeout(300);
      await shot("memories_share", "/memories", "Memory Vault: approving a memory for Ash HQ asks first and says exactly what is (and isn't) sent; two are already approved", false);
    });
    await tryDo("wiki_note", "/wiki/starfall-world-guide", async () => {
      const r = "/wiki/starfall-world-guide";
      await go(r);
      await p.getByRole("button", { name: /^History \(/ }).first().click();
      await p.waitForTimeout(700);
      await shot("wiki_note", r, "Wiki note: links to lore, backlinks from other notes, revision history open");
    });
    await tryDo("wiki_theory", "/wiki/theory-iris-was-tidewatch", async () => { const r = "/wiki/theory-iris-was-tidewatch"; await go(r); await shot("wiki_theory", r, "A theory (labelled as such) linking a character, a title and another note"); });
    await tryDo("game_title", "game", async () => { const r = need("game"); await go(r); await shot("game_title", r, "Game: playthrough details, quests, bosses ranked by your rating, endings, achievements; recorded time only"); });
    await tryDo("vn_title", "visual novel", async () => { const r = need("vn"); await go(r); await shot("vn_title", r, "Visual novel (a game subtype): routes and endings"); });
    await tryDo("audiobook_title", "audiobook", async () => { const r = need("audiobook"); await go(r); await shot("audiobook_title", r, "Audiobook: listening minutes recorded, never estimated"); });
    await tryDo("webtoon_title", "webtoon", async () => { const r = need("webtoon"); await go(r); await shot("webtoon_title", r, "Webtoon (a manga subtype) with chapter progress"); });
    await tryDo("imports_dry_run", "/studio/imports", async () => {
      await go("/studio/imports");
      const row = p.locator("li, tr").filter({ hasText: /AniList/i }).filter({ has: p.getByRole("button", { name: "Open" }) }).first();
      await row.getByRole("button", { name: "Open" }).click();
      await p.waitForTimeout(800);
      const chip = p.getByRole("button", { name: /^Differences/ }).first();
      if (await chip.count()) { await chip.click(); await p.waitForTimeout(600); }
      await shot("imports_dry_run", "/studio/imports", "Imports: AniList dry run (fictional fixture) with a conflict awaiting review; your rating is kept unless you choose otherwise");
    });
    await tryDo("devices_queue", "/studio/devices", async () => {
      await go("/studio/devices");
      await p.getByRole("button", { name: "Quick capture: log something" }).first().click();
      await p.locator(".cap-body").waitFor({ timeout: 8000 });
      await p.getByRole("button", { name: "Just a note" }).click();
      await ctx.setOffline(true);
      await p.locator(".cap-body textarea").first().fill("Offline note from the demo (fictional).");
      await p.getByRole("button", { name: "Save note" }).click();
      await p.waitForTimeout(900);
      const h = p.locator("#dv-sync-h");
      await h.scrollIntoViewIfNeeded();
      await shot("devices_queue", "/studio/devices (offline)", "Sync queue panel while offline: the capture waits on this device until it can sync", false);
      await ctx.setOffline(false);
      await p.waitForTimeout(1500);
    });
    await tryDo("palette", "/ (Ctrl+K)", async () => {
      await go("/");
      await p.keyboard.press("Control+k");
      await p.waitForTimeout(400);
      await p.keyboard.type("lab");
      await p.waitForTimeout(500);
      await shot("palette", "/ (Ctrl+K)", "Command palette finds the new places (Rating Lab, etc.)", false);
    });
    await tryDo("palette_memory", "/ (Ctrl+K)", async () => {
      await go("/");
      await p.keyboard.press("Control+k");
      await p.waitForTimeout(400);
      await p.keyboard.type("memory");
      await p.waitForTimeout(500);
      await shot("palette_memory", "/ (Ctrl+K)", "Command palette: Memory Vault, Moments, Wiki", false);
    });
    await tryDo("subnav", "/characters", async () => {
      await go("/characters");
      const g = p.locator(".dept-sub-pages").first();
      if (vp === "desktop") await shot("subnav", "/characters", "Department sub-navigation (Rankings: Characters, Lore, Rating Lab, Compare, Arena, Hall of Fame, Awards, Moments)", false, p.locator(".dept-sub-pages").first().locator("xpath=ancestor::nav[1]").or(g).first());
      else {
        const more = p.locator(".tab-more").first();
        if (!(await g.isVisible()) && (await more.count())) { await more.click(); await p.waitForTimeout(900); }
        await shot("subnav", "/characters", "Department sub-navigation on a smaller screen", false);
      }
    });
  });

  // Signed out: the login page with the passkey option.
  await run(BASE, null, vp, size, async ({ go, shot, tryDo }) => {
    await tryDo("login", "/login", async () => { await go("/login"); await shot("login", "/login", "Sign-in with password and passkey option", false); });
  });

  // Honest empty states, from a second server on an empty scratch database.
  if (!emptyCookie) notCaptured.push({ name: "empty_*", route: "-", viewport: vp, reason: "SHOTS_EMPTY_URL not given (a second server on an empty database)" });
  else
    await run(EMPTY, emptyCookie, vp, size, async ({ go, shot, tryDo }) => {
      for (const [name, route, desc] of [
        ["empty_moments", "/moments", "EMPTY DATABASE: Moments before anything is logged"],
        ["empty_memories", "/memories", "EMPTY DATABASE: Memory Vault, nothing invented"],
        ["empty_awards", "/awards", "EMPTY DATABASE: no ceremonies yet"],
        ["empty_collection", "/collection", "EMPTY DATABASE: Collection Room"],
        ["empty_challenges", "/challenges", "EMPTY DATABASE: Challenges"],
        ["empty_characters", "/characters", "EMPTY DATABASE: Characters"],
        ["empty_recently_deleted", "/studio/recently-deleted", "EMPTY DATABASE: nothing recently deleted"],
      ]) await tryDo(name, route, async () => { await go(route); await shot(name, route, desc); });
    });
}
await browser.close();

for (const m of missing) notCaptured.push({ name: "discovery", route: "-", viewport: "all", reason: m });
const manifest = {
  note: "All screenshots use FICTIONAL demo data (scripts/demo/sprint04.seed.ts) in a scratch copy, never the owner's library. Connected apps are mock counterparts on the provisional protocol. External catalogue providers are not configured, so catalogue data is a small fictional cache. The sandbox date is 2027-01-01; activity is dated mostly in 2026. Full-page captures hide the fixed Capture button and phone tab bar (viewport-sized captures show them). Empty-state screens come from a second server on an empty scratch database and are labelled EMPTY DATABASE.",
  shots,
  notCaptured,
  errors,
};
fs.writeFileSync(`${OUT}/manifest.json`, JSON.stringify(manifest, null, 2));
console.log(`shots: ${shots.length}\nnot captured: ${notCaptured.length}${notCaptured.map((m) => `\n  ${m.viewport} ${m.name}: ${m.reason}`).join("")}\npage errors: ${errors.length}${errors.slice(0, 10).map((e) => `\n  ${e}`).join("")}`);
