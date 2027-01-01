// Browser timings for key pages (Chromium, production build, a COPY of a synthetic library).
//   npm run build && node scripts/perf/browser-timing.mjs <copied data dir> <out.json> <label>
import { chromium } from "playwright"; import { spawn } from "node:child_process"; import fs from "node:fs";
const [dataDir, out, label] = process.argv.slice(2); const port = 3581; const base = `http://localhost:${port}`;
const proc = spawn("node_modules/.bin/next", ["start", "-p", String(port)], { env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, OWNER_PASSWORD: "sprint05-local-pass", COOKIE_SECURE: "false", BACKGROUND_JOBS: "off", DATA_FREEZE: "on", NODE_ENV: "production" }, stdio: "ignore" });
for (let i = 0; i < 120; i++) { try { if ((await fetch(base + "/login")).ok) break; } catch {} await new Promise(r => setTimeout(r, 500)); }
const r = await fetch(base + "/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json", Origin: base }, body: JSON.stringify({ password: "sprint05-local-pass" }) });
const [n, v] = r.headers.get("set-cookie").split(";")[0].split("=");
const routes = ["/", "/watch/all", "/search?q=amber", "/recommended", "/anime", "/franchises", "/characters", "/lore", "/lab", "/rankings", "/history", "/history?zoom=lifetime", "/history/compare", "/insights/ratings", "/journal", "/arena/tournaments", "/arena/drafts", "/studio/connections", "/studio/health", "/stats", "/profile"];
const b = await chromium.launch(); const rows = [];
for (const [vp, size] of [["desktop", { width: 1440, height: 900 }], ["mobile", { width: 390, height: 844 }]]) {
  const ctx = await b.newContext({ viewport: size }); await ctx.addCookies([{ name: n, value: v, url: base }]); const p = await ctx.newPage(); await p.goto(base + "/");
  for (const route of routes) { const runs = []; for (let i = 0; i < 3; i++) { const resp = await p.goto(base + route); runs.push(await p.evaluate(() => { const t = performance.getEntriesByType("navigation")[0]; return [t.responseStart - t.requestStart, t.domContentLoadedEventEnd - t.startTime, t.transferSize]; }).then(x => [...x, resp.status()])); }
    const m = (k) => runs.map(x => x[k]).sort((a, b) => a - b)[1]; rows.push({ viewport: vp, route, status: runs[0][3], serverTTFBms: Math.round(m(0)), domContentLoadedMs: Math.round(m(1)), htmlKB: Math.round(m(2) / 1024) }); }
  await ctx.close(); }
await b.close(); proc.kill(); fs.writeFileSync(out, JSON.stringify({ note: label, rows }, null, 2)); console.table(rows);
