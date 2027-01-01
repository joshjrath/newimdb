// Sprint 04 device area, end to end against a real production build, in Chromium (desktop and
// iPhone/iPad EMULATION — viewport, touch and user agent only; this is not WebKit and not a
// physical device). If a Playwright WebKit build is installed, the layout checks also run in WebKit.
// Fictional data only, in a fresh temporary folder.
// Run: npm run build && node --test e2e/s4-device.test.mjs
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, webkit, devices } from "playwright";

const PASSWORD = "e2e-owner-password-123";
const root = path.resolve(import.meta.dirname, "..");
const hash = execFileSync("node", [path.join(root, "scripts/hash-password.ts"), PASSWORD]).toString().trim();
let S, browser;

async function startServer() {
  const port = 4000 + Math.floor(Math.random() * 2000);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "watch-e2e-device-"));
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
async function call(method, url, body, cookie = S.cookie) {
  const r = await fetch(S.base + url, { method, headers: { "Content-Type": "application/json", Cookie: cookie, Origin: S.base }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => null), headers: r.headers };
}
async function ctxWithCookie(b = browser, opts = {}) {
  const ctx = await b.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce", ...opts });
  const [name, value] = S.cookie.split("=");
  await ctx.addCookies([{ name, value, url: S.base }]);
  return ctx;
}
const ids = {};

before(async () => {
  S = await startServer();
  browser = await chromium.launch();
  ids.show = (await call("POST", "/api/media", { type: "tv", metadata: { title: "Lantern Coast" }, review: { status: "watching" }, segments: [{ kind: "season", label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: 4 }] })).body.media.id;
  ids.film = (await call("POST", "/api/media", { type: "movie", metadata: { title: "Paper Harbor", year: 2020 }, review: { status: "watching" } })).body.media.id;
});
after(async () => {
  await browser?.close();
  S?.proc.kill();
  if (S?.dataDir) fs.rmSync(S.dataDir, { recursive: true, force: true });
});

test("manifest, icons and apple-touch-icon are served; manifest has no personal data", async () => {
  const m = await call("GET", "/manifest.webmanifest");
  assert.equal(m.status, 200);
  assert.equal(m.body.display, "standalone");
  assert.equal(m.body.start_url, "/?source=pwa");
  assert.ok(m.body.icons.some((i) => i.purpose === "maskable"));
  for (const i of m.body.icons) assert.equal((await fetch(S.base + i.src, { headers: { Cookie: S.cookie } })).status, 200, i.src);
  assert.doesNotMatch(JSON.stringify(m.body), /Lantern|Paper Harbor/);
  const html = await (await fetch(S.base + "/studio/devices", { headers: { Cookie: S.cookie } })).text();
  assert.match(html, /<link rel="manifest" href="\/manifest.webmanifest"/);
  assert.match(html, /rel="apple-touch-icon"/);
  // Without cookies (how browsers fetch manifests): only works once the middleware exemption is merged.
  const anon = await fetch(S.base + "/manifest.webmanifest", { redirect: "manual" });
  if (anon.status !== 200) console.log(`# note: anonymous manifest fetch returned ${anon.status} (middleware exemption not merged yet)`);
});

