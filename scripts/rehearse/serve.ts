// UI access check on a RESTORED COPY: starts the production build (`next start`) against the
// restored data folder on a local port, signs in as the owner with a throwaway password (hash passed
// in the environment, never stored), and fetches records and uploaded files the way the app does.
//   node scripts/rehearse/serve.ts --data <restored folder> --port <port> --out <report.txt> [--scratch <prefix>] [--profile-token <token>]
// Requires `next build` first. Background jobs are off; the process is stopped (by its PID) at the end.
import { execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { arg, Report } from "./lib.ts";

const data = arg("--data"), port = Number(arg("--port") ?? 3260), out = arg("--out"), token = arg("--profile-token");
if (!data || !out || !fs.existsSync(path.join(data, "watch.db"))) { console.error("Usage: node scripts/rehearse/serve.ts --data <restored folder> --port <port> --out <report.txt>"); process.exit(2); }
const here = path.resolve(import.meta.dirname, "../..");
const r = new Report(arg("--scratch"));
const PASSWORD = crypto.randomBytes(18).toString("base64url");
const hash = execFileSync(process.execPath, [path.join(here, "scripts/hash-password.ts"), PASSWORD], { env: { ...process.env, NODE_NO_WARNINGS: "1" } }).toString().trim();
const db = new Database(path.join(data, "watch.db"), { readonly: true });
const one = <T>(sql: string) => db.prepare(sql).get() as T;
const title = one<{ id: number; title: string }>(`SELECT id, title FROM media WHERE poster_url LIKE '/api/uploads/%' ORDER BY id LIMIT 1`) ?? one<{ id: number; title: string }>(`SELECT id, title FROM media ORDER BY id LIMIT 1`);
const has = (t: string) => Boolean(db.prepare(`SELECT 1 FROM sqlite_master WHERE name = ?`).get(t));
const character = one<{ id: number; name: string } | undefined>(`SELECT id, name FROM character ORDER BY id LIMIT 1`);
const journal = has("journal_entry") ? one<{ id: number; title: string } | undefined>(`SELECT id, title FROM journal_entry WHERE deleted_at IS NULL ORDER BY id LIMIT 1`) : undefined;
const tournament = has("tournament") ? one<{ id: number; name: string } | undefined>(`SELECT id, name FROM tournament WHERE deleted_at IS NULL ORDER BY id LIMIT 1`) : undefined;
const draft = has("draft") ? one<{ id: number; name: string } | undefined>(`SELECT id, name FROM draft WHERE deleted_at IS NULL ORDER BY id LIMIT 1`) : undefined;
const uploads = new Set<string>();
for (const { name: t } of db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`).all() as { name: string }[])
  for (const { name: c } of db.prepare(`SELECT name FROM pragma_table_info(?)`).all(t) as { name: string }[])
    if (/(^|_)(url|image|avatar|banner|cover|poster|backdrop)(_|$)/i.test(c))
      for (const { v } of db.prepare(`SELECT "${c}" AS v FROM "${t}" WHERE "${c}" LIKE '/api/uploads/%'`).all() as { v: string }[]) uploads.add(v.slice("/api/uploads/".length));
db.close();

const proc = spawn(path.join(here, "node_modules/.bin/next"), ["start", "-p", String(port)], {
  cwd: here, stdio: "ignore",
  env: { ...process.env, OWNER_PASSWORD_HASH: hash, DATA_DIR: path.resolve(data), COOKIE_SECURE: "false", NODE_ENV: "production", BACKGROUND_JOBS: "off" },
});
const base = `http://localhost:${port}`;
try {
  r.log(`UI access check against ${path.resolve(data)} (next start on port ${port}, PID ${proc.pid}, background jobs off)`);
  let up = false;
  for (let i = 0; i < 300 && !up; i++) { try { up = (await fetch(`${base}/login`)).ok; } catch { /* starting */ } if (!up) await new Promise((res) => setTimeout(res, 200)); }
  r.check(up, "server started");
  const anon = await fetch(`${base}/api/uploads/${[...uploads][0] ?? "x.png"}`, { redirect: "manual" });
  r.check(anon.status === 401 || anon.status === 403 || (anon.status >= 300 && anon.status < 400), `an uploaded file is private before signing in (HTTP ${anon.status})`);
  const login = await fetch(`${base}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json", Origin: base }, body: JSON.stringify({ password: PASSWORD }) });
  r.check(login.status === 200, `signed in as the owner (HTTP ${login.status})`);
  const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
  const get = (u: string) => fetch(base + u, { headers: { Cookie: cookie }, redirect: "manual" });
  const page = async (u: string, expect?: string) => {
    const res = await get(u);
    const body = await res.text();
    const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/'/g, "&#x27;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
    const ok = res.status === 200 && (!expect || body.includes(expect) || body.includes(esc(expect)));
    r.check(ok, `${u} → HTTP ${res.status}${expect ? `, shows “${expect}”` : ""}`);
  };
  await page(`/studio/${title.id}`, title.title);
  if (character) await page(`/characters/${character.id}`, character.name);
  if (journal) await page(`/journal/${journal.id}`, journal.title);
  if (tournament) await page(`/arena/tournaments/${tournament.id}`, tournament.name);
  if (draft) await page(`/arena/drafts/${draft.id}`, draft.name);
  for (const u of ["/collection", "/journal", "/profile", "/studio/recently-deleted", "/studio/health", "/studio/review", "/studio/connections", "/studio/devices"]) await page(u);
  let okFiles = 0;
  const bad: string[] = [];
  for (const f of uploads) {
    const res = await get(`/api/uploads/${f}`);
    const buf = Buffer.from(await res.arrayBuffer());
    const disk = fs.existsSync(path.join(data, "uploads", f)) ? fs.readFileSync(path.join(data, "uploads", f)) : null;
    if (res.status === 200 && disk && crypto.createHash("sha256").update(buf).digest("hex") === crypto.createHash("sha256").update(disk).digest("hex")) okFiles++;
    else bad.push(`${f} (HTTP ${res.status})`);
  }
  r.check(bad.length === 0, `every uploaded file a record uses is served to the owner byte-identical to the restored file (${okFiles}/${uploads.size})${bad.length ? `: ${bad.slice(0, 5).join(", ")}` : ""}`);
  if (token) {
    const p = await fetch(`${base}/p/${token}`, { redirect: "manual" });
    r.check(p.status === 200, `the unlisted profile link still opens after the restore (only its hash is stored) → HTTP ${p.status}`);
    const rv = await fetch(`${base}/p/fictional-revoked-profile-link-starfall-old`, { redirect: "manual" });
    r.check(rv.status === 404 || rv.status === 410 || rv.status === 403, `a revoked profile link stays revoked → HTTP ${rv.status}`);
  }
} finally {
  proc.kill("SIGTERM");
  await new Promise((res) => setTimeout(res, 500));
  if (proc.exitCode === null) proc.kill("SIGKILL");
  r.log(`server (PID ${proc.pid}) stopped`);
}
r.save(out);
process.exit(r.failed ? 1 : 0);
