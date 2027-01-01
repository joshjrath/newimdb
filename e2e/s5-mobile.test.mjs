// Sprint 05 (ux area): iPhone / iPad layout checks and the Workflow K basics, end to end against a
// real production build.
//
// CHROMIUM EMULATION ONLY. Every check below runs in Playwright Chromium with an iPhone/iPad-sized
// viewport, touch and a mobile user agent. It is NOT WebKit and NOT a physical device: Safari's
// dynamic toolbars, the real on-screen keyboard and home-indicator insets are not reproduced. The
// manual real-device checklist is in docs/sprint05/IOS_COMPATIBILITY_REPORT.layout.md, and the
// Sprint 04 WebKit test (e2e/s4-device.test.mjs) stays in place and skips when WebKit is absent.
//
// Viewports: 375x667 (iPhone SE), 390x844 (iPhone 13/14), 430x932 (iPhone Pro Max),
// 820x1180 (iPad Air portrait, phone layout) and 1180x820 (iPad Air landscape, rail layout).
// At each: no horizontal overflow, the tab bar is visible (phone layout) or the rail is (landscape),
// Quick Capture never covers the last interactive element, dialogs fit in the viewport, and star
// rating cells are at least 44px.
// Workflow K (phone, 390x844): add a title by hand, mark the next episode with one tap, rate it
// with the stars, and log it through Quick Capture from the tab bar.
//
// ALL DATA IS FICTIONAL and lives in a fresh temporary DATA_DIR that is deleted afterwards.
// Run: npm run build && node --test --test-concurrency=1 e2e/s5-mobile.test.mjs
// Optional: MOBILE_SHOTS=<dir> saves screenshots (deviceScaleFactor 1); MOBILE_PORT picks the port (3270-3279).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, devices } from "playwright";

const PASSWORD = "e2e-owner-password-123";
const root = path.resolve(import.meta.dirname, "..");
const hash = execFileSync("node", [path.join(root, "scripts/hash-password.ts"), PASSWORD]).toString().trim();
const SHOTS = process.env.MOBILE_SHOTS || null;
let S, browser;

const UA_IPHONE = devices["iPhone 13"].userAgent;
const UA_IPAD = devices["iPad Pro 11"].userAgent;
const VIEWPORTS = [
  { name: "iphone-se-375x667", width: 375, height: 667, ua: UA_IPHONE, phone: true },
  { name: "iphone-390x844", width: 390, height: 844, ua: UA_IPHONE, phone: true },
  { name: "iphone-max-430x932", width: 430, height: 932, ua: UA_IPHONE, phone: true },
  { name: "ipad-portrait-820x1180", width: 820, height: 1180, ua: UA_IPAD, phone: true },
  { name: "ipad-landscape-1180x820", width: 1180, height: 820, ua: UA_IPAD, phone: false },
];

async function startServer() {
  const port = Number(process.env.MOBILE_PORT || 3271 + Math.floor(Math.random() * 8));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "watch-e2e-s5mobile-"));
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
async function call(method, url, body) {
  const r = await fetch(S.base + url, { method, headers: { "Content-Type": "application/json", Cookie: S.cookie, Origin: S.base }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => null);
  if (r.status >= 400) throw new Error(`${method} ${url} → ${r.status} ${JSON.stringify(j)}`);
  return j;
}
async function ctx(vp) {
  const c = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, userAgent: vp.ua, isMobile: vp.width < 1000, hasTouch: true, deviceScaleFactor: 1, reducedMotion: "reduce" });
  const [name, value] = S.cookie.split("=");
  await c.addCookies([{ name, value, url: S.base }]);
  return c;
}
/** Navigate, then give client effects a moment (networkidle can wait forever on a live sync ping). */
async function go(p, route) {
  await p.goto(S.base + route, { waitUntil: "load" });
  await p.waitForLoadState("networkidle", { timeout: 4000 }).catch(() => {});
}
const shot = async (p, name) => SHOTS && p.screenshot({ path: path.join(SHOTS, `${name}.png`) });
const ids = {};

before(async () => {
  S = await startServer();
  browser = await chromium.launch();
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  // Seeded, fictional library: an anime in progress (3 of 12), a rated movie and a franchise.
  const anime = await call("POST", "/api/media", {
    type: "anime", metadata: { title: "Fictional Lantern Reef", year: 2025 }, review: { rating: 4, status: "watching" },
    segments: [{ kind: "season", label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: 12 }],
  });
  ids.anime = anime.media.id;
  const eps = (await call("GET", `/api/media/${ids.anime}`)).media.segments[0].episodes.sort((a, b) => a.number - b.number);
  await call("POST", `/api/media/${ids.anime}/episodes/bulk`, { episodeIds: eps.slice(0, 3).map((e) => e.id), action: "watched" });
  const movie = await call("POST", "/api/media", { type: "movie", metadata: { title: "Fictional Harbour Lights", year: 2024 }, review: { rating: 4.5, status: "completed" } });
  ids.movie = movie.media.id;
  const f = await call("POST", "/api/eco", { action: "franchise.create", args: { name: "Fictional Lantern universe", mediaIds: [ids.anime, ids.movie] } }).catch(() => null);
  ids.franchise = f?.result?.id ?? null;
  ids.animeHref = (await call("GET", `/api/media/${ids.anime}`)).media.href ?? `/watch/anime/${ids.anime}`;
});

