// Visual QA: loads every page in a real browser and reports console errors, page errors and failed
// requests (API 4xx/5xx). Run against a server on a FICTIONAL database only:
//   node scripts/ux/console-sweep.mjs http://localhost:3921
import { chromium } from "playwright";
import { pageRoutes } from "./crawl-routes-lib.mjs";
const BASE = process.argv[2];
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 1280, height: 900 } });
const p = await ctx.newPage();
await p.request.post(BASE + "/api/auth/login", { data: { password: process.env.CRAWL_PASSWORD || "e2e-owner-password-123" }, headers: { Origin: BASE } });
const found = new Map();
let cur = "";
const add = (k) => { const s = found.get(k) ?? new Set(); s.add(cur); found.set(k, s); };
p.on("console", (m) => { if (m.type() === "error") add(`console: ${m.text().slice(0, 200)}`); });
p.on("pageerror", (e) => add(`pageerror: ${e.message.slice(0, 200)}`));
p.on("response", (r) => { const u = r.url(); if (u.startsWith(BASE) && r.status() >= 400 && !u.includes("/api/poster") && !u.includes("this-route")) add(`HTTP ${r.status()} ${r.request().method()} ${u.replace(BASE, "").split("?")[0]}`); });
let routes = pageRoutes().filter((r) => !r.includes("[") && !["/login", "/offline"].includes(r));
await p.goto(BASE + "/watch/all"); 
const extra = await p.$$eval("main a[href]", (as) => [...new Set(as.map((a) => a.getAttribute("href").split("#")[0]).filter((h) => /^\/(watch|characters|lists|franchises|lore|studio|together|universe|discover\/anime)\//.test(h)))].slice(0, 12));
for (const r of [...routes, ...extra]) {
  cur = r;
  try { await p.goto(BASE + r, { waitUntil: "networkidle", timeout: 20000 }); await p.waitForTimeout(300); } catch (e) { add(`load: ${e.message.split("\n")[0]}`); }
}
await b.close();
for (const [k, v] of found) console.log(`${k}\n    at ${[...v].slice(0, 6).join(", ")}${v.size > 6 ? ` (+${v.size - 6})` : ""}`);
console.log(`\n${found.size} distinct problems`);
