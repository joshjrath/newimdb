import Link from "next/link";
import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { PERIODS, periodSummary, type PeriodKey } from "@/lib/repo/periods";
import { Poster } from "@/components/Poster";
import { Ring } from "@/components/Ring";
import { formatMinutes, getInsights, getStats, type TheaterVisit } from "@/lib/repo/stats";
import { ActivityCalendar, FavoriteEpisodes, Habits, PerfectRuns, VersusImdb } from "@/components/stats/Insights";
import { CinemaTimeline } from "@/components/stats/CinemaTimeline";
import { plural } from "@/lib/domain/text";
import { formatDate } from "@/lib/format";
import { TYPE_LABEL, type MediaType } from "@/lib/domain/types";
import { countRewatches } from "@/lib/repo/rewatches";
import { anticipationStats, listAnticipated } from "@/lib/repo/calendar";
import { isoDay } from "@/lib/domain/releases";
import { periodRange } from "@/lib/repo/periods";
import { kindInsights, ratingDistribution } from "@/lib/repo/eco/insights";
import { listGoals } from "@/lib/repo/eco/prefs";
import { KindInsights } from "@/components/eco/social/KindInsights";
import { GoalsPanel } from "@/components/eco/social/GoalsPanel";

export const metadata = { title: "Insights" };

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const monthLabel = (k: string) => `${MONTHS[Number(k.slice(5, 7)) - 1]} ${k.slice(0, 4)}`;
const DAY = 86_400_000;
const TYPES: { t: MediaType; label: string }[] = [
  { t: "movie", label: "Movies" },
  { t: "tv", label: "TV" },
  { t: "anime", label: "Anime" },
];
/** Rating → Specular's score colour (green high … purple low). */
const heat = (r: number) => (r >= 5 ? "var(--h-b5)" : r >= 4 ? "var(--h-b4)" : r >= 3.5 ? "var(--h-b35)" : r >= 3 ? "var(--h-b3)" : r >= 2.5 ? "var(--h-b25)" : r >= 2 ? "var(--h-b2)" : r >= 1.5 ? "var(--h-b15)" : "var(--h-b1)");

function theaterSummary(all: TheaterVisit[], today: string) {
  const visits = all.filter((v): v is TheaterVisit & { date: string } => Boolean(v.date)).sort((a, b) => a.date.localeCompare(b.date));
  if (!all.length) return null;
  if (!visits.length) return { total: all.length, thisYear: 0, averageGap: null, longestGap: null, busiest: null, sinceLast: null, years: [] as [string, number][] };
  const dates = visits.map((v) => Date.parse(v.date + "T12:00:00Z"));
  const gaps = dates.slice(1).map((d, i) => (d - dates[i]) / DAY);
  const byMonth = new Map<string, number>();
  const byYear = new Map<string, number>();
  for (const v of visits) {
    byMonth.set(v.date.slice(0, 7), (byMonth.get(v.date.slice(0, 7)) ?? 0) + 1);
    byYear.set(v.date.slice(0, 4), (byYear.get(v.date.slice(0, 4)) ?? 0) + 1);
  }
  return {
    total: visits.length,
    thisYear: byYear.get(today.slice(0, 4)) ?? 0,
    averageGap: gaps.length ? Math.round(gaps.reduce((a, b) => a + b, 0) / gaps.length) : null,
    longestGap: gaps.length ? Math.round(Math.max(...gaps)) : null,
    busiest: [...byMonth].sort((a, b) => b[1] - a[1])[0] ?? null,
    sinceLast: Math.round((Date.parse(today + "T12:00:00Z") - dates[dates.length - 1]) / DAY),
    years: [...byYear].sort((a, b) => b[0].localeCompare(a[0])),
  };
}