after(async () => {
  await browser?.close();
  S?.proc.kill();
  if (S?.dataDir) fs.rmSync(S.dataDir, { recursive: true, force: true });
});

/** Layout facts for the current page, measured in the browser. */
const measure = (p) =>
  p.evaluate(() => {
    const vis = (el) => {
      if (!el) return null;
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) === 0 || r.width === 0 || r.height === 0) return null;
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height };
    };
    return {
      sw: document.documentElement.scrollWidth,
      iw: window.innerWidth,
      ih: window.innerHeight,
      tabbar: vis(document.querySelector(".tabbar")),
      rail: vis(document.querySelector(".rail")),
      fab: vis(document.querySelector(".cap-fab")),
    };
  });

/** Scroll to the bottom and return the last visible interactive element in the page content. */
const lastInteractive = (p) =>
  p.evaluate(async () => {
    window.scrollTo(0, document.documentElement.scrollHeight);
    await new Promise((r) => setTimeout(r, 250));
    const els = [...document.querySelectorAll("#main a[href], #main button, #main input, #main select, #main textarea")].filter((el) => {
      if (el.closest(".tabbar, .topline, dialog, .cap-fab")) return false;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none";
    });
    const el = els.at(-1);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, text: (el.textContent || el.getAttribute("aria-label") || el.tagName).trim().slice(0, 40) };
  });
const overlaps = (a, b) => a && b && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

for (const vp of VIEWPORTS) {
  test(`layout at ${vp.name} (Chromium emulation)`, async () => {
    const c = await ctx(vp);
    const p = await c.newPage();
    const errors = [];
    p.on("pageerror", (e) => errors.push(String(e)));
    const routes = ["/", "/studio/new?type=tv", ids.animeHref, "/anime", "/watch/anime", "/calendar", "/stats", "/rankings", "/journal", "/arena/tournaments", "/studio/settings", "/search?q=lantern"];
    if (ids.franchise) routes.push(`/franchises/${ids.franchise}`);
    for (const route of routes) {
      await go(p, route);
      const m = await measure(p);
      assert.ok(m.sw <= m.iw + 1, `${vp.name} ${route}: no horizontal overflow (scrollWidth ${m.sw} > ${m.iw})`);
      if (vp.phone) {
        assert.ok(m.tabbar, `${vp.name} ${route}: tab bar visible`);
        assert.ok(m.tabbar.bottom <= m.ih + 1 && m.tabbar.top >= m.ih - 120, `${vp.name} ${route}: tab bar docked at the bottom`);
        assert.equal(m.fab, null, `${vp.name} ${route}: no floating capture button on phones (it is in the tab bar)`);
      } else {
        assert.ok(m.rail, `${vp.name} ${route}: rail visible`);
      }
      const last = await lastInteractive(p);
      if (last) {
        const after = await measure(p);
        assert.ok(!overlaps(last, after.fab), `${vp.name} ${route}: capture button covers the last control "${last.text}"`);
        assert.ok(!overlaps(last, after.tabbar), `${vp.name} ${route}: tab bar covers the last control "${last.text}"`);
      }
    }
    await go(p, "/");
    await shot(p, `${vp.name}-home`);

    // Star rating cells on the title page: at least 44x44 on touch screens.
    await go(p, ids.animeHref);
    const stars = await p.$$eval(".star-input .star-btn", (els) => els.map((e) => e.getBoundingClientRect()).map((r) => ({ w: r.width, h: r.height })));
    assert.ok(stars.length >= 5, `${vp.name}: star input present`);
    for (const s of stars) assert.ok(s.w >= 44 && s.h >= 44, `${vp.name}: star cell ${s.w}x${s.h} is at least 44x44`);
    await shot(p, `${vp.name}-title`);

    // Dialogs fit inside the viewport: Quick Capture, and the More sheet on phones.
    await p.getByRole("button", { name: "Quick capture: log something" }).first().click();
    const dlg = p.locator("dialog[open]").first();
    await dlg.waitFor();
    let r = await dlg.boundingBox();
    assert.ok(r && r.x >= -1 && r.y >= -1 && r.x + r.width <= vp.width + 1 && r.y + r.height <= vp.height + 1, `${vp.name}: capture dialog within the viewport ${JSON.stringify(r)}`);
    if (vp.phone) {
      const m2 = await measure(p);
      assert.equal(m2.fab, null, `${vp.name}: no floating capture button while a dialog is open`);
    } else {
      // Rail layout: Capture is docked in the top bar (never floating), so it cannot cover a dialog.
      const pos = await p.$eval(".topline .cap-fab", (el) => getComputedStyle(el).position);
      assert.equal(pos, "static", `${vp.name}: capture button docked in the top bar`);
    }
    await shot(p, `${vp.name}-capture-dialog`);
    await p.keyboard.press("Escape");
    await p.waitForFunction(() => !document.querySelector("dialog[open]"));
    if (vp.phone) {
      await p.locator(".tabbar .tab-more").click();
      const more = p.locator("dialog.more-sheet[open]");
      await more.waitFor();
      r = await more.boundingBox();
      assert.ok(r && r.y >= -1 && r.y + r.height <= vp.height + 1 && r.x + r.width <= vp.width + 1, `${vp.name}: More sheet within the viewport ${JSON.stringify(r)}`);
      for (const label of ["Calendar", "Collections", "Rankings", "Insights", "History", "Assistant", "Studio"]) assert.ok(await more.getByText(label, { exact: true }).first().isVisible(), `${vp.name}: More sheet lists ${label}`);
      await shot(p, `${vp.name}-more-sheet`);
      await p.keyboard.press("Escape");
    }
    assert.deepEqual(errors, [], `${vp.name}: no page errors`);
    await c.close();
  });
}

