// Sprint 05 play area, Workflow D, end to end against a real production build: create a character
// draft, make a tournament from it, pick winners, undo a result (which clears what depended on it),
// reload, and check the draft and tournament history are intact — on desktop and at 390x844.
// Browser checks run in Chromium only (desktop, and iPhone-sized EMULATION at 390x844 — viewport,
// touch and user agent; this is not WebKit and not a physical device).
// ALL DATA IS FICTIONAL and lives in a fresh temporary DATA_DIR that is deleted afterwards.
// Run: npm run build && node --test --test-concurrency=1 e2e/s5-play.test.mjs
// Optional: PLAY_SHOTS=<dir> saves screenshots there; PLAY_VIDEO=<dir> records the mobile run.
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
const SHOTS = process.env.PLAY_SHOTS || null;
const VIDEO = process.env.PLAY_VIDEO || null;
let S, browser;

async function startServer() {
  const port = Number(process.env.PLAY_PORT || 3240 + Math.floor(Math.random() * 10));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "watch-e2e-s5play-"));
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
const eco = async (action, args = {}) => (await call("POST", "/api/eco", { action, args })).result;
const html = async (url) => {
  const r = await fetch(S.base + url, { headers: { Cookie: S.cookie } });
  assert.equal(r.status, 200, `GET ${url}`);
  return r.text();
};
async function ctx(opts = {}) {
  const c = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce", ...opts });
  const [name, value] = S.cookie.split("=");
  await c.addCookies([{ name, value, url: S.base }]);
  return c;
}
const IPHONE = { ...devices["iPhone 13"], viewport: { width: 390, height: 844 } };
const overflow = (p) => p.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
const shot = async (p, name) => SHOTS && p.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });
const ids = {};

before(async () => {
  S = await startServer();
  browser = await chromium.launch();
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  if (VIDEO) fs.mkdirSync(VIDEO, { recursive: true });
  // A fictional anime with 12 episodes; you've watched 2.
  const created = await call("POST", "/api/media", {
    type: "anime", metadata: { title: "Fictional Starlight Vanguard", year: 2025 }, review: { rating: 4, status: "watching" },
    segments: [{ kind: "season", label: "Season 1", seasonNumber: 1, courNumber: null, episodeCount: 12 }],
  });
  ids.anime = created.media.id;
  const eps = (await call("GET", `/api/media/${ids.anime}`)).media.segments[0].episodes.sort((a, b) => a.number - b.number);
  await call("POST", `/api/media/${ids.anime}/episodes/bulk`, { episodeIds: eps.slice(0, 2).map((e) => e.id), action: "watched" });
  ids.chars = [];
  for (const [name, role] of [["Fictional Nova Reyes", "protagonist"], ["Fictional Kael Ardent", "antagonist"], ["Fictional Mira Vale", "supporting"], ["Fictional Orin Thale", "supporting"], ["Fictional Juno Park", "supporting"]]) {
    const c = await eco("character.add", { name, mediaId: ids.anime, role });
    await eco("character.first", { id: c.id, mediaId: ids.anime, first: { episodeId: eps[0].id, certainty: "exact" } });
    ids.chars.push(c.id);
  }
  // First appears in episode 10 (not watched): the Spoiler Shield withholds this one everywhere.
  const hidden = await eco("character.add", { name: "Fictional Hidden Warlord", mediaId: ids.anime, role: "antagonist" });
  await eco("character.first", { id: hidden.id, mediaId: ids.anime, first: { episodeId: eps[9].id, certainty: "exact" } });
  ids.hidden = hidden.id;
  ids.ratingBefore = (await call("GET", `/api/media/${ids.anime}`)).media.review?.rating ?? null;
});
after(async () => {
  await browser?.close();
  S?.proc.kill();
  if (S?.dataDir) fs.rmSync(S.dataDir, { recursive: true, force: true });
});

