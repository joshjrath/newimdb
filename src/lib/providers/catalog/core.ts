import { getDb, nowIso } from "../../db";
import { fetchJson, ProviderError } from "../http";

/**
 * Catalogue adapters for games, books, manga and comics share this core:
 *  - a persistent cache (provider_cache) so the same search isn't repeated;
 *  - a per-provider rate limit (minimum gap between requests) and the shared timeout;
 *  - one retry on a timeout or 5xx/429 with backoff;
 *  - a clear "unavailable" state instead of an exception reaching the page;
 *  - attribution for every result.
 *
 * Fixtures are NEVER shown as live data: results from fixtures carry `origin: "fixture"` and
 * the UI labels them "Sample data (not live)". Fixtures are only used when CATALOG_FIXTURES=1
 * (tests, screenshots, offline demos), never silently as a fallback.
 *
 * Only the search words you type are sent to a provider; nothing from your library is.
 */
export type CatalogKind = "game" | "book" | "manga" | "comic";
export interface CatalogHit {
  provider: string;
  providerId: string;
  kind: CatalogKind;
  title: string;
  subtitle: string | null;
  year: number | null;
  posterUrl: string | null;
  creators: { name: string; role: string }[];
  overview: string | null;
  genres: string[];
  platforms: string[];
  pageCount: number | null;
  totalChapters: number | null;
  totalVolumes: number | null;
  publicationStatus: string | null;
  externalUrl: string | null;
  origin: "live" | "cache" | "fixture";
}
export type Availability = { state: "ok" } | { state: "needs_key"; detail: string } | { state: "unreachable"; detail: string } | { state: "rate_limited"; detail: string };
export interface CatalogResult {
  provider: string;
  attribution: { name: string; url: string };
  status: Availability;
  hits: CatalogHit[];
  fetchedAt: string | null;
}

export const fixturesOn = () => process.env.CATALOG_FIXTURES === "1";

const lastCall = new Map<string, number>();
async function rateLimit(provider: string, minGapMs: number) {
  const wait = (lastCall.get(provider) ?? 0) + minGapMs - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastCall.set(provider, Date.now());
}

export function cacheGet<T>(key: string): { body: T; fetchedAt: string } | null {
  try {
    const r = getDb().prepare(`SELECT body, fetched_at FROM provider_cache WHERE key = ? AND expires_at > ?`).get(key, nowIso()) as { body: string; fetched_at: string } | undefined;
    return r ? { body: JSON.parse(r.body) as T, fetchedAt: r.fetched_at } : null;
  } catch {
    return null;
  }
}
export function cachePut(key: string, body: unknown, ttlHours: number) {
  try {
    const exp = new Date(Date.now() + ttlHours * 3_600_000).toISOString();
    getDb().prepare(`INSERT OR REPLACE INTO provider_cache (key, body, fetched_at, expires_at) VALUES (?,?,?,?)`).run(key, JSON.stringify(body), nowIso(), exp);
    // Keep the cache bounded.
    getDb().prepare(`DELETE FROM provider_cache WHERE expires_at < ?`).run(nowIso());
  } catch {}
}

export async function politeJson<T>(provider: string, url: string, init: RequestInit = {}, opts: { minGapMs?: number; retries?: number } = {}): Promise<T> {
  let attempt = 0;
  for (;;) {
    await rateLimit(provider, opts.minGapMs ?? 350);
    try {
      return await fetchJson<T>(provider, url, init);
    } catch (e) {
      const pe = e as ProviderError;
      const retryable = !pe.status || pe.status >= 500 || pe.status === 429;
      if (attempt >= (opts.retries ?? 1) || !retryable) throw e;
      attempt++;
      await new Promise((r) => setTimeout(r, 600 * attempt));
    }
  }
}

export function toAvailability(e: unknown): Availability {
  const pe = e as ProviderError;
  if (pe?.status === 429) return { state: "rate_limited", detail: "The provider asked us to slow down; try again in a minute." };
  if (pe?.status === 401 || pe?.status === 403) return { state: "needs_key", detail: "The provider refused the request (check the API key)." };
  return { state: "unreachable", detail: pe?.message ?? "The provider couldn't be reached." };
}

export interface Adapter {
  name: string;
  kinds: CatalogKind[];
  attribution: { name: string; url: string };
  /** Why it can't run, or null when configured. */
  missingConfig: () => string | null;
  search: (kind: CatalogKind, q: string) => Promise<Omit<CatalogHit, "origin">[]>;
  fixtures: (kind: CatalogKind, q: string) => Omit<CatalogHit, "origin">[];
}

export async function runSearch(a: Adapter, kind: CatalogKind, q: string): Promise<CatalogResult> {
  const base = { provider: a.name, attribution: a.attribution };
  if (fixturesOn()) return { ...base, status: { state: "ok" }, hits: a.fixtures(kind, q).map((h) => ({ ...h, origin: "fixture" })), fetchedAt: null };
  const missing = a.missingConfig();
  if (missing) return { ...base, status: { state: "needs_key", detail: missing }, hits: [], fetchedAt: null };
  const key = `catalog:${a.name}:${kind}:${q.toLowerCase()}`;
  const cached = cacheGet<Omit<CatalogHit, "origin">[]>(key);
  if (cached) return { ...base, status: { state: "ok" }, hits: cached.body.map((h) => ({ ...h, origin: "cache" })), fetchedAt: cached.fetchedAt };
  try {
    const hits = await a.search(kind, q);
    cachePut(key, hits, 24);
    return { ...base, status: { state: "ok" }, hits: hits.map((h) => ({ ...h, origin: "live" })), fetchedAt: nowIso() };
  } catch (e) {
    return { ...base, status: toAvailability(e), hits: [], fetchedAt: null };
  }
}

export const blankHit = (p: Partial<CatalogHit> & Pick<CatalogHit, "provider" | "providerId" | "kind" | "title">): Omit<CatalogHit, "origin"> => ({
  subtitle: null, year: null, posterUrl: null, creators: [], overview: null, genres: [], platforms: [], pageCount: null, totalChapters: null, totalVolumes: null, publicationStatus: null, externalUrl: null, ...p,
});
