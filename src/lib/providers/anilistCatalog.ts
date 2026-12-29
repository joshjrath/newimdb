import { ProviderError } from "./http";
import { fetchJson } from "./http";
import { htmlToTextOrNull } from "../domain/text";

/** AniList, read for the local anime catalogue (Discover). About 30 requests a minute. */

const ANILIST = "https://graphql.anilist.co";

export interface CatalogTag {
  name: string;
  /** 0–100: how central the tag is to this title, by AniList's voters. */
  rank: number;
  spoiler: boolean;
  category: string | null;
}
export interface CatalogRelation {
  type: string;
  id: number;
  format: string | null;
}
export interface CatalogEntry {
  anilistId: number;
  malId: number | null;
  title: string;
  romaji: string | null;
  native: string | null;
  format: string | null;
  status: string | null;
  season: string | null;
  year: number | null;
  episodes: number | null;
  duration: number | null;
  source: string | null;
  score: number | null;
  popularity: number;
  genres: string[];
  tags: CatalogTag[];
  studios: string[];
  relations: CatalogRelation[];
  /** Fans' "if you liked this": AniList id and how many people agreed. */
  recs: { id: number; votes: number }[];
  cover: string | null;
  banner: string | null;
  color: string | null;
  description: string | null;
  adult: boolean;
}

const FIELDS = `id idMal title { romaji english native } format status season seasonYear startDate { year } episodes duration source
  averageScore popularity genres isAdult description(asHtml: false) bannerImage coverImage { extraLarge large color }
  tags { name rank isGeneralSpoiler isMediaSpoiler category }
  studios(isMain: true) { nodes { name } }
  relations { edges { relationType node { id type format } } }
  recommendations(perPage: 10, sort: RATING_DESC) { nodes { rating mediaRecommendation { id type } } }`;

interface Raw {
  id: number;
  idMal: number | null;
  title: { romaji: string | null; english: string | null; native: string | null };
  format: string | null;
  status: string | null;
  season: string | null;
  seasonYear: number | null;
  startDate: { year: number | null } | null;
  episodes: number | null;
  duration: number | null;
  source: string | null;
  averageScore: number | null;
  popularity: number | null;
  genres: string[] | null;
  isAdult: boolean | null;
  description: string | null;
  bannerImage: string | null;
  coverImage: { extraLarge: string | null; large: string | null; color: string | null } | null;
  tags: { name: string; rank: number; isGeneralSpoiler: boolean; isMediaSpoiler: boolean; category: string | null }[] | null;
  studios: { nodes: { name: string }[] } | null;
  relations: { edges: { relationType: string; node: { id: number; type: string; format: string | null } }[] } | null;
  recommendations: { nodes: { rating: number | null; mediaRecommendation: { id: number; type: string } | null }[] } | null;
}

export function mapCatalog(m: Raw): CatalogEntry {
  return {
    anilistId: m.id,
    malId: m.idMal,
    title: m.title.english || m.title.romaji || m.title.native || `#${m.id}`,
    romaji: m.title.romaji,
    native: m.title.native,
    format: m.format,
    status: m.status,
    season: m.season,
    year: m.seasonYear ?? m.startDate?.year ?? null,
    episodes: m.episodes,
    duration: m.duration,
    source: m.source,
    score: m.averageScore,
    popularity: m.popularity ?? 0,
    genres: m.genres ?? [],
    tags: (m.tags ?? []).map((t) => ({ name: t.name, rank: t.rank, spoiler: t.isGeneralSpoiler || t.isMediaSpoiler, category: t.category })),
    studios: (m.studios?.nodes ?? []).map((s) => s.name),
    relations: (m.relations?.edges ?? []).filter((e) => e.node.type === "ANIME").map((e) => ({ type: e.relationType, id: e.node.id, format: e.node.format })),
    recs: (m.recommendations?.nodes ?? []).filter((n) => n.mediaRecommendation?.type === "ANIME" && (n.rating ?? 0) > 0).map((n) => ({ id: n.mediaRecommendation!.id, votes: n.rating ?? 0 })),
    cover: m.coverImage?.extraLarge ?? m.coverImage?.large ?? null,
    banner: m.bannerImage,
    color: m.coverImage?.color ?? null,
    description: htmlToTextOrNull(m.description),
    adult: Boolean(m.isAdult),
  };
}

async function gql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
  const r = await fetchJson<{ data: T; errors?: { message: string; status?: number }[] }>("anilist", ANILIST, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  if (r.errors?.length) throw new ProviderError("anilist", r.errors[0].message);
  return r.data;
}

/** One page of anime, most popular first (25 a page keeps the query under AniList's size limit). */
export async function catalogPage(page: number): Promise<{ entries: CatalogEntry[]; hasNext: boolean }> {
  const r = await gql<{ Page: { pageInfo: { hasNextPage: boolean }; media: Raw[] } }>(
    `query ($page: Int) { Page(page: $page, perPage: 25) { pageInfo { hasNextPage } media(type: ANIME, sort: POPULARITY_DESC, isAdult: false) { ${FIELDS} } } }`,
    { page },
  );
  return { entries: r.Page.media.map(mapCatalog), hasNext: r.Page.pageInfo.hasNextPage };
}

/** Specific titles (your library, or ones a page links to). */
export async function catalogByIds(ids: number[]): Promise<CatalogEntry[]> {
  const out: CatalogEntry[] = [];
  for (let i = 0; i < ids.length; i += 25) {
    const r = await gql<{ Page: { media: Raw[] } }>(`query ($ids: [Int]) { Page(perPage: 25) { media(id_in: $ids, type: ANIME) { ${FIELDS} } } }`, { ids: ids.slice(i, i + 25) });
    out.push(...r.Page.media.map(mapCatalog));
  }
  return out;
}

/** Titles by MyAnimeList id (library entries that only have one). */
export async function catalogByMalIds(ids: number[]): Promise<CatalogEntry[]> {
  const out: CatalogEntry[] = [];
  for (let i = 0; i < ids.length; i += 25) {
    const r = await gql<{ Page: { media: Raw[] } }>(`query ($ids: [Int]) { Page(perPage: 25) { media(idMal_in: $ids, type: ANIME) { ${FIELDS} } } }`, { ids: ids.slice(i, i + 25) });
    out.push(...r.Page.media.map(mapCatalog));
  }
  return out;
}
