import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase, setDbForTests } from "@/lib/db";
import { createMedia } from "@/lib/repo/media";
import { checkToken, forgetToken, saveToken, storedToken, tokenCreateUrl, tokenFile, tokenSource } from "@/lib/backup/guard/token";
import { offsiteConfig } from "@/lib/backup/guard/config";
import { createVerifiedBackup } from "@/lib/backup/guard/verified";

const TOKEN = "github_pat_" + "A1b2C3d4".repeat(10);
let data: string;
const BASE_TMP = os.tmpdir();
const PREV_TMPDIR = process.env.TMPDIR;
beforeEach(() => {
  data = fs.mkdtempSync(path.join(BASE_TMP, "watch-token-test-"));
  fs.mkdirSync(`${data}-tmp`, { recursive: true });
  process.env.TMPDIR = `${data}-tmp`;
  process.env.DATA_DIR = data;
  delete process.env.BACKUP_GITHUB_TOKEN;
  process.env.BACKUP_GITHUB_REPO = "owner/backups";
  process.env.BACKUP_PUBLIC_KEY = "-----BEGIN PUBLIC KEY-----\\nabc\\n-----END PUBLIC KEY-----";
});
afterEach(() => {
  for (const k of ["BACKUP_GITHUB_REPO", "BACKUP_PUBLIC_KEY", "BACKUP_GITHUB_TOKEN"]) delete process.env[k];
  fs.rmSync(data, { recursive: true, force: true });
  fs.rmSync(`${data}-tmp`, { recursive: true, force: true });
  if (PREV_TMPDIR === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = PREV_TMPDIR;
});

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

describe("off-site token saved from Studio → Backups", () => {
  it("is stored privately, used when no variable is set, and the variable wins", () => {
    expect(tokenSource().source).toBe("none");
    saveToken(TOKEN);
    expect((fs.statSync(tokenFile()).mode & 0o777).toString(8)).toBe("600");
    expect(storedToken()).toBe(TOKEN);
    expect(tokenSource()).toEqual({ source: "saved", hint: TOKEN.slice(-4) });
    expect(offsiteConfig()).toMatchObject({ token: TOKEN, repo: "owner/backups" });
    process.env.BACKUP_GITHUB_TOKEN = "github_pat_fromvariable";
    expect(offsiteConfig()).toMatchObject({ token: "github_pat_fromvariable" });
    delete process.env.BACKUP_GITHUB_TOKEN;
    forgetToken();
    expect(offsiteConfig()).toMatchObject({ missing: ["BACKUP_GITHUB_TOKEN"] });
  });

  it("is never inside a backup", async () => {
    const db = openDatabase(path.join(data, "watch.db"));
    setDbForTests(db);
    createMedia({ type: "movie", metadata: { title: "Token Film" } });
    saveToken(TOKEN);
    const b = await createVerifiedBackup("manual", { db, data });
    const listing = execFileSync("tar", ["-tzf", b.file], { encoding: "utf8" });
    expect(listing).not.toMatch(/secrets|token/);
    expect(fs.readFileSync(b.file).includes(Buffer.from(TOKEN))).toBe(false);
    db.close();
  });

  it("accepts only a fine-grained token that reaches the private repository with write access", async () => {
    expect((await checkToken("ghp_" + "x".repeat(36), "owner/backups", async () => reply(200, {}))).ok).toBe(false);
    expect((await checkToken(TOKEN, "owner/backups", async () => reply(401, {}))).message).toMatch(/didn't accept/);
    expect((await checkToken(TOKEN, "owner/backups", async () => reply(404, {}))).message).toMatch(/can't see/);
    expect((await checkToken(TOKEN, "owner/backups", async () => reply(200, { private: false }))).message).toMatch(/public/);
    expect((await checkToken(TOKEN, "owner/backups", async () => reply(200, { private: true, permissions: { push: false } }))).message).toMatch(/only read/);
    const seen: string[] = [];
    const ok = await checkToken(TOKEN, "owner/backups", async (u) => {
      seen.push(String(u));
      return String(u).includes("/repos/") ? reply(200, { private: true, permissions: { push: true } }) : reply(200, [{ full_name: "owner/backups", private: true }]);
    });
    expect(ok).toMatchObject({ ok: true, otherRepos: 0 });
    expect(seen.every((u) => u.startsWith("https://api.github.com/"))).toBe(true);
    const broad = await checkToken(TOKEN, "owner/backups", async (u) => (String(u).includes("/repos/") ? reply(200, { private: true }) : reply(200, [{ full_name: "owner/backups", private: true }, { full_name: "owner/secret", private: true }])));
    expect(broad).toMatchObject({ ok: true, otherRepos: 1 });
  });

  it("links to a pre-filled GitHub page", () => {
    const u = new URL(tokenCreateUrl("owner/backups"));
    expect(u.origin + u.pathname).toBe("https://github.com/settings/personal-access-tokens/new");
    expect(u.searchParams.get("contents")).toBe("write");
    expect(u.searchParams.get("target_name")).toBe("owner");
  });
});
