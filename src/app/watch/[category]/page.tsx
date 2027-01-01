import Link from "next/link";
import { notFound } from "next/navigation";
import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { LibraryCard } from "@/components/LibraryCard";
import { FilterSheet } from "@/components/FilterSheet";
import { SortMenu } from "@/components/SortMenu";
import { LiveSearch } from "@/components/LiveSearch";
import { MinImdb } from "@/components/MinImdb";
import { Suspense } from "react";
import { SelectableGrid } from "@/components/SelectableGrid";
import { listLists } from "@/lib/repo/lists";
import { countRewatches, rewatchDiary } from "@/lib/repo/rewatches";
import { RewatchDiary } from "@/components/RewatchDiary";
import { AnimeSeasons } from "@/components/anime/AnimeSeasons";
import { UpNext } from "@/components/UpNext";
import { RememberFilters } from "@/components/RememberFilters";
import { pageCount, Pager } from "@/components/Pager";
import { countMedia, gamePlatforms, listMedia, listShowSections, listWatching } from "@/lib/repo/media";
import { allTags } from "@/lib/repo/tags";
import { listPeople } from "@/lib/repo/people";
import { listGenres } from "@/lib/repo/genres";
import { getDb } from "@/lib/db";
import { parseListQuery } from "@/lib/listQuery";
import { markEmpty } from "@/lib/libraryFilters";
import { plural } from "@/lib/domain/text";
import { MEDIA_TYPES, CATEGORY_LABEL, CATEGORY_TO_TYPE, STATUS_LABEL, TYPE_TO_CATEGORY, WATCH_STATUSES, statusLabel, type Category, type MediaType, type WatchStatus } from "@/lib/domain/types";
import { listSavedFilters } from "@/lib/repo/eco/prefs";
import { SavedFilters } from "@/components/eco/library/SavedFilters";

type SP = Record<string, string | undefined>;
const CATEGORIES = Object.keys(CATEGORY_TO_TYPE) as Category[];
const MOVIE_STATUSES: WatchStatus[] = ["completed", "plan"];
/** 60 divides evenly into 1, 2, 3, 4, 5 and 6 columns, so every full page ends on a full row. */
const LIBRARY_PAGE_SIZE = 60;

const ALL_KINDS: MediaType[] = [...MEDIA_TYPES];
const READING: MediaType[] = ["book", "manga", "comic"];
const COMPLETION = [
  ["active", "In progress"],
  ["main_story", "Main story done"],
  ["full", "100% completed"],
  ["finished", "Finished"],
  ["abandoned", "Abandoned"],
  ["none", "Not started"],
] as const;
const READING_FILTERS = [
  ["in_progress", "In progress"],
  ["units", "Chapters / issues tracked"],
  ["no_units", "No units yet"],
] as const;
type Completion = (typeof COMPLETION)[number][0];
type ReadingFilter = (typeof READING_FILTERS)[number][0];
/** The in-progress status word when several kinds are mixed. */
const inProgressWord = (t: MediaType | undefined) => (t ? statusLabel(t, "watching") : "In progress");
const KIND_LABEL: Record<MediaType, string> = Object.fromEntries(Object.entries(TYPE_TO_CATEGORY).map(([t, c]) => [t, CATEGORY_LABEL[c]])) as Record<MediaType, string>;

export async function generateMetadata({ params }: { params: Promise<{ category: string }> }) {
  const c = (await params).category;
  return { title: c === "all" ? "All Media" : (CATEGORY_LABEL[c as Category] ?? "Library") };
}

