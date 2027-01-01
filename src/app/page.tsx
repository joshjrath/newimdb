import Link from "next/link";
import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { Poster } from "@/components/Poster";
import { ContinueCard } from "@/components/home/ContinueCard";
import { ArtworkTheme } from "@/components/ui/ArtworkTheme";
import { homeData, type HomeCard } from "@/lib/repo/home";
import { posterSrc } from "@/lib/posterSrc";
import { airLabel } from "@/components/AiringStrips";
import { Stars } from "@/components/Stars";
import { TYPE_LABEL } from "@/lib/domain/types";
import { ProgressTile, TimerStrip } from "@/components/home/OtherRows";

const VERB_WORD = { watch: "Continue", play: "Keep playing", read: "Keep reading" } as const;
const LAST_WORD = { watch: "Watching", play: "Playing", read: "Reading" } as const;

export const metadata = { title: "Home" };

function greeting(d = new Date()) {
  const h = d.getHours();
  return h < 5 ? "Late night" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}

function Row({ title, href, link, children, count }: { title: string; href?: string; link?: string; children: React.ReactNode; count?: number }) {
  return (
    <section className="home-row" aria-labelledby={`h-${title}`}>
      <header className="row-head">
        <h2 id={`h-${title}`}>
          {title}
          {count != null && <span className="row-count">{count}</span>}
        </h2>
        {href && (
          <Link className="row-link" href={href}>
            {link ?? "See all"} →
          </Link>
        )}
      </header>
      <div className="rail-scroll">{children}</div>
    </section>
  );
}

function Tile({ c, badge }: { c: HomeCard; badge?: React.ReactNode }) {
  return (
    <Link className="tile" href={c.href}>
      <Poster url={c.posterUrl} title={c.title} />
      <span className="tile-text">
        <b>{c.title}</b>
        <small>{c.line}</small>
        {badge}
      </span>
    </Link>
  );
}

