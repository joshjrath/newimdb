import { ProviderError } from "../http";
import { blankHit, politeJson, type Adapter, type CatalogKind } from "./core";
import { FIXTURES } from "./fixtures";

const fx = (provider: string) => (kind: CatalogKind, q: string) =>
  FIXTURES.filter((f) => f.provider === provider && f.kind === kind && (!q || f.title.toLowerCase().includes(q.toLowerCase()) || q.length < 2));
const year = (s: unknown) => (typeof s === "number" ? s : Number(/^(\d{4})/.exec(String(s ?? ""))?.[1]) || null);
const strip = (s: unknown) => (typeof s === "string" ? s.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim().slice(0, 4000) : null);

/** Open Library (books). No key. https://openlibrary.org/developers/api */
export const openLibrary: Adapter = {
  name: "openlibrary",
  kinds: ["book"],
  attribution: { name: "Open Library", url: "https://openlibrary.org" },
  missingConfig: () => null,
  async search(kind, q) {
    const r = await politeJson<{ docs: { key: string; title: string; subtitle?: string; first_publish_year?: number; cover_i?: number; author_name?: string[]; number_of_pages_median?: number; subject?: string[] }[] }>(
      "openlibrary",
      `https://openlibrary.org/search.json?q=${encodeURIComponent(q)}&limit=12&fields=key,title,subtitle,first_publish_year,cover_i,author_name,number_of_pages_median,subject`,
      {},
      { minGapMs: 1000 },
    );
    return r.docs.map((d) =>
      blankHit({
        provider: "openlibrary", providerId: d.key.replace("/works/", ""), kind, title: d.title, subtitle: d.subtitle ?? null, year: d.first_publish_year ?? null,
        posterUrl: d.cover_i ? `https://covers.openlibrary.org/b/id/${d.cover_i}-L.jpg` : null,
        creators: (d.author_name ?? []).slice(0, 4).map((name) => ({ name, role: "author" })), pageCount: d.number_of_pages_median ?? null,
        genres: (d.subject ?? []).slice(0, 5), externalUrl: `https://openlibrary.org${d.key}`,
      }),
    );
  },
  fixtures: fx("openlibrary"),
};

/** AniList (manga). No key. https://anilist.gitbook.io/anilist-apiv2-docs */
export const anilistManga: Adapter = {
  name: "anilist",
  kinds: ["manga"],
  attribution: { name: "AniList", url: "https://anilist.co" },
  missingConfig: () => null,
  async search(kind, q) {
    const query = `query ($q: String) { Page(perPage: 12) { media(search: $q, type: MANGA) { id title { romaji english } startDate { year } coverImage { large } chapters volumes status genres description(asHtml: false) staff(perPage: 3) { edges { role node { name { full } } } } siteUrl } } }`;
    const r = await politeJson<{ data: { Page: { media: { id: number; title: { romaji: string; english: string | null }; startDate: { year: number | null }; coverImage: { large: string | null }; chapters: number | null; volumes: number | null; status: string | null; genres: string[]; description: string | null; staff: { edges: { role: string; node: { name: { full: string } } }[] }; siteUrl: string }[] } } }>(
      "anilist",
      "https://graphql.anilist.co",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ query, variables: { q } }) },
      { minGapMs: 700 },
    );
    const STATUS: Record<string, string> = { RELEASING: "ongoing", FINISHED: "finished", HIATUS: "hiatus", CANCELLED: "cancelled", NOT_YET_RELEASED: "announced" };
    return r.data.Page.media.map((m) =>
      blankHit({
        provider: "anilist", providerId: String(m.id), kind, title: m.title.english || m.title.romaji, subtitle: m.title.english ? m.title.romaji : null, year: m.startDate.year,
        posterUrl: m.coverImage.large, creators: m.staff.edges.map((e) => ({ name: e.node.name.full, role: e.role.toLowerCase().includes("art") ? "artist" : "author" })),
        overview: strip(m.description), genres: m.genres, totalChapters: m.chapters, totalVolumes: m.volumes, publicationStatus: m.status ? (STATUS[m.status] ?? null) : null, externalUrl: m.siteUrl,
      }),
    );
  },
  fixtures: fx("anilist"),
};

/**
 * IGDB (games). Needs a Twitch client id + secret (IGDB_CLIENT_ID, IGDB_CLIENT_SECRET); without
 * them the adapter reports "needs a key" rather than guessing. https://api-docs.igdb.com
 */