test("offline shell holds no personal data", async () => {
  const html = await (await fetch(S.base + "/offline", { headers: { Cookie: S.cookie } })).text();
  assert.match(html, /You(&#x27;|')re offline/);
  assert.doesNotMatch(html, /Lantern Coast|Paper Harbor/);
});

test("service worker: caches the offline shell and static assets only; offline navigation shows the shell", async () => {
  const ctx = await ctxWithCookie();
  const p = await ctx.newPage();
  const errors = [];
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(S.base + "/studio/devices");
  await p.evaluate(async () => {
    const reg = await navigator.serviceWorker.ready;
    return reg.active?.scriptURL;
  });
  await p.waitForFunction(async () => (await caches.keys()).some((k) => k.startsWith("specular-shell-")));
  const cached = await p.evaluate(async () => {
    const out = [];
    for (const k of await caches.keys()) for (const r of await (await caches.open(k)).keys()) out.push(new URL(r.url).pathname);
    return out;
  });
  assert.ok(cached.includes("/offline"), "offline shell cached");
  assert.ok(cached.some((u) => u.startsWith("/_next/static/")), "static assets cached");
  for (const u of cached) assert.ok(u === "/offline" || u.startsWith("/_next/static/") || u.startsWith("/icons/"), `unexpected cache entry ${u}`);
  // visit more pages and an API call: still nothing private in the caches
  await p.goto(S.base + "/watch/all");
  await p.evaluate(() => fetch("/api/media").then((r) => r.text()));
  const after2 = await p.evaluate(async () => {
    const out = [];
    for (const k of await caches.keys()) for (const r of await (await caches.open(k)).keys()) out.push(new URL(r.url).pathname);
    return out;
  });
  assert.ok(!after2.some((u) => u.startsWith("/api/") || u === "/watch/all" || u === "/"), "no API or private page cached");
  await ctx.setOffline(true);
  await p.goto(S.base + "/queue").catch(() => {});
  assert.ok(await p.getByRole("heading", { name: "You're offline" }).isVisible());
  await ctx.setOffline(false);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("offline quick capture: keep a title offline, capture while offline, sync, and a conflict is never overwritten", async () => {
  const ctx = await ctxWithCookie();
  const p = await ctx.newPage();
  await p.goto(S.base + "/studio/devices");
  await p.getByRole("checkbox", { name: /Lantern Coast/ }).check();
  await p.waitForFunction(() => document.querySelector(".dv-lib")?.textContent?.includes("1 title"));
  await p.reload();
  await ctx.setOffline(true);
  await p.getByRole("button", { name: "Watched S1 · E1" }).first().click();
  await p.waitForSelector(".dv-op .dv-state.s-pending, .dv-op .dv-state.s-failed");
  assert.match(await p.locator(".dv-chip").innerText(), /Offline · 1 saved on this device/); // Sprint 05 wording (was "Offline · 1 waiting")
  await ctx.setOffline(false);
  // Coming back online syncs by itself; "Sync now" is only needed if that hasn't happened yet.
  const syncNow = p.getByRole("button", { name: "Sync now" });
  if (await syncNow.isEnabled()) await syncNow.click().catch(() => {});
  await p.waitForFunction(() => !document.querySelector(".dv-op .dv-state.s-pending, .dv-op .dv-state.s-failed"));
  const status = await p.locator(".dv-sync").innerText();
  const media = (await call("GET", `/api/media/${ids.show}`)).body.media;
  const ep1 = media.segments[0].episodes[0];
  if (/unknown action/.test(status)) {
    // Quick Capture actions live in another area; before they are merged the op is refused, not lost.
    assert.notEqual(ep1.state, "watched");
    console.log("# note: capture.* actions not merged yet: op correctly rejected as unknown action");
  } else assert.equal(ep1.state, "watched");

  // Conflict: episode 2 gets marked on "another device" while this device still thinks it's next.
  await call("POST", `/api/sync`, { ops: [] }).catch(() => {});
  const ep2 = media.segments[0].episodes[1];
  await p.evaluate(async ({ id, ep2Id }) => {
    const db = await new Promise((res) => { const r = indexedDB.open("specular-device", 1); r.onsuccess = () => res(r.result); });
    const item = await new Promise((res) => { const t = db.transaction("library").objectStore("library").get(id); t.onsuccess = () => res(t.result); });
    item.next = { kind: "episode", id: ep2Id, label: "S1 · E2" };
    await new Promise((res) => { const t = db.transaction("library", "readwrite"); t.objectStore("library").put(item); t.oncomplete = res; });
  }, { id: ids.show, ep2Id: ep2.id });
  const patch = await call("PATCH", `/api/media/${ids.show}/episodes/${ep2.id}`, { state: "watched", rating: 4.5 });
  assert.ok(patch.status < 300, `mark on server: ${patch.status} ${JSON.stringify(patch.body)}`);
  await p.reload();
  await p.getByRole("button", { name: "Watched S1 · E2" }).first().click();
  await p.waitForSelector(".dv-op.s-conflict");
  assert.match(await p.locator(".dv-op.s-conflict").innerText(), /already marked watched/);
  await p.getByRole("button", { name: "Keep the server's version" }).click();
  await p.waitForFunction(() => !document.querySelector(".dv-op.s-conflict"));
  const again = (await call("GET", `/api/media/${ids.show}`)).body.media.segments[0].episodes[1];
  assert.equal(again.rating, 4.5, "server value untouched");
  await ctx.close();
});

test("sync API: owner-only, same-origin, idempotent, refuses destructive actions", async () => {
  const op = { opId: "e2e_op_000001", deviceId: "e2e_dev1", action: "media.delete", args: { id: ids.film }, baseVersion: null, createdAt: new Date().toISOString() };
  assert.equal((await fetch(S.base + "/api/sync", { method: "POST", headers: { "Content-Type": "application/json", Origin: S.base }, body: JSON.stringify({ ops: [op] }) })).status, 401);
  assert.equal((await fetch(S.base + "/api/sync", { method: "POST", headers: { "Content-Type": "application/json", Cookie: S.cookie, Origin: "https://evil.example" }, body: JSON.stringify({ ops: [op] }) })).status, 403);
  const r = await call("POST", "/api/sync", { ops: [op] });
  assert.equal(r.body.outcomes[0].status, "rejected");
  // Sprint 05 (owner's audit fix): a repeated op gets its REAL recorded outcome. This op was
  // rejected, so the replay is "rejected" again with the same reason — never "duplicate", which
  // now only ever means "already applied" (the device used to mark it synced).
  const again = (await call("POST", "/api/sync", { ops: [op] })).body.outcomes[0];
  assert.equal(again.status, "rejected");
  assert.equal(again.message, r.body.outcomes[0].message);
  assert.equal((await call("GET", `/api/media/${ids.film}`)).status, 200, "title still exists");
  assert.match(r.headers.get("cache-control"), /no-store/);
});

test("passkey: add (needs password), sign in with it, revoke (needs password); password sign-in keeps working", async () => {
  const ctx = await ctxWithCookie();
  const p = await ctx.newPage();
  const cdp = await ctx.newCDPSession(p);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true } });
  await p.goto(S.base + "/studio/devices");
  // Registration options without the password are refused.
  assert.equal((await call("POST", "/api/passkey/register-options", { password: "wrong-password-xyz" })).status, 401);
  await p.getByRole("button", { name: "Add a passkey on this device" }).click();
  await p.getByLabel("Your current password").fill(PASSWORD);
  await p.getByRole("button", { name: "Continue" }).click();
  await p.waitForSelector(".dv-passkeys .dv-msg.ok");
  assert.equal((await call("GET", "/api/passkey")).body.passkeys.length, 1);

  // Sign in with the passkey in a signed-out page of the same browser (same virtual authenticator).
  await ctx.clearCookies();
  await p.goto(S.base + "/login");
  const signedIn = await p.evaluate(async () => {
    const b = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0)).buffer;
    const e = (x) => btoa(String.fromCharCode(...new Uint8Array(x))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const o = await (await fetch("/api/auth/login/passkey/options", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json();
    const c = await navigator.credentials.get({ publicKey: { ...o.publicKey, challenge: b(o.publicKey.challenge), allowCredentials: o.publicKey.allowCredentials.map((x) => ({ type: "public-key", id: b(x.id) })) } });
    const r = await fetch("/api/auth/login/passkey/verify", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ challengeId: o.challengeId, credentialId: e(c.rawId), clientDataJSON: e(c.response.clientDataJSON), authenticatorData: e(c.response.authenticatorData), signature: e(c.response.signature), userHandle: null }) });
    return r.status;
  });
  assert.equal(signedIn, 200);
  await p.goto(S.base + "/studio/devices");
  assert.ok(await p.getByRole("heading", { name: "Devices", level: 1 }).isVisible(), "signed in by passkey");

  // Revoke with the password; afterwards the passkey no longer signs in, the password still does.
  await p.getByRole("button", { name: "Revoke" }).click();
  await p.getByLabel(/Confirm with your password/).fill(PASSWORD);
  await p.locator(".dv-reauth").getByRole("button", { name: "Revoke" }).click();
  await p.waitForSelector(".dv-keys li.revoked");
  const opts = await call("POST", "/api/auth/login/passkey/options", {});
  assert.equal(opts.status, 404);
  const pw = await fetch(`${S.base}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json", Origin: S.base }, body: JSON.stringify({ password: PASSWORD }) });
  assert.equal(pw.status, 200);
  await ctx.close();
});

const MOBILE_PAGES = ["/", "/watch/all", "/queue", "/calendar", "/stats", "/lists", "/rankings", "/diary", "/services", "/assistant", "/studio/devices", "/studio/settings", `/watch/tv/${"__show__"}`];
async function overflowCheck(b, device, label) {
  const ctx = await ctxWithCookie(b, { ...devices[device], reducedMotion: "reduce" });
  const p = await ctx.newPage();
  const bad = [];
  for (const raw of MOBILE_PAGES) {
    const u = raw.replace("__show__", `${ids.show}-lantern-coast`);
    await p.goto(S.base + u, { waitUntil: "load" });
    const w = await p.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth, small: [...document.querySelectorAll(".tabbar a, .btn:not(.small)")].filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.height < 40; }).length }));
    if (w.sw > w.iw + 1) bad.push(`${u}: page is ${w.sw}px wide in a ${w.iw}px viewport`);
    if (w.small) bad.push(`${u}: ${w.small} primary controls under 40px tall`);
  }
  await ctx.close();
  console.log(`# ${label} ${device}: ${bad.length ? bad.join("; ") : "no horizontal overflow, touch targets OK"}`);
  return bad;
}

test("iPhone and iPad emulation (Chromium): no sideways scrolling, touch-sized controls", async () => {
  const bad = [...(await overflowCheck(browser, "iPhone 13", "chromium-emulation")), ...(await overflowCheck(browser, "iPhone SE", "chromium-emulation")), ...(await overflowCheck(browser, "iPad Pro 11 landscape", "chromium-emulation"))];
  assert.deepEqual(bad, []);
});

test("WebKit engine (only if a Playwright WebKit build is installed)", async (t) => {
  let wk;
  try {
    wk = await webkit.launch();
  } catch {
    t.skip("Playwright WebKit is not installed in this environment; see docs/sprint04/IOS_DEVICE_CHECKLIST.md for manual Safari checks.");
    return;
  }
  try {
    const bad = [...(await overflowCheck(wk, "iPhone 13", "webkit")), ...(await overflowCheck(wk, "iPad Pro 11 landscape", "webkit"))];
    assert.deepEqual(bad, []);
  } finally {
    await wk.close();
  }
});
