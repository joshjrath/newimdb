// Route crawl (Sprint 05, UX). Fetches every page route under src/app as the owner and reports
// non-200 responses and pages that render without the app's stylesheet or shell. Dynamic routes are
// filled from links found on the static pages (so ids always come from the served database).
//
//   CRAWL_PASSWORD=... node scripts/ux/crawl-routes.mjs http://localhost:3270 [--json out.json]
//
// Use it against a server on a FICTIONAL/seeded scratch database only. It only issues GET requests.
import fs from "node:fs";
import path from "node:path";

const [BASE, ...rest] = process.argv.slice(2);
if (!BASE) {
  console.error("Usage: CRAWL_PASSWORD=... node scripts/ux/crawl-routes.mjs <baseUrl> [--json out.json]");
  process.exit(2);
}
const jsonOut = rest[0] === "--json" ? rest[1] : null;
const PASSWORD = process.env.CRAWL_PASSWORD || "e2e-owner-password-123";
const root = path.resolve(import.meta.dirname, "../..");

/** Every page.tsx under src/app as a route pattern ("/watch/[category]/[slug]"). */
export function pageRoutes(dir = path.join(root, "src/app"), prefix = "") {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) {
      if (e.name === "api" || e.name.startsWith("_")) continue;
      const seg = e.name.startsWith("(") ? "" : `/${e.name}`;
      out.push(...pageRoutes(path.join(dir, e.name), prefix + seg));
    } else if (e.name === "page.tsx") out.push(prefix || "/");
  }
  return out.sort();
}
const toRegex = (p) => new RegExp("^" + p.replace(/\[\.\.\.[^\]]+\]/g, ".+").replace(/\[[^\]]+\]/g, "[^/?#]+") + "$");

async function login() {
  const r = await fetch(BASE + "/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json", Origin: BASE }, body: JSON.stringify({ password: PASSWORD }) });
  if (!r.ok) throw new Error(`login failed: ${r.status}`);
  return r.headers.get("set-cookie").split(";")[0];
}

const cookie = await login();
const routes = pageRoutes();
const statics = routes.filter((r) => !r.includes("["));
const dynamics = routes.filter((r) => r.includes("["));
// Public/auth routes are fetched without a cookie too.
const PUBLIC = new Set(["/login", "/offline"]);
// Public share pages answer 404 unless the owner made them public/unlisted (privacy by default).
// Their not-found is streamed (styles arrive with the client bundle), so the raw-HTML style check is skipped.
const SHARE = new Set(["/u"]);
const results = [];
const links = new Set();

async function get(route, withCookie = true) {
  const t0 = performance.now();
  let status = 0, body = "", err = null;
  try {
    const r = await fetch(BASE + route, { headers: withCookie ? { Cookie: cookie } : {}, redirect: "manual" });
    status = r.status;
    body = await r.text();
    if (status >= 300 && status < 400) return { route, status, ms: Math.round(performance.now() - t0), redirect: r.headers.get("location") };
  } catch (e) {
    err = e.message;
  }
  const ms = Math.round(performance.now() - t0);
  const styled = /<link[^>]+rel="stylesheet"/.test(body);
  const shell = /class="shell[ "]/.test(body);
  for (const m of body.matchAll(/href="(\/[^"#]*)"/g)) links.add(m[1].replace(/&amp;/g, "&").split("?")[0]);
  return { route, status, ms, styled, shell, err, location: null, title: body.match(/<title>([^<]*)<\/title>/)?.[1] ?? null, notFound: /data-page="not-found"/.test(body), errorPage: /data-page="error"/.test(body) };
}

for (const r of statics) results.push({ ...(await get(r, !PUBLIC.has(r) && !SHARE.has(r))), ...(SHARE.has(r) ? { share: true } : {}) });
// A second pass over pages linked from the first, to fill dynamic routes.
// Links the app uses for these patterns even when no static page links them (aliases).
for (const l of ["/universe/1"]) links.add(l);
for (const d of dynamics) {
  const re = toRegex(d);
  const hit = [...links].find((l) => re.test(l) && !l.startsWith("/api/") && !statics.includes(l));
  if (!hit) {
    results.push({ route: d, status: null, skipped: "no link to it found on the static pages" });
    continue;
  }
  results.push({ ...(await get(hit)), pattern: d });
}
// An unknown path must get the styled 404.
results.push({ ...(await get("/this-route-does-not-exist-" + Date.now())), pattern: "(unknown path)", expect: 404 });

let bad = 0;
for (const r of results) {
  const expect = r.expect ?? (r.route === "/login" || r.route === "/offline" ? 200 : 200);
  if (r.redirect) {
    console.log(`ok   ${r.status}  ${String(r.ms).padStart(5)}ms  ${r.route}${r.pattern ? `  (${r.pattern})` : ""}  → ${r.redirect}`);
    continue;
  }
  if (r.share) {
    const okShare = r.status === 200 || r.status === 404;
    if (!okShare) bad++;
    console.log(`${okShare ? "ok  " : "FAIL"} ${String(r.status).padEnd(4)} ${String(r.ms).padStart(5)}ms  ${r.route}  — public share page (${r.status === 404 ? "not shared: 404 as intended" : "shared"})`);
    continue;
  }
  const ok = r.skipped ? null : r.status === expect && r.styled && (r.shell || PUBLIC.has(r.route) || r.expect === 404 ? true : r.shell);
  const flag = r.skipped ? "SKIP" : ok ? "ok  " : "FAIL";
  if (ok === false) bad++;
  const why = r.skipped ?? [r.status !== expect ? `HTTP ${r.status}` : "", !r.styled ? "no stylesheet" : "", r.styled && !r.shell && !PUBLIC.has(r.route) && r.expect !== 404 ? "no app shell" : "", r.err ?? ""].filter(Boolean).join(", ");
  console.log(`${flag} ${String(r.status ?? "-").padEnd(4)} ${String(r.ms ?? "").padStart(5)}ms  ${r.route}${r.pattern ? `  (${r.pattern})` : ""}${why ? `  — ${why}` : ""}`);
}
console.log(`\n${results.length} routes checked, ${bad} failing, ${results.filter((r) => r.skipped).length} skipped.`);
if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify(results, null, 2));
process.exit(bad ? 1 : 0);
