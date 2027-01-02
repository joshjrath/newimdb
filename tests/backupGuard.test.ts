/**
 * Automatic backups (src/lib/backup/guard): verified backups, isolated restore tests, retention,
 * encryption, off-site copies (against a fake GitHub), health and alerts. Synthetic data only.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase, setDbForTests, type DB } from "@/lib/db";
import { createMedia } from "@/lib/repo/media";
import { createVerifiedBackup, listBackups, promoteBackup, pruneBackups, restoreTest } from "@/lib/backup/guard/verified";
import { decryptEnvelope, encryptEnvelope, keyFingerprint, readEnvelopeHeader } from "@/lib/backup/guard/envelope";
import { offsiteToDelete, sendOffsite, type OffsiteAsset } from "@/lib/backup/guard/offsite";
import { assess } from "@/lib/backup/guard/health";
import { readStatus } from "@/lib/backup/guard/status";
import { announce } from "@/lib/backup/guard/alerts";
import { runBackup, runRestoreTest, runOffsite } from "@/lib/backup/guard/runner";
import { guardDir, RETENTION } from "@/lib/backup/guard/config";

let data: string;
let db: DB;

function library() {
  data = fs.mkdtempSync(path.join(os.tmpdir(), "watch-guard-test-"));
  process.env.DATA_DIR = data;
  // a private temp folder, so the clean-up check can't see another test file's restore in progress
  fs.mkdirSync(path.join(data, "..", `${path.basename(data)}-tmp`), { recursive: true });
  process.env.TMPDIR = path.join(data, "..", `${path.basename(data)}-tmp`);
  delete process.env.BACKUP_GITHUB_REPO;
  delete process.env.BACKUP_GITHUB_TOKEN;
  delete process.env.BACKUP_PUBLIC_KEY;
  db = openDatabase(path.join(data, "watch.db"));
  setDbForTests(db);
  createMedia({ type: "movie", metadata: { title: "Guard Film", year: 2020 }, review: { rating: 4, status: "completed", body: "private note" } });
  createMedia({ type: "tv", metadata: { title: "Guard Show", year: 2019 }, review: { status: "watching" } });
  fs.mkdirSync(path.join(data, "uploads"), { recursive: true });
  fs.writeFileSync(path.join(data, "uploads", "cover.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));
}

const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048, publicKeyEncoding: { type: "spki", format: "pem" }, privateKeyEncoding: { type: "pkcs8", format: "pem" } });

beforeEach(() => library());

describe("verified backups", () => {
  it("are checked, compressed, read back, and pass an isolated restore test", async () => {
    const b = await createVerifiedBackup("daily", { db, data });
    expect(fs.existsSync(b.file) && fs.existsSync(`${b.file}.json`)).toBe(true);
    expect(b.file.startsWith(path.join(data, "verified-backups", "daily"))).toBe(true);
    expect(b.manifest).toMatchObject({ kind: "daily", integrity: ["ok"], foreignKeyViolations: 0, titles: 2 });
    expect(JSON.stringify(b.manifest)).not.toContain("private note"); // checksums and counts only
    const r = await restoreTest(b.file);
    expect(r.ok, r.detail).toBe(true);
    expect(r.checks.length).toBeGreaterThanOrEqual(4);
    expect(fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith("watch-restore-test-") || f.startsWith("watch-guard-"))).toEqual([]); // cleaned up
  });

  it("a damaged backup fails the restore test", async () => {
    const b = await createVerifiedBackup("daily", { db, data });
    const buf = fs.readFileSync(b.file);
    buf[buf.length >> 1] ^= 0xff;
    fs.writeFileSync(b.file, buf);
    const r = await restoreTest(b.file);
    expect(r.ok).toBe(false);
    expect(r.detail).toContain("checksum");
  });

  it("a backup whose records don't match what was recorded fails the restore test", async () => {
    const b = await createVerifiedBackup("daily", { db, data });
    const m = JSON.parse(fs.readFileSync(`${b.file}.json`, "utf8"));
    fs.writeFileSync(`${b.file}.json`, JSON.stringify({ ...m, personalDigest: "0".repeat(64) }));
    const r = await restoreTest(b.file);
    expect(r.ok).toBe(false);
    expect(r.detail).toContain("fingerprints");
  });

  it("never changes the library", async () => {
    const before = db.prepare(`SELECT COUNT(*) n, GROUP_CONCAT(uid) u FROM media`).get();
    const rv = db.prepare(`SELECT * FROM review ORDER BY media_id`).all();
    await createVerifiedBackup("daily", { db, data });
    await restoreTest(listBackups()[0].file);
    expect(db.prepare(`SELECT COUNT(*) n, GROUP_CONCAT(uid) u FROM media`).get()).toEqual(before);
    expect(db.prepare(`SELECT * FROM review ORDER BY media_id`).all()).toEqual(rv);
  });
});

describe("retention", () => {
  it("keeps the newest of each kind and only ever deletes its own verified copies", async () => {
    fs.mkdirSync(path.join(data, "backups"), { recursive: true });
    fs.mkdirSync(path.join(data, "preserved", "backup-x"), { recursive: true });
    fs.writeFileSync(path.join(data, "backups", "watch-2026-auto-x.db"), "old");
    fs.writeFileSync(path.join(data, "preserved", "backup-x", "volume-raw.tar"), "keep");
    const first = await createVerifiedBackup("daily", { db, data });
    // fabricate older copies of the same backup under earlier names
    for (let i = 1; i <= RETENTION.daily + 2; i++) {
      const f = first.file.replace(/specular-watch-[^/]+-daily/, `specular-watch-2020-01-${String(i).padStart(2, "0")}T00-00-00-000Z-daily`);
      fs.copyFileSync(first.file, f);
      fs.writeFileSync(`${f}.json`, JSON.stringify({ ...first.manifest, createdAt: `2020-01-${String(i).padStart(2, "0")}T00:00:00.000Z` }));
    }
    const removed = pruneBackups();
    expect(removed.length).toBe(3);
    expect(listBackups().filter((b) => b.manifest.kind === "daily").length).toBe(RETENTION.daily);
    expect(listBackups()[0].file).toBe(first.file); // the newest stays
    expect(fs.existsSync(path.join(data, "backups", "watch-2026-auto-x.db"))).toBe(true);
    expect(fs.existsSync(path.join(data, "preserved", "backup-x", "volume-raw.tar"))).toBe(true);
  });

  it("the only backup is never deleted, even with a retention of zero", async () => {
    await createVerifiedBackup("manual", { db, data });
    expect(pruneBackups(guardDir(), { daily: 0, weekly: 0, monthly: 0, predeploy: 0, manual: 0 })).toEqual([]);
    expect(listBackups().length).toBe(1);
  });

  it("a daily backup is also kept as the week's and month's when those are due, then not again", async () => {
    await runBackup("daily", { now: new Date("2027-02-01T03:00:00Z") });
    expect(listBackups().map((b) => b.manifest.kind).sort()).toEqual(["daily", "monthly", "weekly"]);
    await runBackup("daily", { now: new Date("2027-02-02T03:00:00Z") });
    expect(listBackups().filter((b) => b.manifest.kind === "weekly").length).toBe(1);
    expect(listBackups().filter((b) => b.manifest.kind === "monthly").length).toBe(1);
    const s = readStatus();
    expect(s.lastSuccessfulBackup?.ok).toBe(true);
    expect(s.lastByKind?.daily).toBe("2027-02-02T03:00:00.000Z");
    const promoted = listBackups().find((b) => b.manifest.kind === "weekly")!;
    expect(promoted.manifest.promotedFrom).toMatch(/-daily\.tar\.gz$/);
    expect((await restoreTest(promoted.file)).ok).toBe(true);
    void promoteBackup;
  });

  it("the restore-test step records its result", async () => {
    const none = await runRestoreTest();
    expect(none.ok).toBe(false);
    await runBackup("daily");
    expect((await runRestoreTest()).ok).toBe(true);
    expect(readStatus().lastSuccessfulRestoreTest?.detail).toContain("every personal record (2 titles) verified");
  });
});

describe("encryption", () => {
  it("round-trips, and detects any change", () => {
    const plain = crypto.randomBytes(100_000);
    const enc = encryptEnvelope(plain, publicKey, { name: "x.tar.gz", createdAt: "2027-01-01T00:00:00Z" });
    expect(enc.includes(plain.subarray(0, 64))).toBe(false);
    expect(decryptEnvelope(enc, privateKey).plain.equals(plain)).toBe(true);
    for (const at of [20, enc.length >> 1, enc.length - 3]) {
      const bad = Buffer.from(enc);
      bad[at] ^= 1;
      expect(() => decryptEnvelope(bad, privateKey)).toThrow();
    }
    const other = crypto.generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
    expect(() => decryptEnvelope(enc, other.privateKey)).toThrow();
    expect(keyFingerprint(publicKey)).toMatch(/^[0-9a-f]{4}(:[0-9a-f]{4}){3}$/);
  });
});

/** A tiny in-memory GitHub: one repository with releases and assets. */
function fakeGitHub(opts: { private?: boolean; corruptDownload?: boolean; gitKb?: number } = {}) {
  const assets: (OffsiteAsset & { data: Buffer })[] = [];
  let release: { id: number } | null = null;
  let readme = false;
  let nextId = 1;
  const calls: string[] = [];
  const json = (status: number, body: unknown) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  const f = (async (url: string | URL, init: RequestInit = {}) => {
    const u = new URL(String(url));
    const m = init.method ?? "GET";
    calls.push(`${m} ${u.host}${u.pathname}`);
    if ((init.headers as Record<string, string>).Authorization !== "Bearer t0ken") return json(401, { message: "Bad credentials" });
    const p = u.pathname.replace("/repos/me/backups", "");
    if (p === "" && m === "GET") return json(200, { private: opts.private ?? true, size: opts.gitKb ?? 1 });
    if (p === "/releases/tags/offsite-backups") return release ? json(200, release) : json(404, { message: "Not Found" });
    if (p === "/contents/README.md" && m === "GET") return readme ? json(200, {}) : json(404, {});
    if (p === "/contents/README.md" && m === "PUT") return (readme = true), json(201, {});
    if (p === "/releases" && m === "POST") return readme ? ((release = { id: 77 }), json(201, release)) : json(422, { message: "Repository is empty" });
    if (p === "/releases/77/assets" && u.host === "uploads.github.com") {
      const data = Buffer.from(init.body as Uint8Array);
      const a = { id: nextId++, name: u.searchParams.get("name")!, size: data.length, createdAt: new Date().toISOString(), data };
      assets.push(a);
      return json(201, { id: a.id, name: a.name, size: a.size, created_at: a.createdAt });
    }
    if (p === "/releases/77/assets") return json(200, u.searchParams.get("page") === "1" ? assets.map((a) => ({ id: a.id, name: a.name, size: a.size, created_at: a.createdAt })) : []);
    const am = /^\/releases\/assets\/(\d+)$/.exec(p);
    if (am && m === "GET") {
      const a = assets.find((x) => x.id === Number(am[1]))!;
      const d = Buffer.from(a.data);
      if (opts.corruptDownload) d[d.length - 1] ^= 1;
      return new Response(new Uint8Array(d), { status: 200 });
    }
    if (am && m === "DELETE") return assets.splice(assets.findIndex((x) => x.id === Number(am[1])), 1), json(204, null);
    return json(404, { message: `unhandled ${m} ${p}` });
  }) as typeof fetch;
  return { f, assets, calls };
}