test("Workflow K on a phone (390x844, Chromium emulation): add a title, mark an episode, rate, capture", async () => {
  const vp = VIEWPORTS[1];
  const c = await ctx(vp);
  const p = await c.newPage();
  const errors = [];
  p.on("pageerror", (e) => errors.push(String(e)));

  // 1. Add a title by hand (TV, 6 episodes).
  await go(p, "/studio/new?type=tv");
  const form = p.locator("form", { hasText: "Add by hand" });
  await form.getByLabel("Title").fill("Fictional Quiet Orbit");
  await form.getByLabel("Year").fill("2026");
  await form.getByLabel("Episodes per season").fill("6");
  const add = form.getByRole("button", { name: "Add", exact: true });
  // Focus scrolls it clear of the tab bar (scroll-padding), as a keyboard or screen-reader user would.
  await add.focus();
  const clear = await add.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const t = document.querySelector(".tabbar").getBoundingClientRect();
    return r.bottom <= t.top;
  });
  assert.ok(clear, "a focused control is never under the tab bar");
  await add.click();
  await p.waitForURL(/\/studio\/\d+/).catch(async (e) => {
    if (SHOTS) await p.screenshot({ path: path.join(SHOTS, "workflow-k-add-failed.png"), fullPage: true });
    throw e;
  });
  const id = Number(new URL(p.url()).pathname.split("/").pop());
  const created = (await call("GET", `/api/media/${id}`)).media;
  assert.equal(created.title, "Fictional Quiet Orbit");
  assert.equal(created.segments[0].episodes.length, 6);

  // 2. One tap on the title page marks the next episode watched.
  const href = created.href ?? `/watch/tv/${id}`;
  await go(p, href);
  await shot(p, "workflow-k-title");
  const next = p.locator(".ux-nextup-btn");
  await next.waitFor();
  assert.match(await next.innerText(), /Watched S1\s?E1/);
  await next.click();
  await p.locator(".ux-nextup-done").waitFor();
  const eps1 = (await call("GET", `/api/media/${id}`)).media.segments[0].episodes.sort((a, b) => a.number - b.number);
  assert.equal(eps1[0].state, "watched");
  assert.equal(eps1.filter((e) => e.state === "watched").length, 1, "exactly one episode marked");

  // 3. Rate it 4 stars with a tap on the fourth star (right half = whole star).
  await p.locator(".star-input .star-btn").nth(3).locator(".half.r").click();
  await p.waitForFunction(async (mid) => {
    const r = await fetch(`/api/media/${mid}`).then((x) => x.json());
    return r.media.review?.rating === 4;
  }, id, { timeout: 10_000 });

  // 4. Quick Capture from the tab bar: log the next episode.
  await p.locator(".tabbar .tab-capture").click();
  const dlg = p.locator("dialog[open]").first();
  await dlg.waitFor();
  const row = dlg.locator(".cap-list li", { hasText: "Fictional Quiet Orbit" });
  await row.waitFor();
  await row.getByRole("button", { name: "Done ✓" }).click();
  await p.waitForFunction(async (mid) => {
    const r = await fetch(`/api/media/${mid}`).then((x) => x.json());
    return r.media.segments[0].episodes.filter((e) => e.state === "watched").length === 2;
  }, id, { timeout: 10_000 });
  await shot(p, "workflow-k-captured");
  assert.deepEqual(errors, []);
  await c.close();
});
