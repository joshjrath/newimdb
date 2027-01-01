import { getDb } from "../../db";
import { audit } from "../audit";
import { createMedia } from "../media";
import { RepoError } from "../../errors";
import type { CatalogHit } from "../../providers/catalog/core";
import { setCreators, setDetail } from "./works";
import { addRange } from "./units";
import { now, one } from "./util";

/**
 * Add a catalogue result to your library as a plan (nothing personal is invented: no rating,
 * no dates, no progress). If the same provider id is already in your library, that title is
 * returned instead of a second copy. Sample (fixture) results can't be added as real entries.
 */
export function addFromCatalog(hit: CatalogHit, opts: { status?: "plan" | "watching" | "completed"; chapters?: boolean } = {}, db = getDb()) {
  if (hit.origin === "fixture" && process.env.CATALOG_FIXTURES !== "1") throw new RepoError("invalid", "Sample data can't be added to your library.");
  const providerKey = `${hit.provider}`;
  const existing = one<{ media_id: number }>(db, `SELECT media_id FROM media_external_id WHERE provider = ? AND external_id = ?`, providerKey, hit.providerId);
  if (existing) return { id: existing.media_id, created: false };
  const poster = hit.posterUrl && /^https:\/\//.test(hit.posterUrl) ? hit.posterUrl : null;
  const m = createMedia(
    {
      type: hit.kind,
      metadata: { title: hit.title.slice(0, 300), year: hit.year && hit.year >= 1870 && hit.year <= 2100 ? hit.year : null, overview: hit.overview?.slice(0, 5000) ?? null, posterUrl: poster, genres: hit.genres.slice(0, 20).map((g) => g.slice(0, 60)), metadataSource: hit.provider },
      review: { status: opts.status ?? "plan", visibility: "private" },
    },
    { source: "manual", sourceRef: `${hit.provider}:${hit.providerId}` },
    db,
  );
  db.transaction(() => {
    db.prepare(`INSERT OR IGNORE INTO media_external_id (media_id, provider, external_id, created_at) VALUES (?,?,?,?)`).run(m.id, providerKey, hit.providerId, now());
    setDetail(m.id, { subtitle: hit.subtitle, pageCount: hit.pageCount, totalChapters: hit.totalChapters, totalVolumes: hit.totalVolumes, publicationStatus: (hit.publicationStatus as never) ?? null }, db);
    if (hit.creators.length) setCreators(m.id, hit.creators, db);
    audit(db, "add_from_catalog", "media", m.id, { provider: hit.provider, id: hit.providerId });
  })();
  // Chapters/volumes from the provider's totals, so the grid is ready (marks start unread).
  if (opts.chapters !== false && hit.kind === "manga" && hit.totalChapters && hit.totalChapters <= 3000) addRange(m.id, "chapter", 1, hit.totalChapters, db);
  return { id: m.id, created: true, platforms: hit.platforms };
}