/** Home: built entirely from your own library; a section only appears when it has something in it. */
export default async function HomePage() {
  await requireOwnerPage("/");
  const h = homeData();
  const hero = h.hero;
  const heroImg = hero ? posterSrc(hero.backdropUrl ?? hero.posterUrl) : null;
  return (
    <Shell active="home">
      <div className="home" data-art>
        {hero && <ArtworkTheme url={hero.backdropUrl ?? hero.posterUrl} />}
        <section className={`home-hero${heroImg ? " has-art" : ""}`} aria-label="Now">
          {heroImg && (
            // eslint-disable-next-line @next/next/no-img-element
            <img className="hero-bg" src={heroImg} alt="" aria-hidden="true" />
          )}
          <div className="hero-copy">
            <p className="eyebrow">{greeting()}</p>
            {hero ? (
              <>
                <h1 className="hero-title">
                  <Link href={hero.href}>{hero.title}</Link>
                </h1>
                <p className="hero-line">
                  {hero.verb ? (
                    <>
                      {LAST_WORD[hero.verb]} · {TYPE_LABEL[hero.type]} · {hero.line}
                    </>
                  ) : (
                    <>Last watched · {TYPE_LABEL[hero.type]}</>
                  )}
                </p>
                {hero.progress && hero.progress.total > 0 && (
                  <span className="hero-progress" role="progressbar" aria-label="Progress" aria-valuemin={0} aria-valuemax={hero.progress.total} aria-valuenow={hero.progress.watched}>
                    <span style={{ width: `${Math.min(100, Math.round((hero.progress.watched / hero.progress.total) * 100))}%` }} />
                  </span>
                )}
                <div className="hero-actions">
                  <Link className="btn primary" href={hero.href}>
                    {hero.verb ? VERB_WORD[hero.verb] : "Open"}
                  </Link>
                  <Link className="btn glass" href="/watch/all">
                    Your library
                  </Link>
                </div>
              </>
            ) : (
              <>
                <h1 className="hero-title">Everything you watch, play and read, in one place.</h1>
                <p className="hero-line">Add a film, show, game, book or comic, or import your Letterboxd or IMDb history to begin.</p>
                <div className="hero-actions">
                  <Link className="btn primary" href="/studio/new">Add a title</Link>
                  <Link className="btn glass" href="/studio/import">Import history</Link>
                </div>
              </>
            )}
          </div>
          {!h.empty && (
            <dl className="year-strip" aria-label={`${h.year.year} so far`}>
              <div><dt>Films in {h.year.year}</dt><dd>{h.year.movies}</dd></div>
              <div><dt>Episodes</dt><dd>{h.year.episodes.toLocaleString()}</dd></div>
              <div><dt>Screen hours (estimated)</dt><dd>{h.year.hours.toLocaleString()}</dd></div>
              {h.year.recordedHours > 0 && <div><dt>Hours logged</dt><dd>{h.year.recordedHours.toLocaleString()}</dd></div>}
              {h.year.theater > 0 && <div><dt>In cinemas</dt><dd>{h.year.theater}</dd></div>}
              {h.year.rewatches > 0 && <div><dt>Rewatches</dt><dd>{h.year.rewatches}</dd></div>}
              {h.year.games > 0 && <div><dt>Games finished</dt><dd>{h.year.games}</dd></div>}
              {h.year.books > 0 && <div><dt>Books finished</dt><dd>{h.year.books}</dd></div>}
              {h.year.chapters > 0 && <div><dt>Chapters &amp; issues</dt><dd>{h.year.chapters.toLocaleString()}</dd></div>}
              <div className="year-link"><Link href="/stats">Insights →</Link></div>
            </dl>
          )}
        </section>

        {h.timers.length > 0 && <TimerStrip timers={h.timers} />}

        {h.continueWatching.length > 0 && (
          <Row title="Continue watching" count={h.continueWatching.length} href="/watch/all?status=watching" link="All in progress">
            {h.continueWatching.map((c) => (
              <ContinueCard key={c.id} card={c} />
            ))}
          </Row>
        )}

        {h.continuePlaying.length > 0 && (
          <Row title="Continue playing" count={h.continuePlaying.length} href="/watch/games?status=watching" link="All games in progress">
            {h.continuePlaying.map((c) => (
              <ProgressTile key={c.id} c={c} />
            ))}
          </Row>
        )}

        {h.continueReading.length > 0 && (
          <Row title="Continue reading" count={h.continueReading.length} href="/watch/all?status=watching" link="Everything in progress">
            {h.continueReading.map((c) => (
              <ProgressTile key={c.id} c={c} />
            ))}
          </Row>
        )}

        {h.onAir.length > 0 && (
          <Row title="On air" href="/calendar" link="Calendar">
            {h.onAir.map((c) => (
              <Tile key={c.id} c={c} badge={c.date ? <em className="when">{airLabel(c.date)}</em> : null} />
            ))}
          </Row>
        )}

        {(h.comingUp.length > 0 || h.watchlist.length > 0) && (
          <Row title="Coming up" href="/calendar" link="Release calendar">
            {[...h.watchlist, ...h.comingUp]
              .sort((a, b) => (a.date ?? "9999").localeCompare(b.date ?? "9999"))
              .map((c) => (
                <Tile key={`${c.type}${c.id}`} c={c} badge={c.date ? <em className="when">{airLabel(c.date)}</em> : null} />
              ))}
          </Row>
        )}

        {h.onThisDay.length > 0 && (
          <Row title="On this day">
            {h.onThisDay.map((c) => (
              <Tile key={c.id} c={{ ...c, line: `${c.yearsAgo} year${c.yearsAgo === 1 ? "" : "s"} ago` }} badge={c.rating != null ? <Stars value={c.rating} /> : null} />
            ))}
          </Row>
        )}

        {h.picks.length > 0 && (
          <Row title="Picked for you" href="/recommended?for=screen" link="Discover">
            {h.picks.map((p) => (
              <Link key={p.key} className="tile pick" href="/recommended?for=screen">
                <Poster url={p.posterUrl} title={p.title} />
                <span className="tile-text">
                  <b>{p.title}</b>
                  <small>
                    {TYPE_LABEL[p.type]}
                    {p.year ? ` · ${p.year}` : ""}
                  </small>
                  <em className="match">{Math.round(p.match)}% match</em>
                </span>
              </Link>
            ))}
          </Row>
        )}

        {h.recent.length > 0 && (
          <Row title="Recent activity" href="/diary" link="Diary">
            {h.recent.map((c) => (
              <Tile key={c.id} c={c} badge={c.rating != null ? <Stars value={c.rating} /> : null} />
            ))}
          </Row>
        )}
      </div>
    </Shell>
  );
}
