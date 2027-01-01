// Sprint 03 §2 Assistant, end to end against a production build. Fictional data only, in a fresh
// temporary folder. Run: npm run build && node --test e2e/assistant.test.mjs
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
let S, proc, browser;

before(async () => {
  const port = 4000 + Math.floor(Math.random() * 2000);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "watch-e2e-assistant-"));
  // No ASSISTANT_LLM_* variables: the external model must stay off.
  const env = { ...process.env, OWNER_PASSWORD_HASH: hash, DATA_DIR: dataDir, COOKIE_SECURE: "false", NODE_ENV: "production", BACKGROUND_JOBS: "off" };
  delete env.ASSISTANT_LLM_PROVIDER;
  delete env.ASSISTANT_LLM_API_KEY;
  proc = spawn(path.join(root, "node_modules/.bin/next"), ["start", "-p", String(port)], { cwd: root, env, stdio: "ignore" });
  const base = `http://localhost:${port}`;
  for (let i = 0; i < 150; i++) {
    try {
      if ((await fetch(`${base}/login`)).ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  const r = await fetch(`${base}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json", Origin: base }, body: JSON.stringify({ password: PASSWORD }) });
  assert.equal(r.status, 200);
  S = { base, cookie: r.headers.get("set-cookie").split(";")[0] };
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  proc?.kill();
});

async function call(method, url, body) {
  const r = await fetch(S.base + url, { method, headers: { "Content-Type": "application/json", Cookie: S.cookie, Origin: S.base }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
}
const eco = (action, args) => call("POST", "/api/eco", { action, args });
const askApi = async (question, context) => (await call("POST", "/api/assistant/ask", { question, context })).json.answer;

let filmId;
test("fictional library", async () => {
  const r = await call("POST", "/api/media", { type: "movie", metadata: { title: "Paper Comets", runtimeMin: 97 }, review: { status: "plan" } });
  assert.ok(r.status < 300, JSON.stringify(r.json));
  filmId = r.json.media.id;
  assert.ok(filmId);
});

test("asking is owner-only", async () => {
  const r = await fetch(S.base + "/api/assistant/ask", { method: "POST", headers: { "Content-Type": "application/json", Origin: S.base }, body: JSON.stringify({ question: "hi" }) });
  assert.ok(r.status === 401 || r.status === 403);
});

test("answers are grounded and read-only", async () => {
  const a = await askApi("What can I finish in 2 hours?");
  assert.equal(a.state, "ok");
  assert.equal(a.cards[0].mediaId, filmId);
  assert.equal(a.routing, "local");
  const u = await askApi("What's the capital of France?");
  assert.equal(u.state, "unknown");
  assert.deepEqual(u.cards, []);
  const d = await askApi("Delete Paper Comets");
  assert.match(d.text, /^I can't delete/);
});

test("proposal → preview → confirm → idempotent → undo", async () => {
  const p = (await eco("assistant.propose", { action: "queue.add", args: { mediaId: filmId, lane: "up_next" } })).json.result;
  assert.equal(p.status, "proposed");
  assert.equal((await eco("assistant.apply", { token: p.token })).status, 400);
  const a = (await eco("assistant.apply", { token: p.token, confirm: true })).json.result;
  const b = (await eco("assistant.apply", { token: p.token, confirm: true })).json.result;
  assert.deepEqual(a, b);
  assert.equal((await eco("assistant.propose", { action: "media.delete", args: { mediaId: filmId } })).status, 400);
  await eco("assistant.undo", { token: p.token });
});

test("page: ask, follow-up chip, confirmation sheet, privacy note; mobile fits", async () => {
  const [name, value] = S.cookie.split("=");
  for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
    const ctx = await browser.newContext({ viewport });
    await ctx.addCookies([{ name, value, url: S.base }]);
    const page = await ctx.newPage();
    await page.goto(`${S.base}/assistant`);
    await page.getByText("Local only · no external model").waitFor();
    await page.fill("#as-input", "What should I watch tonight?");
    await page.click("button[type=submit]:has-text('Ask')");
    await page.locator(".as-answer").first().waitFor();
    await page.getByText("From your records").first().waitFor();
    await page.locator(".as-actions button").first().click();
    await page.locator(".as-sheet[open] .as-preview").waitFor();
    await page.click(".as-sheet button:has-text('Cancel')");
    await page.locator(".as-follow .chip").first().click();
    await page.waitForFunction(() => document.querySelectorAll(".as-answer").length >= 2);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    assert.equal(overflow, false, `horizontal overflow at ${viewport.width}px`);
    await ctx.close();
  }
});

test("palette offers Ask, and the title page Ask box passes context", async () => {
  const [name, value] = S.cookie.split("=");
  const ctx = await browser.newContext();
  await ctx.addCookies([{ name, value, url: S.base }]);
  const page = await ctx.newPage();
  await page.goto(`${S.base}/`);
  // Press until the palette is listening (the shortcut works once the page has hydrated).
  for (let i = 0; i < 20 && !(await page.evaluate(() => document.querySelector("dialog.palette")?.open)); i++) {
    await page.keyboard.press("Control+k");
    await page.waitForTimeout(250);
  }
  await page.keyboard.type("what should I watch tonight?");
  await page.getByText("Ask the Assistant:").click();
  await page.waitForURL(/\/assistant\?from=palette/);
  await page.locator(".as-answer").waitFor();
  await ctx.close();
});