describe("off-site copies", () => {
  const cfg = { repo: "me/backups", token: "t0ken", publicKeyPem: publicKey };

  it("are encrypted, uploaded, downloaded again and checked; the private key restores the exact backup", async () => {
    const b = await createVerifiedBackup("daily", { db, data });
    const gh = fakeGitHub();
    const r = await sendOffsite(b, cfg, gh.f);
    expect(gh.assets.length).toBe(1);
    const stored = gh.assets[0].data;
    expect(stored.includes(fs.readFileSync(b.file).subarray(0, 64))).toBe(false); // nothing readable leaves the server
    expect(readEnvelopeHeader(stored).plaintextSha256).toBe(b.manifest.gzSha256);
    const { plain } = decryptEnvelope(stored, privateKey);
    expect(crypto.createHash("sha256").update(plain).digest("hex")).toBe(b.manifest.gzSha256);
    expect(r).toMatchObject({ count: 1, removed: 0 });
    // the same backup sent again is not duplicated
    await sendOffsite(b, cfg, gh.f);
    expect(gh.assets.length).toBe(1);
  });

  it("refuse a public repository, and fail when the copy doesn't download identically", async () => {
    const b = await createVerifiedBackup("daily", { db, data });
    await expect(sendOffsite(b, cfg, fakeGitHub({ private: false }).f)).rejects.toThrow(/not private/);
    await expect(sendOffsite(b, cfg, fakeGitHub({ corruptDownload: true }).f)).rejects.toThrow(/did not download identically/);
    await expect(sendOffsite(b, { ...cfg, token: "wrong" }, fakeGitHub().f)).rejects.toThrow(/401/);
  });

  it("retention keeps 8 recent and one per month for 12 months", () => {
    const names: OffsiteAsset[] = [];
    let id = 1;
    for (let mo = 1; mo <= 12; mo++) for (const d of ["01", "08", "15", "22"]) names.push({ id: id++, name: `specular-watch-2026-${String(mo).padStart(2, "0")}-${d}T03-00-00-000Z.tar.gz.swbk`, size: 5, createdAt: "" });
    names.push({ id: 999, name: "README-not-a-backup.txt", size: 1, createdAt: "" });
    const drop = offsiteToDelete(names);
    const kept = names.filter((a) => a.name.endsWith(".swbk") && !drop.includes(a));
    expect(kept.length).toBe(8 + 10); // newest 8 (two months) + the newest of each of the 10 earlier months
    expect(drop.some((a) => a.id === 999)).toBe(false);
    expect(offsiteToDelete(names.slice(0, 1))).toEqual([]);
  });

  it("stay under the total size cap by dropping the oldest, but always keep the newest", () => {
    const a = (id: number, day: string, size: number): OffsiteAsset => ({ id, name: `specular-watch-2027-01-${day}T03-00-00-000Z.tar.gz.swbk`, size, createdAt: "" });
    const assets = [a(1, "01", 400), a(2, "08", 400), a(3, "15", 400), a(4, "22", 400)];
    expect(offsiteToDelete(assets, { weekly: 8, monthly: 12 }, 1000).map((x) => x.id).sort()).toEqual([1, 2]);
    expect(offsiteToDelete([a(9, "29", 5000), ...assets], { weekly: 8, monthly: 12 }, 1000).map((x) => x.id).sort()).toEqual([1, 2, 3, 4]); // newest kept even alone over the cap
  });

  it("record the backup repository's Git history size, and flag it when something large was committed", async () => {
    const b = await createVerifiedBackup("daily", { db, data });
    expect((await sendOffsite(b, cfg, fakeGitHub({ gitKb: 12 }).f)).gitHistoryBytes).toBe(12 * 1024);
    const good = { at: "2027-03-01T03:00:00Z", ok: true, detail: "", kind: "daily" };
    process.env.BACKUP_GITHUB_REPO = "me/backups";
    process.env.BACKUP_GITHUB_TOKEN = "t0ken";
    process.env.BACKUP_PUBLIC_KEY = publicKey;
    const base = { lastBackup: good, lastSuccessfulBackup: good, lastRestoreTest: good, lastSuccessfulRestoreTest: good, lastOffsite: good, lastSuccessfulOffsite: good };
    const now = Date.parse("2027-03-01T12:00:00Z");
    expect(assess({ ...base, offsiteGitBytes: 20 * 1024 }, null, now).issues).toEqual([]);
    expect(assess({ ...base, offsiteGitBytes: 80 * 1048576 }, null, now).issues.map((i) => i.key)).toEqual(["offsite-git-history"]);
  });

  it("the off-site step reports when it isn't set up, and records success when it is", async () => {
    await runBackup("daily");
    await expect(runOffsite()).rejects.toThrow(/not set up/);
    expect(readStatus().lastOffsite?.ok).toBe(false);
    process.env.BACKUP_GITHUB_REPO = "me/backups";
    process.env.BACKUP_GITHUB_TOKEN = "t0ken";
    process.env.BACKUP_PUBLIC_KEY = publicKey.replace(/\n/g, "\\n"); // as pasted into one line
    const gh = fakeGitHub();
    await runOffsite({ fetchImpl: gh.f });
    expect(readStatus().lastSuccessfulOffsite?.ok).toBe(true);
    expect(readStatus().offsiteCount).toBe(1);
  });
});

