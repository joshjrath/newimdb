import { Fragment } from "react";
import { NextUp, type NextUpTarget } from "@/components/s5/ux/NextUp";
import { captureTitle } from "@/lib/s4/track/capture";
import { AskBox } from "@/components/intel/assistant/AskBox";
import { TitleExtensions } from "@/components/s4/TitleExtensions";
import { redactSegmentsCounted } from "@/lib/spoiler/titlePanels";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { loadOwnerMedia, requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { ArtworkTheme } from "@/components/ui/ArtworkTheme";
import { QuickEdit } from "@/components/hub/QuickEdit";
import { posterSrc } from "@/lib/posterSrc";
import { Poster } from "@/components/Poster";
import { StatusPill } from "@/components/StatusPill";
import { EpisodesSection } from "@/components/EpisodesSection";
import { episodeViewOf, listArcs } from "@/lib/repo/arcs";
import { readNote } from "@/lib/anime/filler";
import { getDb } from "@/lib/db";
import { ShareDialog } from "@/components/ShareDialog";
import { RewatchLog } from "@/components/RewatchLog";
import { CatchUp } from "@/components/CatchUp";
import { catalogFor } from "@/lib/repo/catalog";
import { recapLine } from "@/lib/repo/recap";
import { episodeCode } from "@/lib/domain/progress";
import { listRewatches } from "@/lib/repo/rewatches";

import { SpoilerReveal, CopyLink } from "@/components/DetailClient";
import { mediaHref } from "@/lib/domain/links";
import { idFromSlug, paragraphs } from "@/lib/domain/text";
import { CATEGORY_LABEL, TYPE_TO_CATEGORY, type MediaDetail } from "@/lib/domain/types";
import { formatDate } from "@/lib/format";
import { EcoSections } from "@/components/eco/EcoSections";
import { isScreen, statusLabel } from "@/lib/domain/types";

type Params = Promise<{ category: string; slug: string }>;

export async function generateMetadata({ params }: { params: Params }) {
  const m = await loadOwnerMedia(idFromSlug((await params).slug));
  return { title: m?.title ?? "Watch" };
}

/** Third-party facts, kept apart from the owner's own rating and review. */
function aboutRows(m: MediaDetail): [string, string][] {
  const rows: [string, string | number | null | false][] = [
    ["Genres", m.genres.join(", ")],
    [`${m.thirdPartyRatingSource ?? "Public"} score`, m.thirdPartyRating != null && `${m.thirdPartyRating.toFixed(1)} / 10 (not my rating)`],
    ["IMDb", m.imdbId],
    ["TMDB", m.tmdbId],
    ["MyAnimeList", m.malId],
    ["TVmaze", m.tvmazeId],
    ["Source", m.review.source === "letterboxd" && "Imported from Letterboxd"],
    ["Details from", m.metadataSource !== "letterboxd" && m.metadataSource],
  ];
  return rows.filter((r): r is [string, string | number] => r[1] != null && r[1] !== false && r[1] !== "").map(([k, v]) => [k, String(v)]);
}

export default async function DetailPage({ params, searchParams }: { params: Params; searchParams: Promise<{ segment?: string }> }) {
  const { category, slug } = await params;
  await requireOwnerPage(`/watch/${category}/${slug}`);
  const m = await loadOwnerMedia(idFromSlug(slug));
  if (!m) notFound();
  const canonical = mediaHref(m);
  if (canonical !== `/watch/${category}/${slug}`) redirect(canonical);
  const r = m.review;
  // Spoiler shield: episode titles/overviews beyond your progress never reach the browser.
  const episodesRedacted = m.type === "tv" || m.type === "anime" ? redactSegmentsCounted(m.id, m.segments) : { segments: m.segments, hidden: 0 };
  const cat = TYPE_TO_CATEGORY[m.type];
  const about = aboutRows(m);
  // One tap from the title page: the next episode/chapter (in progress or planned titles only).
  let nextUp: NextUpTarget | null = null;
  if (r.status !== "completed" && r.status !== "dropped" && m.type !== "movie" && m.type !== "game") {
    try {
      const n = captureTitle(m.id).next;
      if (n?.action === "capture.nextEpisode" && n.args.episodeId) nextUp = { kind: "episode", mediaId: m.id, episodeId: Number(n.args.episodeId), label: n.label };
      else if (n?.action === "capture.nextUnit" && n.args.unitId) nextUp = { kind: "unit", mediaId: m.id, unitId: Number(n.args.unitId), label: n.label };
    } catch {
      nextUp = null;
    }
  }

  const body = r.body.trim() ? (
    <div className="review-body">
      {paragraphs(r.body).map((p, i) => (
        <p key={i}>{p}</p>
      ))}
    </div>
  ) : (
    <p className="hint">No written review yet. <Link href={`/studio/${m.id}`}>Write one</Link>.</p>
  );

  return (
    <Shell active={cat}>
      <Link className="crumb" href={`/watch/${cat}`}>← {CATEGORY_LABEL[cat]}</Link>
      <article className="stack hub" data-art>
        <ArtworkTheme url={m.backdropUrl ?? m.posterUrl} />
        {(m.backdropUrl ?? m.posterUrl) && (
          <div className="hub-backdrop" aria-hidden="true">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={posterSrc(m.backdropUrl ?? m.posterUrl)!} alt="" />
          </div>
        )}
        <div className="detail-hero">
          <Poster url={m.posterUrl} title={m.title} contain priority />
          <div className="detail-head">
            <div className="title-block">
              <h1>{m.title}</h1>
              <div className="detail-sub">
                {m.year && <span>{m.year}</span>}
                {m.originalTitle && <span lang="">{m.originalTitle}</span>}
                {m.runtimeMin && isScreen(m.type) ? <span>{m.runtimeMin} min{m.type !== "movie" ? " per episode" : ""}</span> : null}
                <StatusPill status={r.status} type={m.type} />
                {r.featured && <span>Featured</span>}
              </div>
              {r.ratingLabel && <span className="label-text">{r.ratingLabel}</span>}
              {nextUp && <NextUp target={nextUp} title={m.title} />}
              <AskBox context={{ kind: "title", mediaId: m.id }} compact />
              {m.imdb && (
                <a className="imdb-badge big" href={m.imdbId ? `https://www.imdb.com/title/${m.imdbId}/` : undefined} target="_blank" rel="noopener noreferrer" title={m.imdb.votes ? `${m.imdb.votes.toLocaleString("en-GB")} votes on IMDb` : "IMDb rating"}>
                  <b>IMDb</b> {m.imdb.rating.toFixed(1)}
                </a>
              )}
            </div>
            <QuickEdit id={m.id} type={m.type} version={m.version} initial={{ rating: r.rating, status: r.status, watchedOn: r.watchedOn, watchedIn: r.watchedIn }} />
            <div className="review-card">
              {r.spoiler && r.body.trim() ? <SpoilerReveal>{body}</SpoilerReveal> : body}
              {m.genreFilters.length > 0 && (
                <div className="watched-with">
                  <span className="label">Genres</span>
                  {m.genreFilters.map((g) => (
                    <Link key={g.id} className="chip" href={`/watch/${cat}?genre=${g.id}`}>{g.name}</Link>
                  ))}
                </div>
              )}
              {m.people.length > 0 && (
                <div className="watched-with">
                  <span className="label">{m.type === "game" ? "Played with" : isScreen(m.type) ? "Watched with" : "Shared with"}</span>
                  {m.people.map((p) => (
                    <Link key={p.id} className="chip" href={`/watch/${cat}?with=${p.id}`}>{p.name}</Link>
                  ))}
                </div>
              )}
              {(r.watchedOn || r.watchedIn || m.tags.length > 0) && (
                <div className="detail-sub">
                  {r.watchedOn && <span>{isScreen(m.type) ? "Watched" : "Finished"} {formatDate(r.watchedOn)}</span>}
                  {r.watchedIn && <span className={`where-badge ${r.watchedIn}`}>{r.watchedIn === "theater" ? "🎬 In a theater" : "📺 Streaming"}</span>}
                  {m.tags.length > 0 && (
                    <span className="chips">
                      {m.tags.map((t) => (
                        <Link key={t} className="chip" href={`/watch/${cat}?tag=${encodeURIComponent(t)}`}>{t}</Link>
                      ))}
                    </span>
                  )}
                </div>
              )}
              <div className="toolbar">
                <Link className="btn primary" href={`/studio/${m.id}`}>Edit</Link>
                <ShareDialog
                  data={{
                    title: m.title,
                    year: m.year,
                    type: m.type,
                    posterUrl: m.posterUrl,
                    backdropUrl: m.backdropUrl,
                    rating: r.rating,
                    ratingLabel: r.ratingLabel,
                    status: r.status,
                    body: r.body,
                    spoiler: r.spoiler,
                    imdb: m.imdb?.rating ?? null,
                    genres: m.genres,
                    watchedOn: r.watchedOn,
                    watchedIn: r.watchedIn,
                    people: m.people.map((p) => p.name),
                  }}
                />
                <CopyLink />
                {(() => {
                  const c = m.type === "anime" ? catalogFor({ anilistId: m.anilistId, malId: m.malId }) : null;
                  return c ? <Link className="btn" href={`/discover/anime/${c.anilistId}`}>✿ More like this</Link> : null;
                })()}
                <span className="private-note push-left">Only you can open this page</span>
              </div>
            </div>
          </div>
        </div>

        {m.type === "movie" && <RewatchLog mediaId={m.id} initial={listRewatches(m.id)} firstWatch={r.watchedOn} title={m.title} />}

        {(m.type === "tv" || m.type === "anime") && (() => {
          const line = recapLine(m.segments);
          return line.last && line.lastSeg ? <CatchUp mediaId={m.id} lastWatchedAt={line.last.watchedAt} lastCode={episodeCode(line.lastSeg, line.last)} /> : null;
        })()}

        {(m.type === "tv" || m.type === "anime") && (
          <EpisodesSection mediaId={m.id} type={m.type} title={m.title} version={m.version} initial={episodesRedacted.segments} hiddenEpisodes={episodesRedacted.hidden} initialSegment={Number((await searchParams).segment) || null} initialView={episodeViewOf(m.id)} initialArcs={listArcs(m.id)} fillerNote={m.type === "anime" ? readNote(getDb(), m.id) : null} withName={m.people.length ? m.people.map((p) => p.name).join(" & ") : null} watchDefault={m.watchDefault} />
        )}

        <EcoSections m={m} />

        <TitleExtensions mediaId={m.id} type={m.type} />

        {(m.overview || about.length > 0) && (
          <section className="panel meta-panel" aria-labelledby="meta-h">
            <h2 id="meta-h">About this {({ movie: "film", tv: "series", anime: "series", game: "game", book: "book", manga: "manga", comic: "series" } as const)[m.type]}</h2>
            {m.overview && <p>{m.overview}</p>}
            <dl>
              {about.map(([k, v]) => (
                <Fragment key={k}>
                  <dt>{k}</dt>
                  <dd>{v}</dd>
                </Fragment>
              ))}
            </dl>
          </section>
        )}
      </article>
    </Shell>
  );
}