test("D (desktop): character draft → tournament → winners → undo → reload; history intact; spoilers never shown", async () => {
  const c = await ctx();
  const p = await c.newPage();
  await p.goto(`${S.base}/arena`);
  await p.getByRole("link", { name: /Fantasy drafts/ }).first().click();
  await p.waitForURL(/\/arena\/drafts$/);
  await shot(p, "drafts-empty-desktop");
  await p.getByRole("button", { name: "Custom draft" }).click();
  const sheet = p.locator("dialog[open]");
  await sheet.getByLabel("Name").fill("Fictional Vanguard crew");
  await sheet.getByLabel("Rounds").fill("2");
  await sheet.getByLabel(/Seats/).fill("You, Sam");
  await sheet.getByRole("button", { name: "Create draft" }).click();
  await p.waitForURL(/\/arena\/drafts\/\d+$/);
  ids.draft = Number(p.url().split("/").pop());
  await assert.doesNotReject(p.getByTestId("on-clock").filter({ hasText: "You're on the clock" }).waitFor());
  // The hidden character is never offered, not even by typing its name.
  await p.getByRole("button", { name: /Pick Fictional Nova Reyes/ }).waitFor();
  assert.equal(await p.getByRole("button", { name: /Warlord/ }).count(), 0);
  await p.getByLabel("Search your library").fill("Warlord");
  await p.getByText(/Nothing matches/).waitFor();
  await p.getByLabel("Search your library").fill("");
  await shot(p, "draft-room-desktop");
  for (const name of ["Fictional Nova Reyes", "Fictional Kael Ardent", "Fictional Mira Vale", "Fictional Orin Thale"]) {
    await p.getByRole("button", { name: `Pick ${name}` }).click();
    await p.getByRole("button", { name: `Pick ${name}` }).waitFor({ state: "detached" });
  }
  await p.getByText("Draft complete", { exact: true }).waitFor();
  assert.doesNotMatch(await p.content(), /Warlord/);
  await shot(p, "draft-complete-desktop");
  const d = await eco("play.draft.get", { id: ids.draft });
  // snake: You, Sam, Sam, You
  assert.deepEqual(d.picks.map((k) => d.participants.find((x) => x.id === k.participantId).name), ["You", "Sam", "Sam", "You"]);

  await p.getByRole("button", { name: "Settle it in a tournament" }).click();
  await p.locator("dialog[open]").getByRole("button", { name: /Every pick as an entrant \(4\)/ }).click();
  await p.waitForURL(/\/arena\/tournaments\/\d+$/);
  ids.tournament = Number(p.url().split("/").pop());
  // Semifinals: pick a winner in each ready match, then the final.
  for (let i = 0; i < 3; i++) {
    const m = p.locator('[data-testid="match"][data-ready="1"]').first();
    await m.locator("button.bk-side").first().click();
    await p.waitForTimeout(150);
  }
  await p.getByTestId("champion").waitFor();
  const champ = await p.getByTestId("champion").textContent();
  await shot(p, "tournament-complete-desktop");
  // Reopen, then undo the first semifinal: the final (which depended on it) is cleared too.
  await p.getByRole("button", { name: "Reopen to change results" }).click();
  await p.getByTestId("champion").waitFor({ state: "detached" });
  await p.locator('[data-testid="match"][data-decided="1"]').first().getByRole("button", { name: /Match details/ }).click();
  await p.locator("dialog[open]").getByRole("button", { name: "Undo result" }).click();
  await p.locator("dialog[open]").waitFor({ state: "detached" });
  // Reload: everything is still there.
  await p.reload();
  const t = await eco("play.tournament.get", { id: ids.tournament });
  const [semi1, semi2] = t.rounds[0].matches;
  const final = t.rounds[1].matches[0];
  assert.equal(semi1.winnerId, null);
  assert.notEqual(semi2.winnerId, null);
  assert.equal(final.winnerId, null);
  assert.equal(t.status, "active");
  const actions = t.log.map((l) => l.action);
  assert.deepEqual(actions, ["seed", "pick", "pick", "pick", "complete", "reopen", "undo", "undo"]);
  assert.ok(t.log.some((l) => l.action === "undo" && l.detail.cascadeFrom === semi1.id), "cascade logged");
  assert.equal(await p.locator('[data-testid="match"][data-decided="1"]').count(), 1);
  await p.getByText(/History \(8\)/).click();
  await p.getByText(/Cleared .*'s win \(depended on an earlier result\)/).waitFor();
  assert.ok(champ && champ.length > 0);
  await shot(p, "tournament-after-undo-desktop");
  // The draft is intact and links to the tournament.
  await p.goto(`${S.base}/arena/drafts/${ids.draft}`);
  assert.equal(await p.getByTestId("team").count(), 2);
  await p.getByRole("link", { name: /Fictional Vanguard crew — tournament/ }).waitFor();
  // Nothing leaked anywhere; the title rating didn't change.
  for (const url of ["/arena/drafts", `/arena/drafts/${ids.draft}`, "/arena/tournaments", `/arena/tournaments/${ids.tournament}`, "/arena/matchups"]) assert.doesNotMatch(await html(url), /Warlord/, url);
  assert.equal((await call("GET", `/api/media/${ids.anime}`)).media.review?.rating ?? null, ids.ratingBefore);
  await c.close();
});

test("D (390x844): stage-by-stage bracket on a phone, no horizontal overflow, finish and reload", async () => {
  const c = await ctx({ ...IPHONE, ...(VIDEO ? { recordVideo: { dir: VIDEO, size: { width: 390, height: 844 } } } : {}) });
  const p = await c.newPage();
  for (const url of ["/arena", "/arena/drafts", `/arena/drafts/${ids.draft}`, "/arena/tournaments", "/arena/matchups"]) {
    await p.goto(S.base + url);
    const o = await overflow(p);
    assert.ok(o.sw <= o.iw + 1, `${url}: no horizontal overflow (${o.sw} > ${o.iw})`);
  }
  await p.goto(`${S.base}/arena/tournaments/${ids.tournament}`);
  const tabs = p.getByRole("tablist", { name: "Rounds" });
  await tabs.waitFor();
  assert.ok(await tabs.isVisible(), "round tabs shown on a phone");
  // Only one round is on screen at a time.
  assert.equal(await p.locator(".bk-col:visible").count(), 1);
  let o = await overflow(p);
  assert.ok(o.sw <= o.iw + 1, `bracket: no horizontal overflow (${o.sw} > ${o.iw})`);
  await shot(p, "tournament-mobile-semis");
  // Decide the open semifinal (the tab with an open match is selected), then the final.
  await p.locator('.bk-col:visible [data-testid="match"][data-ready="1"] button.bk-side').first().tap();
  await p.getByRole("tab", { name: /Final/, selected: true }).waitFor();
  await p.locator('.bk-col:visible [data-testid="match"][data-ready="1"] button.bk-side').last().tap();
  await p.getByTestId("champion").waitFor();
  o = await overflow(p);
  assert.ok(o.sw <= o.iw + 1, `champion view: no horizontal overflow (${o.sw} > ${o.iw})`);
  await shot(p, "tournament-mobile-champion");
  await p.reload();
  await p.getByTestId("champion").waitFor();
  const t = await eco("play.tournament.get", { id: ids.tournament });
  assert.equal(t.status, "complete");
  assert.equal(t.log.filter((l) => l.action === "complete").length, 2);
  assert.equal(t.log.filter((l) => l.action === "undo").length, 2);
  await p.goto(`${S.base}/arena/drafts/${ids.draft}`);
  await shot(p, "draft-mobile");
  await c.close();
  if (VIDEO) for (const f of fs.readdirSync(VIDEO)) console.log(`video: ${path.join(VIDEO, f)}`);
});

test("matchups: labelled factors, opinion disclaimer, hidden character never offered", async () => {
  const c = await ctx();
  const p = await c.newPage();
  await p.goto(`${S.base}/arena/matchups`);
  await p.getByText("Your opinion, not a fact.").first().waitFor();
  await p.getByRole("button", { name: "Choose Fictional Nova Reyes" }).click();
  await p.getByRole("button", { name: "Choose Fictional Kael Ardent" }).click();
  assert.equal(await p.getByRole("button", { name: /Warlord/ }).count(), 0);
  await p.getByRole("button", { name: "Start the write-up" }).click();
  await p.waitForURL(/\/arena\/matchups\/\d+/);
  await p.getByRole("button", { name: "+ Speed" }).click();
  const f = p.getByTestId("factor").first();
  await f.getByLabel(/side A/).fill("Fictional: quick on her feet");
  await f.getByRole("radio", { name: "Documented" }).click();
  await f.getByRole("radio", { name: "A", exact: true }).click();
  await p.getByLabel("Your conclusion").fill("Fictional: my call is Nova, narrowly.");
  await p.getByRole("button", { name: "Save", exact: true }).click();
  await p.getByText("Saved.").waitFor();
  const id = Number(new URL(p.url()).pathname.split("/").pop());
  const m = await eco("play.matchup.get", { id });
  assert.equal(m.factors[0].basis, "documented");
  assert.equal(m.factors[0].edge, "a");
  await shot(p, "matchup-desktop");
  await c.close();
});
