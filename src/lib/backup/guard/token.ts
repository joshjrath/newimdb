import fs from "node:fs";
import path from "node:path";
import { dataDir } from "../../db.ts";

/**
 * The off-site upload token, when it was pasted into Studio → Backups instead of set as the
 * Railway variable BACKUP_GITHUB_TOKEN (the variable wins when both exist).
 *
 * Stored in <data>/secrets/, readable only by the app (0600). It is never in a backup: full and
 * verified backups contain only watch.db and uploads/, so neither the volume copies nor the
 * off-site copies carry it. It is never returned by the API or written to logs; the dashboard
 * only shows where it came from and its last four characters.
 */
export const secretsDir = () => path.join(dataDir(), "secrets");
export const tokenFile = () => path.join(secretsDir(), "offsite-github-token");

export function storedToken(): string {
  try {
    return fs.readFileSync(tokenFile(), "utf8").trim();
  } catch {
    return "";
  }
}
export function tokenSource(): { source: "variable" | "saved" | "none"; hint: string | null } {
  const env = process.env.BACKUP_GITHUB_TOKEN?.trim();
  if (env) return { source: "variable", hint: env.slice(-4) };
  const s = storedToken();
  return s ? { source: "saved", hint: s.slice(-4) } : { source: "none", hint: null };
}
export function saveToken(token: string) {
  fs.mkdirSync(secretsDir(), { recursive: true, mode: 0o700 });
  const tmp = `${tokenFile()}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, token, { mode: 0o600 });
  fs.renameSync(tmp, tokenFile());
}
export function forgetToken() {
  fs.rmSync(tokenFile(), { force: true });
}

/** Only fine-grained tokens: they can be limited to the backup repository alone. */
export const looksFineGrained = (t: string) => /^github_pat_[A-Za-z0-9_]{50,}$/.test(t);

export interface TokenCheck { ok: boolean; message: string; otherRepos?: number }
/**
 * Check a token before saving it: it must reach the backup repository, which must be private,
 * with write access, and it should reach nothing else. Reads only; nothing is uploaded here.
 */
export async function checkToken(token: string, repo: string, fetchImpl: typeof fetch = fetch): Promise<TokenCheck> {
  if (!looksFineGrained(token)) return { ok: false, message: "That isn't a fine-grained token (they start with github_pat_). Classic tokens can reach all your repositories, so they aren't accepted." };
  const h = { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "entertainment-os-backup" };
  const r = await fetchImpl(`https://api.github.com/repos/${repo}`, { headers: h });
  if (r.status === 401) return { ok: false, message: "GitHub didn't accept that token (expired, revoked or mistyped)." };
  if (r.status === 404 || r.status === 403) return { ok: false, message: `The token can't see ${repo}. Under "Repository access", choose "Only select repositories" and pick it.` };
  if (!r.ok) return { ok: false, message: `GitHub answered ${r.status}; try again in a minute.` };
  const info = (await r.json()) as { private?: boolean; permissions?: { push?: boolean } };
  if (!info.private) return { ok: false, message: `${repo} is public. Off-site copies only go to a private repository.` };
  if (info.permissions && info.permissions.push === false) return { ok: false, message: 'The token can only read. Give it "Contents: Read and write".' };
  let otherRepos = 0;
  try {
    const l = await fetchImpl("https://api.github.com/installation/repositories?per_page=100", { headers: h });
    const u = l.ok ? l : await fetchImpl("https://api.github.com/user/repos?per_page=100&affiliation=owner,collaborator,organization_member", { headers: h });
    if (u.ok) {
      const j = (await u.json()) as { repositories?: { full_name: string; private: boolean }[] } | { full_name: string; private: boolean }[];
      const list = Array.isArray(j) ? j : (j.repositories ?? []);
      otherRepos = list.filter((x) => x.private && x.full_name.toLowerCase() !== repo.toLowerCase()).length;
    }
  } catch {}
  return { ok: true, otherRepos, message: otherRepos ? `Works, but it can also reach ${otherRepos} other private repositor${otherRepos === 1 ? "y" : "ies"}. Consider limiting it to ${repo} only.` : `Works: it reaches ${repo} (private) with write access.` };
}

/** A pre-filled "new fine-grained token" page on GitHub (you still choose the repository and confirm). */
export function tokenCreateUrl(repo: string): string {
  const [owner] = repo.split("/");
  const q = new URLSearchParams({ name: "Entertainment OS off-site backups", description: `Uploads encrypted backups to ${repo} only.`, target_name: owner, expires_in: "366", contents: "write" });
  return `https://github.com/settings/personal-access-tokens/new?${q}`;
}