export default async function LibraryPage({ params, searchParams }: { params: Promise<{ category: string }>; searchParams: Promise<SP> }) {
  const { category } = await params;
  await requireOwnerPage(`/watch/${category}`);
  // "All Media": every kind in one place, narrowed with the Movies / TV / Anime toggles.
  const isAll = category === "all";
  if (!isAll && !CATEGORIES.includes(category as Category)) notFound();
  const cat = (isAll ? "all" : category) as Category | "all";
  const sp = await searchParams;
  const kinds: MediaType[] = isAll ? (() => {
    const k = (sp.kinds ?? "").split(",").filter((x): x is MediaType => (ALL_KINDS as string[]).includes(x));
    return k.length ? k : ALL_KINDS;
  })() : [CATEGORY_TO_TYPE[cat as Category]];
  const type: MediaType | undefined = isAll ? (kinds.length === 1 ? kinds[0] : undefined) : CATEGORY_TO_TYPE[cat as Category];
  const onlyMovies = kinds.length === 1 && kinds[0] === "movie";
  const hasMovies = kinds.includes("movie");
  const showKinds = kinds.filter((k) => k !== "movie") as ("tv" | "anime")[];
  const isGame = type === "game";
  const isReading = type !== undefined && READING.includes(type);
  const completion = isGame && COMPLETION.some(([k]) => k === sp.completion) ? (sp.completion as Completion) : undefined;
  const platform = isGame && sp.platform ? sp.platform.slice(0, 60) : undefined;
  const reading = isReading && READING_FILTERS.some(([k]) => k === sp.reading) ? (sp.reading as ReadingFilter) : undefined;
  const query = { ...parseListQuery(sp, { pageSize: LIBRARY_PAGE_SIZE }), type, types: type ? undefined : kinds, completion, platform, reading };
  const { status, statuses, tag, q, featured, sort, page = 1, withPeople = [], alone, genre, watchedIn, minImdb } = query;
  // Status chips: tap several to see any of them.
  const picked: string[] = statuses ?? (status && status !== "none" ? [status] : []);
  const toggleStatus = (s: string) => (picked.includes(s) ? picked.filter((x) => x !== s) : [...picked, s]).join(",") || undefined;
  const { items, total, pageSize } = listMedia(query);
  const counts = countMedia();
  const tags = allTags(getDb(), type);
  const people = listPeople(getDb(), type).filter((p) => p.count > 0);
  // "Alone": watched with nobody marked (Plan to watch doesn't count).
  const aloneCount = (getDb()
    .prepare(`SELECT COUNT(*) n FROM media m LEFT JOIN review r ON r.media_id = m.id WHERE m.type IN (${kinds.map(() => "?").join(",")}) AND COALESCE(r.status, '') != 'plan' AND NOT EXISTS (SELECT 1 FROM media_person mp WHERE mp.media_id = m.id)`)
    .get(...kinds) as { n: number }).n;
  const genres = listGenres(getDb(), type).filter((g) => g.count > 0 || g.id === genre);
  const platforms = isGame
    ? gamePlatforms()
    : [];
  const kindFilters = (completion ? 1 : 0) + (platform ? 1 : 0) + (reading ? 1 : 0);
  const filtered = Boolean(picked.length || minImdb || tag || q || featured || withPeople.length || alone || genre || watchedIn || kindFilters);
  // The strips above the filters (airing, currently watching…) aren't results. Other filters hide
  // them, but the IMDb slider doesn't, so the slider never jumps away while you drag it.
  const hideStrips = Boolean(picked.length || tag || q || featured || withPeople.length || alone || genre || watchedIn || kindFilters);
  const watching = onlyMovies || hideStrips || page > 1 ? [] : listWatching(type).filter((m) => kinds.includes(m.type) && (m.type === "tv" || m.type === "anime")); // the strip shows episodes
  // Shows you'd finished that have a new season: a strip up top, and a badge on their cards.
  const sections = showKinds.reduce(
    (acc, k) => {
      const s = listShowSections(k);
      return { airing: [...acc.airing, ...s.airing], upcoming: [...acc.upcoming, ...s.upcoming], returning: [...acc.returning, ...s.returning] };
    },
    { airing: [], upcoming: [], returning: [] } as ReturnType<typeof listShowSections>,
  );
  const returningById = new Map(sections.returning.map((m) => [m.id, m.returning]));
  const label = isAll ? "All Media" : CATEGORY_LABEL[cat as Category];

  const href = (patch: SP) => {
    const next: SP = { ...sp, page: undefined, ...patch };
    const qs = markEmpty(new URLSearchParams(Object.entries(next).filter((e): e is [string, string] => Boolean(e[1])))).toString();
    return `/watch/${cat}${qs ? `?${qs}` : ""}`;
  };
  const sameTag = (t: string) => tag?.toLowerCase() === t.toLowerCase();

  const headerEl = (
    <header className="page-head">
      <div>
        <h1>{label}</h1>
        <p className="sub">{plural(kinds.reduce((a, k) => a + counts[k], 0), "entry", "entries")} · private</p>
      </div>
      <nav className="seg" aria-label="Category">
        {CATEGORIES.map((c) => (
          <Link key={c} className={`cat-${c}`} href={`/watch/${c}`} aria-current={c === cat ? "page" : undefined}>
            {CATEGORY_LABEL[c]}
            <span className="n">{counts[CATEGORY_TO_TYPE[c]]}</span>
          </Link>
        ))}
        <Link className="cat-all" href="/watch/all" aria-current={isAll ? "page" : undefined}>
          All Media
          <span className="n">{counts.total}</span>
        </Link>
      </nav>
    </header>
  );
  // Movies: your library (each film once), or your rewatches, listed separately.
  const rewatchCount = cat === "movies" ? countRewatches("movie") : 0;
  const viewSwitch = cat === "movies" ? (
    <nav className="view-switch" aria-label="Movies view">
      <Link href="/watch/movies" aria-current={sp.view !== "rewatches" ? "page" : undefined}>Library <span className="n">{counts.movie}</span></Link>
      <Link href="/watch/movies?view=rewatches" aria-current={sp.view === "rewatches" ? "page" : undefined}>↻ Rewatches <span className="n">{rewatchCount}</span></Link>
    </nav>
  ) : cat === "anime" ? (
    <nav className="view-switch" aria-label="Anime view">
      <Link href="/watch/anime" aria-current={sp.view !== "seasons" ? "page" : undefined}>Library <span className="n">{counts.anime}</span></Link>
      <Link href="/watch/anime?view=seasons" aria-current={sp.view === "seasons" ? "page" : undefined}>✿ Seasons</Link>
    </nav>
  ) : null;
  if (cat === "anime" && sp.view === "seasons")
    return (
      <Shell active={cat}>
        {headerEl}
        {viewSwitch}
        <AnimeSeasons />
      </Shell>
    );
  if (cat === "movies" && sp.view === "rewatches")
    return (
      <Shell active={cat}>
        {headerEl}
        {viewSwitch}
        <RewatchDiary {...rewatchDiary("movie")} />
      </Shell>
    );

  return (
    <Shell active={cat}>
      <Suspense fallback={null}>
        <RememberFilters shelf={cat} />
      </Suspense>
      {headerEl}
      {viewSwitch}
      {isAll && (
        <div className="chips kind-chips" role="group" aria-label="Show">
          {ALL_KINDS.map((k) => {
            const on = kinds.includes(k);
            const next = on ? kinds.filter((x) => x !== k) : [...kinds, k];
            return (
              <Link key={k} className={`chip kind-${k}`} scroll={false} href={href({ kinds: next.length && next.length < ALL_KINDS.length ? next.join(",") : undefined })} aria-pressed={on} aria-current={on ? "true" : undefined}>
                <span className={`type-dot t-${k}`} /> {KIND_LABEL[k]} <span className="hint">{counts[k]}</span>
              </Link>
            );
          })}
        </div>
      )}

      <SavedFilters
        saved={listSavedFilters("library")}
        shelf={cat}
        current={new URLSearchParams(Object.entries(sp).filter((e): e is [string, string] => Boolean(e[1]))).toString()}
      />

      {!hideStrips && page === 1 && (
        <>
          {/* A show already in Watching doesn't need to be under New seasons too. */}
          <UpNext watching={watching} airing={sections.airing} returning={sections.returning.filter((m) => !watching.some((w) => w.id === m.id))} upcoming={sections.upcoming} />
        </>
      )}

      <div className="filters stack tight">
        <form className="toolbar" method="get" action={`/watch/${cat}`} role="search">
          {picked.length > 0 && <input type="hidden" name="status" value={picked.join(",")} />}
          {tag && <input type="hidden" name="tag" value={tag} />}
          {featured && <input type="hidden" name="featured" value="1" />}
          {(withPeople.length > 0 || alone) && <input type="hidden" name="with" value={alone ? "alone" : withPeople.join(",")} />}
          <label className="grow">
            <span className="visually-hidden">Search {label}</span>
            <Suspense fallback={<input className="input" type="search" name="q" defaultValue={q} placeholder={`Search ${label.toLowerCase()} and reviews`} />}>
              <LiveSearch placeholder={`Search ${label.toLowerCase()} and reviews`} label={`Search ${label}`} />
            </Suspense>
          </label>
          {genre && <input type="hidden" name="genre" value={genre} />}
          {minImdb && <input type="hidden" name="imdb" value={minImdb} />}
          {watchedIn && <input type="hidden" name="where" value={watchedIn} />}
          {completion && <input type="hidden" name="completion" value={completion} />}
          {platform && <input type="hidden" name="platform" value={platform} />}
          {reading && <input type="hidden" name="reading" value={reading} />}
          {isAll && sp.kinds && <input type="hidden" name="kinds" value={sp.kinds} />}
          {sort && <input type="hidden" name="sort" value={sort} />}
          {query.dir && <input type="hidden" name="dir" value={query.dir} />}
          <button className="btn" type="submit">Search</button>
          <Suspense fallback={null}>
            <SortMenu sort={sort ?? "recent"} dir={query.dir} exclude={onlyMovies ? ["progress"] : hasMovies ? [] : ["rewatches"]} />
          </Suspense>
        </form>

        <FilterSheet active={kindFilters + picked.length + (tag ? 1 : 0) + (featured ? 1 : 0) + (withPeople.length || alone ? 1 : 0) + (genre ? 1 : 0) + (minImdb ? 1 : 0) + (watchedIn ? 1 : 0)} total={total}>
        <div className="chips" aria-label="Filter by status">
          <Link className="chip" scroll={false} href={href({ status: undefined })} aria-current={!picked.length ? "true" : undefined}>All</Link>
          {(onlyMovies ? MOVIE_STATUSES : WATCH_STATUSES).map((s) => (
            <Link key={s} className="chip" scroll={false} href={href({ status: toggleStatus(s) })} aria-current={picked.includes(s) ? "true" : undefined}>
              {s === "watching" ? (type && !isGame && !isReading ? "Currently watching" : inProgressWord(type)) : type ? statusLabel(type, s) : STATUS_LABEL[s]}
            </Link>
          ))}
          <Link className="chip" scroll={false} href={href({ featured: featured ? undefined : "1" })} aria-current={featured ? "true" : undefined}>Featured</Link>
          {(!type || ["movie", "tv", "anime"].includes(type) || minImdb) && (
            <Suspense fallback={null}>
              <MinImdb value={minImdb ?? null} />
            </Suspense>
          )}
          {hasMovies &&
            (["theater", "streaming"] as const).map((w) => (
              <Link key={w} className="chip" scroll={false} href={href({ where: watchedIn === w ? undefined : w })} aria-current={watchedIn === w ? "true" : undefined}>
                {w === "theater" ? "🎬 In theaters" : "📺 Streaming"}
              </Link>
            ))}
        </div>
        {isGame && (
          <div className="chips kind-filter" aria-label="Filter games by completion">
            <span className="label">Completion</span>
            {COMPLETION.map(([k, l]) => (
              <Link key={k} className="chip" scroll={false} href={href({ completion: completion === k ? undefined : k })} aria-current={completion === k ? "true" : undefined}>{l}</Link>
            ))}
          </div>
        )}
        {isGame && platforms.length > 0 && (
          <div className="chips kind-filter" aria-label="Filter games by platform">
            <span className="label">Platform</span>
            {platforms.map((p) => (
              <Link key={p.name} className="chip" scroll={false} href={href({ platform: platform?.toLowerCase() === p.name.toLowerCase() ? undefined : p.name })} aria-current={platform?.toLowerCase() === p.name.toLowerCase() ? "true" : undefined}>
                {p.name} <span className="hint">{p.n}</span>
              </Link>
            ))}
          </div>
        )}
        {isReading && (
          <div className="chips kind-filter" aria-label="Filter by reading progress">
            <span className="label">Reading</span>
            {READING_FILTERS.map(([k, l]) => (
              <Link key={k} className="chip" scroll={false} href={href({ reading: reading === k ? undefined : k })} aria-current={reading === k ? "true" : undefined}>{l}</Link>
            ))}
          </div>
        )}
        {(genres.length > 0 || people.length > 0 || aloneCount > 0 || tags.length > 0) && (
          <details className="more-filters" open={Boolean(genre || withPeople.length || alone || tag) || undefined}>
            <summary>
              More filters
              <span className="hint">{[genres.length && "genre", (people.length || aloneCount) && "watched with", tags.length && "tags"].filter(Boolean).join(" · ")}</span>
            </summary>
        {genres.length > 0 && (
          <div className="chips with-chips" aria-label="Filter by genre">
            <span className="label" style={{ alignSelf: "center", marginRight: 2 }}>Genre</span>
            {genres.map((g) => (
              <Link key={g.id} className="chip" scroll={false} href={href({ genre: genre === g.id ? undefined : String(g.id) })} aria-current={genre === g.id ? "true" : undefined}>
                {g.name} <span className="hint">{g.count}</span>
              </Link>
            ))}
          </div>
        )}
        {(people.length > 0 || aloneCount > 0) && (
          <div className="chips with-chips" aria-label="Filter by who you shared it with">
            <span className="label" style={{ alignSelf: "center", marginRight: 2 }}>Shared with</span>
            {aloneCount > 0 && (
              <Link className="chip" scroll={false} href={href({ with: alone ? undefined : "alone" })} aria-current={alone ? "true" : undefined} title="Titles with nobody in Watched with">
                Alone <span className="hint">{aloneCount}</span>
              </Link>
            )}
            {people.map((p) => (
              <Link
                key={p.id}
                className="chip"
                scroll={false}
                // Tap several: only titles you watched with all of them.
                // Picking a person leaves "Alone".
                href={href({ with: (alone ? [p.id] : withPeople.includes(p.id) ? withPeople.filter((x) => x !== p.id) : [...withPeople, p.id]).join(",") || undefined })}
                aria-current={withPeople.includes(p.id) ? "true" : undefined}
              >
                {p.name} <span className="hint">{p.count}</span>
              </Link>
            ))}
          </div>
        )}
        {tags.length > 0 && (
          <div className="chips" aria-label="Filter by tag">
            {tags.map((t) => (
              <Link key={t.name} className="chip" scroll={false} href={href({ tag: sameTag(t.name) ? undefined : t.name })} aria-current={sameTag(t.name) ? "true" : undefined}>
                {t.name}
              </Link>
            ))}
          </div>
        )}
          </details>
        )}
        </FilterSheet>
      </div>

      <div className="count-line active-filters" aria-live="polite">
        <span>{filtered ? `${plural(total, "match", "matches")}` : plural(total, "entry", "entries")}</span>
        {filtered && (
          <ul className="filter-pills" aria-label="Active filters">
            {q && <li><Link scroll={false} href={href({ q: undefined })} aria-label={`Remove search ${q}`}>“{q}” <span aria-hidden="true">×</span></Link></li>}
            {picked.map((s) => (
              <li key={s}><Link scroll={false} href={href({ status: toggleStatus(s) })} aria-label={`Remove ${type ? statusLabel(type, s as WatchStatus) : (STATUS_LABEL[s as WatchStatus] ?? s)}`}>{type ? statusLabel(type, s as WatchStatus) : (STATUS_LABEL[s as WatchStatus] ?? s)} <span aria-hidden="true">×</span></Link></li>
            ))}
            {featured && <li><Link scroll={false} href={href({ featured: undefined })}>Featured <span aria-hidden="true">×</span></Link></li>}
            {genre && <li><Link scroll={false} href={href({ genre: undefined })}>{genres.find((g) => g.id === genre)?.name ?? "Genre"} <span aria-hidden="true">×</span></Link></li>}
            {alone && <li><Link scroll={false} href={href({ with: undefined })}>Alone <span aria-hidden="true">×</span></Link></li>}
            {withPeople.map((id) => (
              <li key={id}><Link scroll={false} href={href({ with: withPeople.filter((x) => x !== id).join(",") || undefined })}>With {people.find((p) => p.id === id)?.name ?? "someone"} <span aria-hidden="true">×</span></Link></li>
            ))}
            {tag && <li><Link scroll={false} href={href({ tag: undefined })}>#{tag} <span aria-hidden="true">×</span></Link></li>}
            {minImdb && <li><Link scroll={false} href={href({ imdb: undefined })}>IMDb ≥ {minImdb} <span aria-hidden="true">×</span></Link></li>}
            {completion && <li><Link scroll={false} href={href({ completion: undefined })}>{COMPLETION.find(([k]) => k === completion)?.[1]} <span aria-hidden="true">×</span></Link></li>}
            {platform && <li><Link scroll={false} href={href({ platform: undefined })}>{platform} <span aria-hidden="true">×</span></Link></li>}
            {reading && <li><Link scroll={false} href={href({ reading: undefined })}>{READING_FILTERS.find(([k]) => k === reading)?.[1]} <span aria-hidden="true">×</span></Link></li>}
            {watchedIn && <li><Link scroll={false} href={href({ where: undefined })}>{watchedIn === "theater" ? "In theaters" : "Streaming"} <span aria-hidden="true">×</span></Link></li>}
            <li className="clear"><Link href={`/watch/${cat}?filters=none`}>Clear all</Link></li>
          </ul>
        )}
      </div>

      {items.length ? (
        <SelectableGrid
          movies={hasMovies}
          pageIds={items.map((m) => m.id)}
          people={listPeople().map(({ id, name }) => ({ id, name }))}
          genres={listGenres().map(({ id, name }) => ({ id, name }))}
          lists={listLists().map(({ id, name }) => ({ id, name }))}
          statuses={(onlyMovies ? MOVIE_STATUSES : WATCH_STATUSES).map((s) => ({ key: s, label: type ? statusLabel(type, s) : STATUS_LABEL[s] }))}
        >
          {items.map((m) => (
            <div key={m.id} data-select-id={m.id} className="select-cell">
              <LibraryCard m={m} returning={returningById.get(m.id)} showType={isAll} />
            </div>
          ))}
        </SelectableGrid>
      ) : (
        <div className="empty-state">
          <h2>{filtered ? "Nothing matches these filters" : `No ${label.toLowerCase()} yet`}</h2>
          <p>{filtered ? "Try another filter, or clear them." : "Add your first one in Studio, or import from Letterboxd."}</p>
          <Link className="btn primary" href={`/studio/new${type ? `?type=${type}` : ""}`}>Add {type === "movie" ? "a movie" : type === "tv" ? "a show" : type === "anime" ? "an anime" : type === "game" ? "a game" : type === "book" ? "a book" : type === "manga" ? "a manga" : type === "comic" ? "a comic" : "a title"}</Link>
        </div>
      )}

      <Pager page={page} pages={pageCount(total, pageSize)} href={(p) => href({ page: String(p) })} />
    </Shell>
  );
}