let igdbToken: { value: string; until: number } | null = null;
async function igdbAuth(): Promise<string> {
  if (igdbToken && igdbToken.until > Date.now() + 60_000) return igdbToken.value;
  const r = await politeJson<{ access_token: string; expires_in: number }>(
    "igdb",
    `https://id.twitch.tv/oauth2/token?client_id=${encodeURIComponent(process.env.IGDB_CLIENT_ID!)}&client_secret=${encodeURIComponent(process.env.IGDB_CLIENT_SECRET!)}&grant_type=client_credentials`,
    { method: "POST" },
    { retries: 0 },
  );
  igdbToken = { value: r.access_token, until: Date.now() + r.expires_in * 1000 };
  return r.access_token;
}
export const igdb: Adapter = {
  name: "igdb",
  kinds: ["game"],
  attribution: { name: "IGDB", url: "https://www.igdb.com" },
  missingConfig: () => (process.env.IGDB_CLIENT_ID && process.env.IGDB_CLIENT_SECRET ? null : "Add IGDB_CLIENT_ID and IGDB_CLIENT_SECRET (a free Twitch developer app) to search games."),
  async search(kind, q) {
    const token = await igdbAuth();
    const body = `search "${q.replace(/"/g, "")}"; fields name, first_release_date, cover.image_id, summary, genres.name, platforms.abbreviation, involved_companies.company.name, involved_companies.developer, game_modes.slug, url; limit 12;`;
    const r = await politeJson<{ id: number; name: string; first_release_date?: number; cover?: { image_id: string }; summary?: string; genres?: { name: string }[]; platforms?: { abbreviation?: string }[]; involved_companies?: { company: { name: string }; developer: boolean }[]; url?: string }[]>(
      "igdb",
      "https://api.igdb.com/v4/games",
      { method: "POST", headers: { "Client-ID": process.env.IGDB_CLIENT_ID!, Authorization: `Bearer ${token}`, "Content-Type": "text/plain" }, body },
      { minGapMs: 300 },
    );
    return r.map((g) =>
      blankHit({
        provider: "igdb", providerId: String(g.id), kind, title: g.name, year: g.first_release_date ? new Date(g.first_release_date * 1000).getUTCFullYear() : null,
        posterUrl: g.cover ? `https://images.igdb.com/igdb/image/upload/t_cover_big/${g.cover.image_id}.jpg` : null, overview: g.summary ?? null,
        genres: (g.genres ?? []).map((x) => x.name), platforms: (g.platforms ?? []).flatMap((p) => (p.abbreviation ? [p.abbreviation] : [])),
        creators: (g.involved_companies ?? []).slice(0, 3).map((c) => ({ name: c.company.name, role: c.developer ? "developer" : "publisher" })), externalUrl: g.url ?? null,
      }),
    );
  },
  fixtures: fx("igdb"),
};

/** Comic Vine (comics). Needs COMICVINE_API_KEY. https://comicvine.gamespot.com/api */
export const comicVine: Adapter = {
  name: "comicvine",
  kinds: ["comic"],
  attribution: { name: "Comic Vine", url: "https://comicvine.gamespot.com" },
  missingConfig: () => (process.env.COMICVINE_API_KEY ? null : "Add COMICVINE_API_KEY to search comics."),
  async search(kind, q) {
    const r = await politeJson<{ status_code: number; error: string; results: { id: number; name: string; start_year: string | null; image?: { medium_url?: string }; publisher?: { name: string } | null; count_of_issues?: number; deck?: string | null; site_detail_url?: string }[] }>(
      "comicvine",
      `https://comicvine.gamespot.com/api/search/?api_key=${encodeURIComponent(process.env.COMICVINE_API_KEY!)}&format=json&resources=volume&limit=12&query=${encodeURIComponent(q)}`,
      {},
      { minGapMs: 1100 },
    );
    if (r.status_code !== 1) throw new ProviderError("comicvine", r.error || "request refused", r.status_code === 100 ? 401 : undefined);
    return r.results.map((v) =>
      blankHit({
        provider: "comicvine", providerId: String(v.id), kind, title: v.name, year: year(v.start_year), posterUrl: v.image?.medium_url ?? null,
        creators: v.publisher ? [{ name: v.publisher.name, role: "publisher" }] : [], overview: strip(v.deck), externalUrl: v.site_detail_url ?? null,
        subtitle: v.count_of_issues ? `${v.count_of_issues} issues` : null,
      }),
    );
  },
  fixtures: fx("comicvine"),
};

export const ADAPTERS: Adapter[] = [igdb, openLibrary, anilistManga, comicVine];
export const adaptersFor = (kind: CatalogKind) => ADAPTERS.filter((a) => a.kinds.includes(kind));
