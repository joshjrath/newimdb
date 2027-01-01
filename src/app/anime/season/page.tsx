import Link from "next/link";
import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { AnimeNav } from "@/components/s4/anime/AnimeNav";
import { currentSeason, seasonBrowse, SEASONS, SEASON_LABEL, type Season, type SeasonQuery } from "@/lib/s4/anime/season";
import { posterSrc } from "@/lib/posterSrc";

export const metadata = { title: "Seasonal anime" };
export const dynamic = "force-dynamic";

const FORMAT_LABEL: Record<string, string> = { TV: "TV", TV_SHORT: "TV short", MOVIE: "Movie", OVA: "OVA", ONA: "ONA", SPECIAL: "Special", MUSIC: "Music" };
const STATUS_LABEL: Record<string, string> = { FINISHED: "Finished", RELEASING: "Airing", NOT_YET_RELEASED: "Not yet aired", CANCELLED: "Cancelled", HIATUS: "On hiatus" };

export default async function SeasonPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireOwnerPage("/anime/season");
  const sp = await searchParams;
  const cur = currentSeason();
  const all = sp.year === "all";
  const q: SeasonQuery = {
    year: all ? undefined : Number(sp.year) || cur.year,
    season: all || sp.season === "all" ? undefined : ((SEASONS as readonly string[]).includes(sp.season ?? "") ? (sp.season as Season) : cur.season),
    studio: sp.studio || undefined,
    genre: sp.genre || undefined,
    format: sp.format || undefined,
    duration: (["short", "standard", "long"] as const).find((d) => d === sp.duration),
    status: sp.status || undefined,
    mine: (["only", "hide"] as const).find((m) => m === sp.mine),
    sort: (["popular", "score", "title"] as const).find((s) => s === sp.sort) ?? "popular",
    page: Number(sp.page) || 1,
  };
  const r = seasonBrowse(q);
  const keep = Object.fromEntries(Object.entries(sp).filter((e): e is [string, string] => Boolean(e[1]) && e[0] !== "page"));
  const href = (p: number) => `/anime/season?${new URLSearchParams({ ...keep, page: String(p) })}`;
  const heading = q.season && q.year ? `${SEASON_LABEL[q.season]} ${q.year}` : q.year ? String(q.year) : "All seasons";
  return (
    <Shell active="anime">
      <header className="page-head an-head">
        <div>
          <p className="eyebrow">Anime · Seasonal</p>
          <h1>{heading}</h1>
          <p className="sub">
            {r.empty ? "The anime catalogue hasn't been downloaded yet, so there's nothing to browse offline." : `${r.total} title${r.total === 1 ? "" : "s"} from the cached AniList catalogue${r.fetchedAt ? ` (updated ${r.fetchedAt.slice(0, 10)})` : ""}.`}
          </p>
        </div>
        <AnimeNav current="season" />
      </header>

      <form className="panel an-filters" method="get" aria-label="Filter the seasonal chart">
        <label>Year
          <select name="year" defaultValue={all ? "all" : String(q.year ?? "")}>
            <option value="all">Any year</option>
            {[...new Set([cur.year + 1, cur.year, ...r.options.years])].sort((a, b) => b - a).map((y) => <option key={y} value={y}>{y}</option>)}
          </select>
        </label>
        <label>Season
          <select name="season" defaultValue={q.season ?? "all"}>
            <option value="all">Any season</option>
            {SEASONS.map((s) => <option key={s} value={s}>{SEASON_LABEL[s]}</option>)}
          </select>
        </label>
        <label>Studio
          <select name="studio" defaultValue={q.studio ?? ""}>
            <option value="">Any studio</option>
            {r.options.studios.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </label>
        <label>Genre
          <select name="genre" defaultValue={q.genre ?? ""}>
            <option value="">Any genre</option>
            {r.options.genres.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </label>
        <label>Format
          <select name="format" defaultValue={q.format ?? ""}>
            <option value="">Any format</option>
            {r.options.formats.map((s) => <option key={s} value={s}>{FORMAT_LABEL[s] ?? s}</option>)}
          </select>
        </label>
        <label>Episode length
          <select name="duration" defaultValue={q.duration ?? ""}>
            <option value="">Any length</option>
            <option value="short">Short (≤15 min)</option>
            <option value="standard">Standard</option>
            <option value="long">Long (40+ min)</option>
          </select>
        </label>
        <label>Status
          <select name="status" defaultValue={q.status ?? ""}>
            <option value="">Any status</option>
            {r.options.statuses.map((s) => <option key={s} value={s}>{STATUS_LABEL[s] ?? s}</option>)}
          </select>
        </label>
        <label>Library
          <select name="mine" defaultValue={q.mine ?? ""}>
            <option value="">Everything</option>
            <option value="only">Only mine</option>
            <option value="hide">Not in my library</option>
          </select>
        </label>
        <label>Sort
          <select name="sort" defaultValue={q.sort}>
            <option value="popular">Popularity</option>
            <option value="score">AniList score</option>
            <option value="title">Title</option>
          </select>
        </label>
        <button className="btn primary" type="submit">Apply</button>
      </form>

      {r.cards.length ? (
        <ul className="an-grid" role="list">
          {r.cards.map((c) => (
            <li key={c.anilistId} className="an-scard">
              <span className="an-art">
                {posterSrc(c.cover) ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={posterSrc(c.cover)!} alt="" loading="lazy" decoding="async" />
                ) : (
                  <span className="an-art-fallback" aria-hidden="true">{c.title.slice(0, 2)}</span>
                )}
                {c.mine && <span className="an-badge mine">In library{c.mine.status ? ` · ${c.mine.status.replace("_", " ")}` : ""}</span>}
              </span>
              <span className="an-card-title">{c.mine ? <Link href={c.mine.href}>{c.title}</Link> : c.title}</span>
              <span className="an-card-line">
                {[FORMAT_LABEL[c.format ?? ""] ?? c.format, c.episodes ? `${c.episodes} ep` : null, c.duration ? `${c.duration} min` : null, STATUS_LABEL[c.status ?? ""] ?? c.status].filter(Boolean).join(" · ")}
              </span>
              <span className="an-card-line">{c.studios.join(", ")}{c.genres.length ? ` · ${c.genres.join(", ")}` : ""}</span>
              {c.dateNote && <span className="an-date d-unconfirmed">{c.dateNote}</span>}
              {c.score != null && <span className="an-card-line">AniList {c.score}%</span>}
            </li>
          ))}
        </ul>
      ) : (
        <p className="empty-state">{r.empty ? "Nothing to show until the catalogue has been downloaded (Studio → Settings → background jobs)." : "Nothing matches these filters. Try fewer."}</p>
      )}
      {r.total > r.pageSize && (
        <nav className="pager" aria-label="Pages">
          {r.page > 1 && <Link className="btn" href={href(r.page - 1)}>← Previous</Link>}
          <span>Page {r.page} of {Math.ceil(r.total / r.pageSize)}</span>
          {r.page * r.pageSize < r.total && <Link className="btn" href={href(r.page + 1)}>Next →</Link>}
        </nav>
      )}
    </Shell>
  );
}
