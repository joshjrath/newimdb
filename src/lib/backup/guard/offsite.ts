import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { OFFSITE_LIMITS, OFFSITE_RETENTION, type OffsiteConfig } from "./config.ts";
import { encryptEnvelope, readEnvelopeHeader } from "./envelope.ts";
import type { VerifiedBackup } from "./verified.ts";

/**
 * Off-site copies in a private GitHub repository, as assets of one release ("offsite-backups").
 * Only encrypted files are ever sent; the server holds the public key only.
 */
export const OFFSITE_TAG = "offsite-backups";
const API = "https://api.github.com";
const UPLOADS = "https://uploads.github.com";

export interface OffsiteAsset {
  id: number;
  name: string;
  size: number;
  createdAt: string;
}

type Fetch = typeof fetch;

export class GitHubOffsite {
  private cfg: Pick<OffsiteConfig, "repo" | "token">;
  private f: Fetch;
  constructor(cfg: Pick<OffsiteConfig, "repo" | "token">, f: Fetch = fetch) {
    this.cfg = cfg;
    this.f = f;
  }

  private async call(url: string, init: RequestInit = {}, okStatuses = [200]): Promise<Response> {
    const res = await this.f(url, {
      ...init,
      headers: { Authorization: `Bearer ${this.cfg.token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "specular-watch-backup", ...(init.headers ?? {}) },
      signal: AbortSignal.timeout(120_000),
    });
    if (!okStatuses.includes(res.status)) {
      const msg = ((await res.json().catch(() => ({}))) as { message?: string }).message ?? "";
      throw new Error(`GitHub ${init.method ?? "GET"} ${new URL(url).pathname.replace(/\/repos\/[^/]+\/[^/]+/, "/repos/…")}: ${res.status} ${msg}`.trim());
    }
    return res;
  }

  /** The release that holds the copies (created on first use; the repository must be private). */
  /** Size of the repository's Git history in bytes (GitHub reports it in KB). Release files aren't included. */
  gitHistoryBytes = 0;

  async release(): Promise<{ id: number }> {
    const repo = (await (await this.call(`${API}/repos/${this.cfg.repo}`)).json()) as { private: boolean; size: number };
    if (!repo.private) throw new Error("the backup repository is not private: refusing to store backups there");
    this.gitHistoryBytes = (repo.size ?? 0) * 1024;
    const got = await this.call(`${API}/repos/${this.cfg.repo}/releases/tags/${OFFSITE_TAG}`, {}, [200, 404]);
    if (got.status === 200) return (await got.json()) as { id: number };
    // A release needs a commit to tag: give an empty repository a README first.
    const readme = await this.call(`${API}/repos/${this.cfg.repo}/contents/README.md`, {}, [200, 404]);
    if (readme.status === 404)
      await this.call(`${API}/repos/${this.cfg.repo}/contents/README.md`, {
        method: "PUT",
        body: JSON.stringify({ message: "Off-site backups (encrypted)", content: Buffer.from("# Encrypted off-site backups\n\nWritten automatically by Entertainment OS. Each file is encrypted; only the owner's private key can open it.\n").toString("base64") }),
      }, [201]);
    const created = await this.call(`${API}/repos/${this.cfg.repo}/releases`, {
      method: "POST",
      body: JSON.stringify({ tag_name: OFFSITE_TAG, name: "Encrypted off-site backups", body: "Written automatically. Do not edit.", prerelease: true }),
    }, [201]);
    return (await created.json()) as { id: number };
  }

  async list(releaseId: number): Promise<OffsiteAsset[]> {
    const out: OffsiteAsset[] = [];
    for (let page = 1; page < 20; page++) {
      const items = (await (await this.call(`${API}/repos/${this.cfg.repo}/releases/${releaseId}/assets?per_page=100&page=${page}`)).json()) as { id: number; name: string; size: number; created_at: string }[];
      out.push(...items.map((a) => ({ id: a.id, name: a.name, size: a.size, createdAt: a.created_at })));
      if (items.length < 100) break;
    }
    return out.sort((a, b) => b.name.localeCompare(a.name));
  }

  async upload(releaseId: number, name: string, data: Buffer): Promise<OffsiteAsset> {
    const res = await this.call(`${UPLOADS}/repos/${this.cfg.repo}/releases/${releaseId}/assets?name=${encodeURIComponent(name)}`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: new Uint8Array(data),
    }, [201]);
    const a = (await res.json()) as { id: number; name: string; size: number; created_at: string };
    return { id: a.id, name: a.name, size: a.size, createdAt: a.created_at };
  }

  async download(assetId: number): Promise<Buffer> {
    const res = await this.call(`${API}/repos/${this.cfg.repo}/releases/assets/${assetId}`, { headers: { Accept: "application/octet-stream" } });
    return Buffer.from(await res.arrayBuffer());
  }

  async remove(assetId: number): Promise<void> {
    await this.call(`${API}/repos/${this.cfg.repo}/releases/assets/${assetId}`, { method: "DELETE" }, [204]);
  }
}

/**
 * Which off-site copies to delete: keep the newest `weekly`, plus the newest copy of each of the last
 * `monthly` months; then, if the kept copies together exceed `maxTotalBytes`, drop the oldest kept ones
 * until they fit. The newest copy is always kept.
 */
export function offsiteToDelete(assets: OffsiteAsset[], keep = OFFSITE_RETENTION, maxTotalBytes = OFFSITE_LIMITS.maxTotalBytes): OffsiteAsset[] {
  const mine = assets.filter((a) => /^specular-watch-.+\.swbk$/.test(a.name)).sort((a, b) => b.name.localeCompare(a.name));
  const kept = new Set(mine.slice(0, Math.max(1, keep.weekly)).map((a) => a.id));
  const months = new Set<string>();
  for (const a of mine) {
    const m = /^specular-watch-(\d{4}-\d{2})/.exec(a.name)?.[1];
    if (!m || months.has(m)) continue;
    months.add(m);
    if (months.size <= keep.monthly) kept.add(a.id);
  }
  let total = mine.filter((a) => kept.has(a.id)).reduce((n, a) => n + a.size, 0);
  for (const a of [...mine].reverse()) {
    if (total <= maxTotalBytes) break;
    if (a.id === mine[0].id || !kept.has(a.id)) continue;
    kept.delete(a.id);
    total -= a.size;
  }
  return mine.filter((a) => !kept.has(a.id));
}

export interface OffsiteResult {
  name: string;
  bytes: number;
  sha256: string;
  removed: number;
  totalBytes: number;
  count: number;
  gitHistoryBytes: number;
}

/**
 * Encrypt a verified backup, upload it, download it again and check it byte for byte (and that it is
 * the backup it claims to be), then apply the retention. Older copies are deleted only after the new
 * one has been verified.
 */
export async function sendOffsite(b: VerifiedBackup, cfg: OffsiteConfig, f: Fetch = fetch): Promise<OffsiteResult> {
  const gh = new GitHubOffsite(cfg, f);
  const plain = fs.readFileSync(b.file);
  if (crypto.createHash("sha256").update(plain).digest("hex") !== b.manifest.gzSha256) throw new Error("the local backup no longer matches its checksum");
  const name = `${path.basename(b.file).replace(/-[a-z]+\.tar\.gz$/, "")}.tar.gz.swbk`;
  const enc = encryptEnvelope(plain, cfg.publicKeyPem, { name: path.basename(b.file), createdAt: b.manifest.createdAt });
  if (enc.length > OFFSITE_LIMITS.maxFileBytes) throw new Error(`the encrypted copy is ${Math.round(enc.length / 1048576)} MB, over GitHub's limit for one file`);
  const sha256 = crypto.createHash("sha256").update(enc).digest("hex");
  const rel = await gh.release();
  const existing = (await gh.list(rel.id)).find((a) => a.name === name);
  const asset = existing && existing.size === enc.length ? existing : await gh.upload(rel.id, name, enc);
  const back = await gh.download(asset.id);
  const backSha = crypto.createHash("sha256").update(back).digest("hex");
  // a re-upload of the same backup is encrypted afresh, so compare the content it protects instead
  if (existing && existing.id === asset.id) {
    if (readEnvelopeHeader(back).plaintextSha256 !== b.manifest.gzSha256) throw new Error("the off-site copy does not match the local backup");
  } else if (backSha !== sha256) throw new Error("the uploaded copy did not download identically");
  if (readEnvelopeHeader(back).plaintextSha256 !== b.manifest.gzSha256) throw new Error("the off-site copy does not protect this backup");
  const all = await gh.list(rel.id);
  const drop = offsiteToDelete(all);
  for (const a of drop) if (a.id !== asset.id) await gh.remove(a.id);
  const left = all.filter((a) => !drop.some((d) => d.id === a.id));
  return { name, bytes: enc.length, sha256: backSha, removed: drop.length, totalBytes: left.reduce((n, a) => n + a.size, 0), count: left.length, gitHistoryBytes: gh.gitHistoryBytes };
}
