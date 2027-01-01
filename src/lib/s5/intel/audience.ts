import { getDb, nowIso, type DB } from "../../db";
import { RepoError } from "../../errors";
import { mediaHref } from "../../domain/links";
import type { MediaType } from "../../domain/types";
import { loadLibrary, type LibItem } from "../../intel/dna/library";

/**
 * You vs the audience. Audience scores come from external_rating (provider, value, scale, votes,
 * retrieved date, provenance live | file | fixture | mock) and, where its provenance is known,
 * IMDb's rating already stored on the title (from IMDb's public ratings file, with its date).
 *
 * Rules:
 *  - Each provider is compared separately; different services are never treated as one population.
 *  - Normalisation is stated: both sides are mapped to 0–100 (yours: rating ÷ 5 × 100; theirs:
 *    value ÷ scale_max × 100). The gap is in those points.
 *  - Fixture and mock rows are labelled wherever they appear, and excluded from lists unless asked.
 *  - Nothing is fetched or invented here; a title with no audience score simply isn't compared.
 */

export type Provenance = "live" | "file" | "fixture" | "mock" | "unknown";

export interface AudienceScore {
  mediaId: number;
  provider: string;
  value: number;
  scaleMax: number;
  votes: number | null;
  retrievedAt: string | null;
  provenance: Provenance;
  /** value ÷ scaleMax × 100. */
  pct: number;
}

export const NORMALISATION = "Both ratings mapped to 0–100: yours as rating ÷ 5 × 100, the audience's as value ÷ scale maximum × 100. Gaps are in those points.";
export const GAP = 15;

const round1 = (x: number) => Math.round(x * 10) / 10;

/** Every audience score you hold, provider-labelled. */
export function audienceScores(db: DB = getDb(), opts: { includeTest?: boolean } = {}): AudienceScore[] {
  const out: AudienceScore[] = [];
  try {
    for (const r of db.prepare(`SELECT media_id, provider, value, scale_max, votes, retrieved_at, provenance FROM external_rating WHERE scale_max > 0`).all() as { media_id: number; provider: string; value: number; scale_max: number; votes: number | null; retrieved_at: string; provenance: Provenance }[]) {
      if (!opts.includeTest && (r.provenance === "fixture" || r.provenance === "mock")) continue;
      out.push({ mediaId: r.media_id, provider: r.provider, value: r.value, scaleMax: r.scale_max, votes: r.votes, retrievedAt: r.retrieved_at, provenance: r.provenance, pct: round1((r.value / r.scale_max) * 100) });
    }
  } catch {
    /* table missing on an old schema */
  }
  const have = new Set(out.filter((x) => x.provider.toLowerCase() === "imdb").map((x) => x.mediaId));
  // IMDb's rating on the title, only when we know where and when it came from (the ratings file job sets the date).
  for (const r of db.prepare(`SELECT id, imdb_rating AS v, imdb_votes AS votes, imdb_rating_at AS at FROM media WHERE imdb_rating IS NOT NULL AND imdb_rating_at IS NOT NULL`).all() as { id: number; v: number; votes: number | null; at: string }[]) {
    if (have.has(r.id)) continue;
    out.push({ mediaId: r.id, provider: "IMDb", value: r.v, scaleMax: 10, votes: r.votes, retrievedAt: r.at, provenance: "file", pct: round1(r.v * 10) });
  }
  return out;
}

export interface Pair {
  id: number;
  title: string;
  type: MediaType;
  href: string;
  posterUrl: string | null;
  mine: number;
  minePct: number;
  audience: AudienceScore;
  gap: number;
}

export interface ProviderSummary {
  provider: string;
  compared: number;
  avgGap: number | null;
  higher: number;
  lower: number;
  provenance: Provenance[];
  latest: string | null;
  medianVotes: number | null;
}

export interface AudienceView {
  state: "ok" | "empty";
  normalisation: string;
  providers: ProviderSummary[];
  /** Lists per provider (never mixed). */
  byProvider: Record<string, {
    enjoyedMore: Pair[];
    enjoyedLess: Pair[];
    underratedFavourites: Pair[];
    acclaimedMisses: Pair[];
    genresDiffer: { genre: string; n: number; avgGap: number }[];
    franchisesAlign: { id: number; name: string; n: number; avgGap: number }[];
  }>;
  testData: number;
  notes: string[];
}