export default async function StatsPage({ searchParams }: { searchParams: Promise<{ period?: string }> }) {
  await requireOwnerPage("/stats");
  const wanted = (await searchParams).period;
  const periodKey = (PERIODS.find((p) => p.key === wanted)?.key ?? "90d") as PeriodKey;
  const period = periodSummary(periodKey);
  const today = isoDay(new Date());
  const s = getStats();
  const rewatches = countRewatches("movie");
  const insights = getInsights();
  const want = anticipationStats(today);
  const planned = listAnticipated(today).filter((a) => a.plannedIn === "theater" && (a.state === "upcoming" || a.state === "out") && a.releaseDate);
  const totalMinutes = s.minutesWatched.movie + s.minutesWatched.tv + s.minutesWatched.anime;
  const maxMonth = Math.max(60, ...s.months.map((m) => m.minutes));
  const gridStep = [1, 2, 5, 10, 20, 25, 50, 100].find((n) => (maxMonth / 60) / n <= 4) ?? 200;
  const gridLines = [1, 2, 3, 4].map((g) => g * gridStep).filter((h) => h * 60 <= maxMonth);
  const ratedTotal = s.ratingHistogram.reduce((a, r) => a + r.count, 0);
  const maxRating = Math.max(1, ...s.ratingHistogram.map((r) => r.count));
  const maxPerson = Math.max(1, ...s.people.map((p) => p.minutes));
  const maxGenre = Math.max(1, ...s.genres.map((g) => g.count));
  const leftTotal = s.timeLeft.reduce((a, t) => a + t.minutesLeft, 0);
  const maxLeft = Math.max(1, ...s.timeLeft.map((t) => t.minutesLeft));
  const theater = theaterSummary(s.theater, today);
  const undated = s.theater.filter((v) => !v.date);
  const nextTrip = planned.find((p) => p.state === "upcoming");
  const split = TYPES.map((x) => ({ ...x, min: s.minutesWatched[x.t] })).filter((x) => x.min > 0);
  const lastYear = s.months.slice(-12).reduce((a, m) => a + m.minutes, 0);
  const range = periodRange(periodKey, today);
  const formats = kindInsights(range.from, range.to);
  const sections = [
    ...(formats.length ? [["formats", "Formats"]] : []),
    ["goals", "Goals"],
    ["overview", "Screen time"],
    ["cinema", "Cinema"],
    ["rhythm", "Rhythm"],
    ["taste", "Taste"],
    ...(s.timeLeft.length || insights.perfectRuns.length || insights.bestSeasons.length || insights.favorites.length ? [["shows", "Shows"]] : []),
    ["company", "Company"],
  ];

  return (
    <Shell active="stats">
      <header className="page-head">
        <div>
          <h1>Insights</h1>
          <p className="sub">Everything you watch, play and read, in numbers and pictures. Only from your own records.</p>
        </div>
      </header>

      <section className="period" aria-labelledby="period-h">
        <div className="period-head">
          <h2 id="period-h">In {period.label}</h2>
          <nav className="seg" aria-label="Time range">
            {PERIODS.map((p) => (
              <Link key={p.key} href={`/stats?period=${p.key}`} scroll={false} aria-current={p.key === periodKey ? "page" : undefined}>
                {p.label}
              </Link>
            ))}
          </nav>
        </div>
        {period.titles === 0 ? (
          <p className="muted">Nothing logged in {period.label}. Pick a longer range.</p>
        ) : (
          <>
            <p className="period-sentence">
              Active on <b>{plural(period.activeDays, "day", "days")}</b>:{" "}
              {[
                period.movies && plural(period.movies, "film", "films") + (period.theater ? ` (${period.theater} in a cinema)` : ""),
                period.episodes && plural(period.episodes, "episode", "episodes"),
                period.rewatches && plural(period.rewatches, "rewatch", "rewatches"),
                period.chapters && plural(period.chapters, "chapter", "chapters"),
                period.issues && plural(period.issues, "issue", "issues"),
                period.gamesFinished && plural(period.gamesFinished, "game finished", "games finished"),
                period.booksFinished && plural(period.booksFinished, "book finished", "books finished"),
              ].filter(Boolean).join(", ")}.
              {period.estimatedMin > 0 && <> About <b>{formatMinutes(period.estimatedMin)}</b> of screen time, estimated from runtimes.</>}
              {period.recordedMin > 0 && <> <b>{formatMinutes(period.recordedMin)}</b> logged in sessions.</>}
              {period.topShow && <> Most of it was <Link href={period.topShow.href}>{period.topShow.title}</Link> ({plural(period.topShow.episodes, "episode", "episodes")}).</>}
              {period.busiestDay && period.busiestDay.episodes > 2 && <> Your biggest day was {formatDate(period.busiestDay.date)}, with {period.busiestDay.episodes} episodes.</>}
            </p>
            <dl className="period-kpis">
              <div><dt>Films</dt><dd>{period.movies}</dd></div>
              <div><dt>Episodes</dt><dd>{period.episodes.toLocaleString("en-GB")}</dd></div>
              <div><dt>Screen hours (estimated)</dt><dd>{Math.round(period.estimatedMin / 60).toLocaleString("en-GB")}</dd></div>
              {period.recordedMin > 0 && <div><dt>Hours logged</dt><dd>{Math.round(period.recordedMin / 60).toLocaleString("en-GB")}</dd></div>}
              <div><dt>Titles</dt><dd>{period.titles}</dd></div>
              {period.averageRating != null && <div><dt>Average rating</dt><dd>{period.averageRating.toFixed(2)}</dd></div>}
            </dl>
            {period.best.length > 0 && (
              <div className="period-best">
                <h3>Highest rated in {period.label}</h3>
                <ol>
                  {period.best.map((b) => (
                    <li key={b.id}>
                      <Link href={b.href}>
                        <Poster url={b.posterUrl} title={b.title} />
                        <span>{b.title}</span>
                        <small>★ {b.rating}</small>
                      </Link>
                    </li>
                  ))}
                </ol>
              </div>
            )}
          </>
        )}
        {periodKey !== "all" && period.undated > 0 && (
          <p className="hint">{plural(period.undated, "record has", "records have")} no date, so {period.undated === 1 ? "it isn't" : "they aren't"} placed in any range (they count in All time).</p>
        )}
      </section>

      <div className="st-page">
        <nav className="st-nav" aria-label="Sections">
          {sections.map(([id, label]) => (
            <a key={id} href={`#${id}`}>{label}</a>
          ))}
        </nav>

        <KindInsights data={formats} rangeLabel={range.label} ratings={ratingDistribution()} />
        <GoalsPanel initial={listGoals()} year={today.slice(0, 4)} month={today.slice(0, 7)} />

        {/* ── overview ─────────────────────────────────────────── */}
        <section id="overview" className="st-hero" aria-label="Totals">
          <div className="st-hero-main">
            <span className="st-kicker">Time watched</span>
            <b className="st-huge">{formatMinutes(totalMinutes)}</b>
            <span className="st-sub">
              ≈ {plural(Math.round(totalMinutes / 1440), "day", "days")} of your life · {formatMinutes(lastYear)} in the last 12 months
            </span>
            {split.length > 0 && (
              <>
                <div className="st-split" role="img" aria-label={split.map((p) => `${p.label} ${Math.round((p.min / totalMinutes) * 100)}%`).join(", ")}>
                  {split.map((p) => <span key={p.t} className={`t-${p.t}`} style={{ flexGrow: p.min }} title={`${p.label}: ${formatMinutes(p.min)}`} />)}
                </div>
                <ul className="st-legend">
                  {split.map((p) => (
                    <li key={p.t}>
                      <span className={`swatch t-${p.t}`} />
                      <b>{p.label}</b> {Math.round((p.min / totalMinutes) * 100)}%<small>{formatMinutes(p.min)}</small>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
          <div className="st-kpis">
            <div className="st-kpi k-movie">
              <span>Movies</span>
              <b>{s.moviesWatched.toLocaleString("en-GB")}</b>
              <small>
                {formatMinutes(s.minutesWatched.movie)}
                {rewatches > 0 && <> · <Link href="/watch/movies?view=rewatches">+{plural(rewatches, "rewatch", "rewatches")}</Link></>}
              </small>
            </div>
            <div className="st-kpi k-tv">
              <span>TV episodes</span>
              <b>{s.episodesWatched.tv.toLocaleString("en-GB")}</b>
              <small>{formatMinutes(s.minutesWatched.tv)} · {plural(s.counts.tv, "show", "shows")}</small>
            </div>
            <div className="st-kpi k-anime">
              <span>Anime episodes</span>
              <b>{s.episodesWatched.anime.toLocaleString("en-GB")}</b>
              <small>{formatMinutes(s.minutesWatched.anime)} · {plural(s.counts.anime, "series", "series")}</small>
            </div>
            <div className="st-kpi k-rating">
              <span>Average rating</span>
              <b>{s.averageRating != null ? `★ ${s.averageRating.toFixed(2)}` : "–"}</b>
              <small>{plural(ratedTotal, "rating", "ratings")}</small>
            </div>
          </div>
        </section>

        {/* ── cinema ───────────────────────────────────────────── */}
        <section id="cinema" className="st-section">
          <header className="st-head">
            <h2>At the cinema</h2>
            <p className="hint">Movies marked &quot;Theater&quot;, cinema rewatches, and the trips you&apos;ve planned on the <Link href="/calendar">release calendar</Link>.</p>
          </header>
          {!theater && !planned.length ? (
            <div className="panel"><p className="hint">No cinema trips yet. Mark a movie as watched in a theater on its page, or plan one from the <Link href="/calendar">release calendar</Link>.</p></div>
          ) : (
            <div className="panel cine-panel">
              <div className="cine-kpis">
                <div><b>{theater?.total ?? 0}</b><span>trips</span></div>
                <div><b>{theater?.thisYear ?? 0}</b><span>this year</span></div>
                <div><b>{theater?.averageGap != null ? `${theater.averageGap}d` : "–"}</b><span>between trips</span></div>
                <div><b>{theater?.longestGap != null ? `${theater.longestGap}d` : "–"}</b><span>longest gap</span></div>
                <div><b>{theater?.busiest ? theater.busiest[1] : "–"}</b><span>{theater?.busiest ? `busiest: ${monthLabel(theater.busiest[0])}` : "busiest month"}</span></div>
                <div><b>{theater?.sinceLast != null ? `${theater.sinceLast}d` : "–"}</b><span>since your last</span></div>
                <div className={nextTrip ? "next" : ""}>
                  <b>{nextTrip?.releaseDate ? `${Math.max(0, Math.round((Date.parse(nextTrip.releaseDate) - Date.parse(today)) / DAY))}d` : "–"}</b>
                  <span>{nextTrip ? `to ${nextTrip.title}` : "no trip planned"}</span>
                </div>
              </div>
              <CinemaTimeline
                today={today}
                visits={s.theater
                  .filter((v): v is TheaterVisit & { date: string } => Boolean(v.date))
                  .map((v, i) => ({ key: `${v.id}-${v.date}-${i}`, id: v.id, title: v.title, date: v.date, posterUrl: v.posterUrl, rating: v.rating, approximate: v.approximate, rewatch: Boolean(v.rewatch) }))}
                planned={planned.map((p) => ({ mediaId: p.mediaId, href: p.href, title: p.title, date: p.releaseDate!, posterUrl: p.posterUrl, people: p.people.map((x) => x.name) }))}
              />
              <div className="cine-foot">
                <span className="cine-key"><i className="k-seen" /> Seen</span>
                <span className="cine-key"><i className="k-re" /> Rewatch</span>
                <span className="cine-key"><i className="k-plan" /> Planned</span>
                {theater?.years.map(([y, n]) => <span key={y} className="cine-year"><b>{y}</b> {plural(n, "trip", "trips")}</span>)}
                {undated.length > 0 && <span className="hint">{plural(undated.length, "trip has", "trips have")} no date: add one on the movie&apos;s page.</span>}
              </div>
            </div>
          )}

          {want.total > 0 && (
            <div className="panel st-want">
              <Ring pct={want.hitRate} label="seen" />
              <div className="st-want-body">
                <h3>Movies you wanted to see</h3>
                <p className="hint">
                  Of the {plural(want.watched + want.out + want.skipped, "movie", "movies")} on your <Link href="/calendar?tab=watchlist">watchlist</Link> that are out, you&apos;ve seen {want.watched}
                  {want.upcoming ? `; ${want.upcoming} still to come` : ""}.
                </p>
                <div className="wl-nums">
                  <div><b>{want.watched}</b><span>seen</span></div>
                  <div><b>{want.out}</b><span>out, not seen</span></div>
                  <div><b>{want.theaterPlanned ? `${want.theaterKept}/${want.theaterPlanned}` : "–"}</b><span>cinema plans kept</span></div>
                  <div><b>{want.averageDaysAfter != null ? `${want.averageDaysAfter}d` : "–"}</b><span>avg. after release</span></div>
                  <div><b>{want.openingWeekend}</b><span>opening weekend</span></div>
                  <div><b>{want.skipped}</b><span>skipped</span></div>
                </div>
              </div>
            </div>
          )}
        </section>

        {/* ── rhythm ───────────────────────────────────────────── */}
        <section id="rhythm" className="st-section">
          <header className="st-head">
            <h2>Your rhythm</h2>
            <p className="hint">When you watch, and how much.</p>
          </header>
          <ActivityCalendar i={insights} />
          <div className="panel">
            <header>
              <h2>Hours per month</h2>
              <ul className="st-legend inline">
                {TYPES.map((x) => <li key={x.t}><span className={`swatch t-${x.t}`} />{x.label}</li>)}
              </ul>
            </header>
            <div className="mchart">
              <div className="mchart-grid" aria-hidden="true">
                {gridLines.map((h) => (
                  <span key={h} style={{ bottom: `${((h * 60) / maxMonth) * 100}%` }}><i>{h}h</i></span>
                ))}
              </div>
              <div className="mchart-bars" role="list">
                {s.months.map((m, k) => (
                  <div key={m.month} role="listitem" tabIndex={0} className={`mbar${k === s.months.length - 1 ? " now" : ""}${m.month.endsWith("-01") ? " jan" : ""}`} aria-label={`${monthLabel(m.month)}: ${formatMinutes(m.minutes)}, ${m.movies} movies, ${m.episodes} episodes`}>
                    <div className="mbar-col">
                      {TYPES.map((x) => (m.byType[x.t] > 0 ? <span key={x.t} className={`t-${x.t}`} style={{ height: `${(m.byType[x.t] / maxMonth) * 100}%` }} /> : null))}
                    </div>
                    <span className="mbar-x">{MONTHS[Number(m.month.slice(5, 7)) - 1].slice(0, 1)}{m.month.endsWith("-01") && <small>{m.month.slice(2, 4)}</small>}</span>
                    <span className="tip">
                      <b>{monthLabel(m.month)}</b>
                      {formatMinutes(m.minutes)}
                      <br />
                      {plural(m.movies, "movie", "movies")} · {plural(m.episodes, "episode", "episodes")}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
          <Habits i={insights} />
        </section>

        {/* ── taste ────────────────────────────────────────────── */}
        <section id="taste" className="st-section">
          <header className="st-head">
            <h2>Your taste</h2>
            <p className="hint">How you rate, and what you reach for.</p>
          </header>
          <div className="st-grid">
            <section className="panel span-7" aria-labelledby="ratings-h">
              <header><h2 id="ratings-h">Your ratings</h2><span className="hint">{plural(ratedTotal, "title", "titles")} rated</span></header>
              <div className="rhist" role="list">
                {s.ratingHistogram.map((r) => (
                  <div key={r.rating} className="rh" role="listitem" tabIndex={0} aria-label={`${r.rating} stars: ${r.count}`}>
                    <span className="rh-n">{r.count || ""}</span>
                    <div className="rh-col">{r.count > 0 && <span style={{ height: `${Math.max(3, (r.count / maxRating) * 100)}%`, background: heat(r.rating) }} />}</div>
                    <span className="rh-x">{`${Math.floor(r.rating) || ""}${r.rating % 1 ? "½" : ""}`}</span>
                  </div>
                ))}
              </div>
            </section>
            <section className="panel span-5" aria-labelledby="genre-stats-h">
              <header><h2 id="genre-stats-h">Top genres</h2></header>
              <ol className="glist">
                {s.genres.slice(0, 8).map((g, k) => (
                  <li key={g.name}>
                    <span className="glist-k">{k + 1}</span>
                    <span className="glist-name">{g.name}<small>{g.average != null ? `avg ★ ${g.average}` : "unrated"}</small></span>
                    <span className="glist-bar"><span style={{ width: `${(g.count / maxGenre) * 100}%` }} /></span>
                    <b>{g.count}</b>
                  </li>
                ))}
              </ol>
            </section>
          </div>
          <VersusImdb i={insights} />
          {s.topRated.length > 0 && (
            <section className="panel" aria-labelledby="top-h">
              <header><h2 id="top-h">Your highest rated</h2></header>
              <ol className="top-wall">
                {s.topRated.map((t, k) => (
                  <li key={t.id}>
                    <Link href={`/studio/${t.id}`}>
                      <span className="top-rank">{k + 1}</span>
                      <Poster url={t.posterUrl} title={t.title} />
                      <span className="top-t">{t.title}<small>{TYPE_LABEL[t.type]} · <span style={{ color: heat(t.rating) }}>★ {t.rating}</span></small></span>
                    </Link>
                  </li>
                ))}
              </ol>
            </section>
          )}
        </section>

        {/* ── shows ────────────────────────────────────────────── */}
        {sections.some(([id]) => id === "shows") && (
          <section id="shows" className="st-section">
            <header className="st-head">
              <h2>Shows &amp; anime</h2>
              <p className="hint">What&apos;s left, and the best bits.</p>
            </header>
            {s.timeLeft.length > 0 && (
              <section className="panel" aria-labelledby="left-h">
                <header>
                  <h2 id="left-h">Time left on shows you&apos;ve started</h2>
                  <span className="hint">{formatMinutes(leftTotal)} in all · aired episodes only</span>
                </header>
                <ul className="hbars">
                  {s.timeLeft.slice(0, 40).map((t) => (
                    <li key={t.id}>
                      <Link href={`/studio/${t.id}`} className="hbar-label">{t.title}<small>{TYPE_LABEL[t.type]} · {t.percent}% watched</small></Link>
                      <div className="hbar-track" title={`${plural(t.episodesLeft, "episode", "episodes")} left`}>
                        <span className={`hbar-fill ${t.type === "anime" ? "cat-anime" : "cat-tv"}`} style={{ width: `${Math.max(2, (t.minutesLeft / maxLeft) * 100)}%` }} />
                      </div>
                      <span className="hbar-value">{formatMinutes(t.minutesLeft)}<small>{plural(t.episodesLeft, "ep", "eps")}</small></span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            <PerfectRuns i={insights} />
            <FavoriteEpisodes i={insights} />
          </section>
        )}

        {/* ── company ──────────────────────────────────────────── */}
        <section id="company" className="st-section">
          <header className="st-head">
            <h2>Who you watch with</h2>
            <p className="hint">By time spent together.</p>
          </header>
          <div className="panel">
            {s.people.length === 0 ? (
              <p className="hint">Add people in Settings and pick them on titles to see this.</p>
            ) : (
              <ul className="plist">
                {s.people.map((p) => (
                  <li key={p.id}>
                    <Link href={`/studio?with=${p.id || "alone"}`}>
                      <span className={`avatar big${p.id ? "" : " alone"}`} aria-hidden="true">{p.id ? p.name.slice(0, 1).toUpperCase() : "◦"}</span>
                      <span className="plist-name">{p.name}<small>{plural(p.titles, "title", "titles")}</small></span>
                      <span className="plist-bar"><span style={{ width: `${Math.max(2, (p.minutes / maxPerson) * 100)}%` }} /></span>
                      <b>{formatMinutes(p.minutes)}</b>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
        <p className="hint st-foot">Updated {formatDate(today)}.</p>
      </div>
    </Shell>
  );
}