describe("health and alerts", () => {
  it("flags missing, stale and failed steps, a blocked release and a full disk", () => {
    const now = Date.parse("2027-03-01T12:00:00Z");
    expect(assess({}, null, now).issues.map((i) => i.key)).toEqual(["backup-stale", "offsite-unconfigured"]);
    const good = { at: "2027-03-01T03:00:00Z", ok: true, detail: "", kind: "daily" };
    const healthy = assess({ lastBackup: good, lastSuccessfulBackup: good, lastRestoreTest: good, lastSuccessfulRestoreTest: good }, { usedBytes: 1, totalBytes: 10, freeBytes: 9, verifiedBytes: 1 }, now);
    expect(healthy.issues.map((i) => i.key)).toEqual(["offsite-unconfigured"]);
    expect(healthy.level).toBe("attention");
    const bad = assess({ lastBackup: { ...good, ok: false, detail: "disk" }, lastSuccessfulBackup: { ...good, at: "2027-02-20T00:00:00Z" }, lastRelease: { at: "", commit: "abc", ok: false, detail: "rehearsal failed" } }, { usedBytes: 9, totalBytes: 10, freeBytes: 1, verifiedBytes: 1 }, now);
    expect(bad.level).toBe("failing");
    expect(bad.issues.map((i) => i.key)).toEqual(expect.arrayContaining(["backup-failed", "backup-stale", "release-blocked", "disk-full"]));
  });

  it("announce each problem once a day in the inbox (and by push), never twice", async () => {
    const pushes: string[] = [];
    const push = (async (m: { body?: string }) => (pushes.push(m.body ?? ""), { sent: 1, failed: 0, removed: 0, configured: true })) as never;
    const issue = [{ key: "backup-failed", level: "failing" as const, text: "The last backup failed: x" }];
    expect(await announce(issue, { db, now: new Date("2027-03-01T10:00:00Z"), push })).toEqual(["backup-failed"]);
    expect(await announce(issue, { db, now: new Date("2027-03-01T18:00:00Z"), push })).toEqual([]);
    expect(await announce(issue, { db, now: new Date("2027-03-02T09:00:00Z"), push })).toEqual(["backup-failed"]);
    const rows = db.prepare(`SELECT category, title, href FROM notification WHERE category = 'backup'`).all();
    expect(rows).toEqual([
      { category: "backup", title: "Backup problem", href: "/studio/backups" },
      { category: "backup", title: "Backup problem", href: "/studio/backups" },
    ]);
    expect(pushes.length).toBe(2);
  });
});