export function audienceView(db: DB = getDb(), libIn?: LibItem[]): AudienceView {
  const lib = libIn ?? loadLibrary(db);
  const byId = new Map(lib.map((t) => [t.id, t]));
  const scores = audienceScores(db);
  const testData = audienceScores(db, { includeTest: true }).length - scores.length;
  const pairsBy = new Map<string, Pair[]>();
  for (const s of scores) {
    const t = byId.get(s.mediaId);
    if (!t || t.rating == null) continue;
    const minePct = round1((t.rating / 5) * 100);
    { const arr = pairsBy.get(s.provider); if (arr) arr.push({ id: t.id, title: t.title, type: t.type, href: mediaHref(t), posterUrl: t.posterUrl, mine: t.rating, minePct, audience: s, gap: round1(minePct - s.pct) }); else pairsBy.set(s.provider, [{ id: t.id, title: t.title, type: t.type, href: mediaHref(t), posterUrl: t.posterUrl, mine: t.rating, minePct, audience: s, gap: round1(minePct - s.pct) }]); }
  }
  const providers: ProviderSummary[] = [];
  const byProvider: AudienceView["byProvider"] = {};
  for (const [provider, pairs] of pairsBy) {
    const votes = pairs.map((p) => p.audience.votes).filter((v): v is number => v != null).sort((a, b) => a - b);
    providers.push({
      provider, compared: pairs.length, avgGap: pairs.length ? round1(pairs.reduce((a, p) => a + p.gap, 0) / pairs.length) : null,
      higher: pairs.filter((p) => p.gap >= GAP).length, lower: pairs.filter((p) => p.gap <= -GAP).length,
      provenance: [...new Set(pairs.map((p) => p.audience.provenance))], latest: pairs.map((p) => p.audience.retrievedAt ?? "").sort().pop() || null,
      medianVotes: votes.length ? votes[Math.floor(votes.length / 2)] : null,
    });
    const gen = new Map<string, number[]>();
    const fr = new Map<string, { name: string; gaps: number[] }>();
    for (const p of pairs) for (const f of byId.get(p.id)!.features) {
      if (f.dimension === "genre") { const arr = gen.get(f.label); if (arr) arr.push(p.gap); else gen.set(f.label, [p.gap]); }
      if (f.dimension === "franchise") fr.set(f.key, { name: f.label, gaps: [...(fr.get(f.key)?.gaps ?? []), p.gap] });
    }
    const avg = (xs: number[]) => round1(xs.reduce((a, x) => a + x, 0) / xs.length);
    byProvider[provider] = {
      enjoyedMore: pairs.filter((p) => p.gap >= GAP).sort((a, b) => b.gap - a.gap).slice(0, 12),
      enjoyedLess: pairs.filter((p) => p.gap <= -GAP).sort((a, b) => a.gap - b.gap).slice(0, 12),
      underratedFavourites: pairs.filter((p) => p.mine >= 4.5 && p.audience.pct < 70).sort((a, b) => a.audience.pct - b.audience.pct).slice(0, 10),
      acclaimedMisses: pairs.filter((p) => p.audience.pct >= 80 && p.mine <= 3).sort((a, b) => b.audience.pct - a.audience.pct).slice(0, 10),
      genresDiffer: [...gen].filter(([, g]) => g.length >= 3).map(([genre, g]) => ({ genre, n: g.length, avgGap: avg(g) })).filter((g) => Math.abs(g.avgGap) >= 8).sort((a, b) => Math.abs(b.avgGap) - Math.abs(a.avgGap)).slice(0, 8),
      franchisesAlign: [...fr].filter(([, f]) => f.gaps.length >= 2).map(([id, f]) => ({ id: Number(id), name: f.name, n: f.gaps.length, avgGap: avg(f.gaps) })).filter((f) => Math.abs(f.avgGap) < 6).sort((a, b) => b.n - a.n).slice(0, 8),
    };
  }
  providers.sort((a, b) => b.compared - a.compared);
  const notes = [NORMALISATION, "Each provider is its own audience with its own voters and scale; they are never combined."];
  if (testData) notes.push(`${testData} fixture/mock audience score${testData === 1 ? " is" : "s are"} stored; they are left out here and labelled wherever shown.`);
  return { state: providers.length ? "ok" : "empty", normalisation: NORMALISATION, providers, byProvider, testData, notes };
}

/**
 * Store an audience score you supply (e.g. from a file you imported or a value you looked up).
 * Provenance is required and kept; a fixture/mock value is never presented as live.
 */
export function setExternalRating(input: { mediaId: number; provider: string; value: number; scaleMax: number; votes?: number | null; retrievedAt?: string | null; provenance: Exclude<Provenance, "unknown"> }, db: DB = getDb()) {
  if (!(input.scaleMax > 0) || input.value < 0 || input.value > input.scaleMax) throw new RepoError("invalid", "The value must be between 0 and the scale maximum.");
  if (!db.prepare(`SELECT 1 FROM media WHERE id = ?`).get(input.mediaId)) throw new RepoError("not_found", "That title no longer exists.");
  const provider = input.provider.trim().slice(0, 60);
  if (!provider) throw new RepoError("invalid", "Name the provider.");
  const before = db.prepare(`SELECT provider, value, scale_max, votes, retrieved_at, provenance FROM external_rating WHERE media_id = ? AND provider = ?`).get(input.mediaId, provider) ?? null;
  db.prepare(`INSERT INTO external_rating (media_id, provider, value, scale_max, votes, retrieved_at, provenance) VALUES (?,?,?,?,?,?,?) ON CONFLICT(media_id, provider) DO UPDATE SET value = excluded.value, scale_max = excluded.scale_max, votes = excluded.votes, retrieved_at = excluded.retrieved_at, provenance = excluded.provenance`).run(
    input.mediaId, provider, input.value, input.scaleMax, input.votes ?? null, input.retrievedAt ?? nowIso(), input.provenance,
  );
  return { before };
}

export function removeExternalRating(mediaId: number, provider: string, db: DB = getDb()) {
  const before = db.prepare(`SELECT provider, value, scale_max AS scaleMax, votes, retrieved_at AS retrievedAt, provenance FROM external_rating WHERE media_id = ? AND provider = ?`).get(mediaId, provider) ?? null;
  db.prepare(`DELETE FROM external_rating WHERE media_id = ? AND provider = ?`).run(mediaId, provider);
  return { before };
}

/** Audience scores for one title (all providers, test data included and labelled). */
export function audienceFor(mediaId: number, db: DB = getDb()): AudienceScore[] {
  return audienceScores(db, { includeTest: true }).filter((s) => s.mediaId === mediaId);
}
