import Link from "next/link";
import { ceremonyForYear } from "@/lib/s4/depth/awards";
import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { Poster } from "@/components/Poster";
import { wrapped, parsePeriod, activeYears, type WrappedData } from "@/lib/intel/wrapped";
import { todayIn } from "@/lib/analytics/time";
import { timeZoneOf } from "@/lib/analytics/ledger";
import { getDb } from "@/lib/db";
import { plural } from "@/lib/domain/text";
import { TYPE_LABEL } from "@/lib/domain/types";
import { formatDate } from "@/lib/format";
import { Reveal } from "@/components/intel/wrapped/Reveal";
import { WrappedBars } from "@/components/intel/wrapped/WrappedBars";
import { WrappedExport, type WrappedShare } from "@/components/intel/wrapped/WrappedExport";

export const metadata = { title: "Wrapped" };

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const hm = (min: number) => {
  const h = Math.floor(min / 60), m = Math.round(min % 60);
  return h ? `${h.toLocaleString()} h${m ? ` ${m} min` : ""}` : `${m} min`;
};

function counts(w: WrappedData) {
  const f = w.facts;
  const L = (n: number, one: string, many: string) => (n === 1 ? one : many);
  return [
    { label: L(f.films, "Film", "Films"), value: f.films, note: f.cinema ? `${f.cinema} in a cinema` : null },
    { label: L(f.episodes.tv, "TV episode", "TV episodes"), value: f.episodes.tv, note: null },
    { label: L(f.episodes.anime, "Anime episode", "Anime episodes"), value: f.episodes.anime, note: null },
    { label: L(f.chapters, "Chapter", "Chapters"), value: f.chapters, note: null },
    { label: L(f.issues, "Issue", "Issues"), value: f.issues, note: null },
    { label: L(f.volumes, "Volume", "Volumes"), value: f.volumes, note: null },
    { label: L(f.gamesFinished, "Game finished", "Games finished"), value: f.gamesFinished, note: null },
    { label: L(f.booksFinished, "Book finished", "Books finished"), value: f.booksFinished, note: null },
    { label: L(f.rewatches, "Rewatch", "Rewatches"), value: f.rewatches, note: f.filmRewatches && f.filmRewatches !== f.rewatches ? `${f.filmRewatches} of films` : null },
    { label: L(f.sessions, "Session", "Sessions"), value: f.sessions, note: null },
  ].filter((c) => c.value > 0);
}

export default async function WrappedPage({ searchParams }: { searchParams: Promise<{ year?: string; month?: string; lifetime?: string }> }) {
  await requireOwnerPage("/wrapped");
  const q = await searchParams;
  const db = getDb();
  const today = todayIn(timeZoneOf(db));
  const years = activeYears(db);
  // Early in a year, default to the last full year if this one has barely started.
  const period = parsePeriod(q, years, today);
  const w = wrapped(period, db);
  const c = counts(w);
  const year = period.kind === "lifetime" ? (years[0] ?? Number(today.slice(0, 4))) : period.year;
  const monthsActive = new Set(w.monthsWithActivity);
  const share: WrappedShare = {
    label: w.label,
    counts: c.map(({ label, value }) => ({ label, value })),
    recorded: w.time.recordedMin ? hm(w.time.recordedMin) : null,
    estimated: w.time.estimatedMin ? hm(w.time.estimatedMin) : null,
    top: (w.topRated.length ? w.topRated : w.mostTime).slice(0, 5).map((t) => ({ title: t.title, rating: t.rating })),
    genres: w.genres.slice(0, 4).map((g) => g.name),
    busiest: w.busiest[0] && period.kind !== "month" ? w.busiest[0].label : null,
    streak: w.streak.longest,
    cinema: w.cinema.length,
    spaces: w.shared.map((s) => ({ name: s.name, marks: s.marks })),
    characters: w.characters.map((ch) => ch.name),
    franchises: w.newFranchises.map((f) => f.name),
  };
  const prev = period.kind === "year" ? `/wrapped?year=${period.year - 1}` : period.kind === "month" ? (period.month === 1 ? `/wrapped?year=${period.year - 1}&month=12` : `/wrapped?year=${period.year}&month=${period.month - 1}`) : null;
  const next = period.kind === "year" ? `/wrapped?year=${period.year + 1}` : period.kind === "month" ? (period.month === 12 ? `/wrapped?year=${period.year + 1}&month=1` : `/wrapped?year=${period.year}&month=${period.month + 1}`) : null;
  const nextIsFuture = w.range ? w.range.to >= today : true;

  return (
    <Shell active="wrapped">
      <div className="wr">
        <header className="wr-top">
          <div className="wr-crumbs">
            <Link href="/stats">← Insights</Link>
          </div>
          <nav className="seg" aria-label="Kind of retrospective">
            <Link href={`/wrapped?year=${year}`} aria-current={period.kind === "year" ? "page" : undefined}>Year</Link>
            <Link href={`/wrapped?year=${year}&month=${period.kind === "month" ? period.month : (w.monthsWithActivity.find((m) => m.startsWith(String(year)))?.slice(5) ?? "1").replace(/^0/, "")}`} aria-current={period.kind === "month" ? "page" : undefined}>Month</Link>
            <Link href="/wrapped?lifetime=1" aria-current={period.kind === "lifetime" ? "page" : undefined}>All time</Link>
          </nav>
          {period.kind !== "lifetime" && (
            <div className="wr-pick">
              {prev && <Link className="btn small ghost" href={prev} aria-label="Previous period">‹</Link>}
              {period.kind === "year" ? (
                <nav className="wr-years" aria-label="Year">
                  {[...new Set([...years, period.year])].sort((a, b) => b - a).slice(0, 8).map((y) => (
                    <Link key={y} href={`/wrapped?year=${y}`} aria-current={y === period.year ? "page" : undefined}>{y}</Link>
                  ))}
                </nav>
              ) : (
                <nav className="wr-months" aria-label={`Months of ${period.year}`}>
                  {MONTHS.map((m, i) => {
                    const key = `${period.year}-${String(i + 1).padStart(2, "0")}`;
                    return (
                      <Link key={m} href={`/wrapped?year=${period.year}&month=${i + 1}`} aria-current={period.month === i + 1 ? "page" : undefined} className={monthsActive.has(key) ? "has" : ""} aria-label={`${m} ${period.year}${monthsActive.has(key) ? "" : " (nothing recorded)"}`}>
                        {m}
                      </Link>
                    );
                  })}
                </nav>
              )}
              {next && !nextIsFuture && <Link className="btn small ghost" href={next} aria-label="Next period">›</Link>}
            </div>
          )}
          {period.kind === "year" && (() => {
            // Your own awards for the same year, if you've started them (never generated for you).
            const c = ceremonyForYear(period.year, db);
            return c ? (
              <p className="wr-awards-link">
                <Link href={`/awards/${c.id}`}>{c.name}</Link> · {c.status === "final" ? "your winners" : "your nominations in progress"}
              </p>
            ) : (
              <p className="wr-awards-link muted"><Link href="/awards">Start your {period.year} Specular Awards</Link> — you pick the nominees and winners.</p>
            );
          })()}
        </header>

        {w.state !== "ok" ? (
          <section className="wr-empty">
            <p className="eyebrow">Wrapped · {w.label}</p>
            <h1>Nothing recorded {period.kind === "lifetime" ? "yet" : `in ${w.label}`}.</h1>
            <p className="sub">Wrapped is built only from what you logged: films you watched, episodes and chapters you marked, sessions you timed. Nothing is filled in for you.</p>
            {years.length > 0 && (
              <p>
                Years with activity: {years.map((y, i) => <span key={y}>{i ? ", " : ""}<Link href={`/wrapped?year=${y}`}>{y}</Link></span>)}
              </p>
            )}
            {w.facts.undated > 0 && <p className="hint">{plural(w.facts.undated, "record has", "records have")} no date and only count in <Link href="/wrapped?lifetime=1">All time</Link>.</p>}
          </section>
        ) : (
          <>
            <Reveal className="wr-hero" label="Intro">
              <p className="eyebrow">Your Wrapped</p>
              <h1>{w.label}</h1>
              <p className="wr-lede">
                Active on <b>{plural(w.facts.activeDays, "day", "days")}</b>
                {w.firsts.first && w.firsts.last && w.firsts.first.day !== w.firsts.last.day && (
                  <>
                    , from <Link href={w.firsts.first.href}>{w.firsts.first.title}</Link> on {formatDate(w.firsts.first.day)} to <Link href={w.firsts.last.href}>{w.firsts.last.title}</Link> on {formatDate(w.firsts.last.day)}
                  </>
                )}
                .
              </p>
              <div className="wr-actions">
                <WrappedExport data={share} />
                <Link className="btn glass" href={w.range ? `/diary?m=${w.range.from.slice(0, 7)}` : "/diary"}>See the records</Link>
              </div>
            </Reveal>

            <Reveal className="wr-counts" label="What you did">
              <h2 className="wr-h">What you did</h2>
              <dl className="wr-nums">
                {c.map((k) => (
                  <div key={k.label}>
                    <dt>{k.label}</dt>
                    <dd>{k.value.toLocaleString()}</dd>
                    {k.note && <small>{k.note}</small>}
                  </div>
                ))}
              </dl>
              <p className="hint">Each counted in its own unit: episodes, chapters and films are never added together.{w.facts.abandoned ? ` ${plural(w.facts.abandoned, "title", "titles")} set aside.` : ""}</p>
            </Reveal>

            <Reveal className="wr-time" label="Time">
              <h2 className="wr-h">Time</h2>
              <div className="wr-time-grid">
                <div className="wr-time-card rec">
                  <span className="wr-k">Recorded</span>
                  <b>{w.time.recordedMin ? hm(w.time.recordedMin) : "—"}</b>
                  <small>{w.time.recordedMin ? "Sessions you timed or logged." : "No timed or logged sessions in this period."}</small>
                </div>
                <div className="wr-time-card est">
                  <span className="wr-k">Estimated</span>
                  <b>{w.time.estimatedMin ? `≈ ${hm(w.time.estimatedMin)}` : "—"}</b>
                  <small>Screen time from runtimes (films and episodes). An estimate, shown separately.</small>
                </div>
              </div>
              {w.time.byType.length > 0 && (
                <table className="wr-table">
                  <caption className="visually-hidden">Time by format</caption>
                  <thead><tr><th scope="col">Format</th><th scope="col">Recorded</th><th scope="col">Estimated</th></tr></thead>
                  <tbody>
                    {w.time.byType.map((t) => (
                      <tr key={t.type}><th scope="row">{TYPE_LABEL[t.type]}</th><td>{t.recordedMin ? hm(t.recordedMin) : "—"}</td><td>{t.estimatedMin ? `≈ ${hm(t.estimatedMin)}` : "—"}</td></tr>
                    ))}
                  </tbody>
                </table>
              )}
              {w.facts.time.untimed > 0 && <p className="hint">{plural(w.facts.time.untimed, "record has", "records have")} no known length (e.g. a whole-series rewatch) and {w.facts.time.untimed === 1 ? "isn't" : "aren't"} timed.</p>}
            </Reveal>

            {(w.topRated.length > 0 || w.mostTime.length > 0) && (
              <Reveal className="wr-top-titles" label="Top titles">
                <h2 className="wr-h">{w.topRated.length ? "Your favourites" : "What you spent time with"}</h2>
                <ol className="wr-posters">
                  {(w.topRated.length ? w.topRated : w.mostTime).slice(0, 6).map((t, i) => (
                    <li key={t.mediaId}>
                      <Link href={t.href}>
                        <span className="wr-rank">{i + 1}</span>
                        <Poster url={t.posterUrl} title={t.title} />
                        <b>{t.title}</b>
                        <small>{t.evidence.map((e) => e.text).join(" · ")}</small>
                      </Link>
                    </li>
                  ))}
                </ol>
                {w.topRated.length > 0 && w.mostTime.length > 0 && (
                  <>
                    <h3 className="wr-h3">Where the time went</h3>
                    <ol className="wr-list">
                      {w.mostTime.slice(0, 5).map((t) => (
                        <li key={t.mediaId}><Link href={t.href}>{t.title}</Link> <span className="hint">{TYPE_LABEL[t.type]} · {t.evidence.map((e) => e.text).join(" · ")}</span></li>
                      ))}
                    </ol>
                  </>
                )}
              </Reveal>
            )}

            <Reveal className="wr-rhythm" label="Rhythm">
              <h2 className="wr-h">Rhythm</h2>
              <div className="wr-rhythm-facts">
                {w.busiest[0] && (
                  <p>
                    <span className="wr-k">{period.kind === "month" ? "Biggest day" : "Biggest month"}</span>
                    <Link href={`/diary?m=${w.busiest[0].key.slice(0, 7)}`}>{period.kind === "month" ? formatDate(w.busiest[0].key) : w.busiest[0].label}</Link>
                    <small>{plural(w.busiest[0].entries, "record", "records")}</small>
                  </p>
                )}
                {w.streak.longest > 0 && (
                  <p>
                    <span className="wr-k">Longest streak</span>
                    <b>{plural(w.streak.longest, "day", "days")}</b>
                    {w.streak.from && w.streak.longest > 1 && <small>{formatDate(w.streak.from)} – {formatDate(w.streak.to!)}</small>}
                  </p>
                )}
                {w.cinema.length > 0 && (
                  <p>
                    <span className="wr-k">Cinema visits</span>
                    <b>{w.cinema.length}</b>
                    <small>{w.cinema.filter((x) => x.rewatch).length ? `${w.cinema.filter((x) => x.rewatch).length} rewatch${w.cinema.filter((x) => x.rewatch).length === 1 ? "" : "es"}` : ""}</small>
                  </p>
                )}
              </div>
              {w.series.length > 1 && <WrappedBars title={period.kind === "month" ? "Day" : period.kind === "lifetime" ? "Year" : "Month"} series={w.series} linkMonths={period.kind === "year"} />}
            </Reveal>

            {(w.genres.length > 0 || w.taste.compared) && (
              <Reveal className="wr-taste" label="Taste">
                <h2 className="wr-h">Taste</h2>
                {w.genres.length > 0 && (
                  <ul className="wr-genres">
                    {w.genres.slice(0, 8).map((g) => (
                      <li key={g.name}><b>{g.name}</b> <span>{plural(g.titles, "title", "titles")}{g.averageRating != null ? ` · avg ${g.averageRating.toFixed(1)}★` : ""}</span></li>
                    ))}
                  </ul>
                )}
                <div className="wr-change">
                  <h3 className="wr-h3">How it changed{w.taste.compared ? ` (${period.kind === "lifetime" ? w.taste.compared : `vs ${w.taste.compared}`})` : ""}</h3>
                  {w.taste.state === "ok" && (w.taste.rising.length || w.taste.falling.length) ? (
                    <ul className="wr-shift">
                      {w.taste.rising.map((r) => <li key={r.name} className="up"><span aria-hidden="true">▲</span> More {r.name} <small>{r.from}% → {r.to}% of titles</small></li>)}
                      {w.taste.falling.map((r) => <li key={r.name} className="down"><span aria-hidden="true">▼</span> Less {r.name} <small>{r.from}% → {r.to}% of titles</small></li>)}
                    </ul>
                  ) : (
                    <p className="hint">{w.taste.state === "ok" ? "About the same mix as before." : w.taste.note}</p>
                  )}
                  {w.taste.state === "ok" && <p className="hint">{w.taste.note}</p>}
                </div>
              </Reveal>
            )}

            {(w.characters.length > 0 || w.shared.length > 0 || w.newFranchises.length > 0) && (
              <Reveal className="wr-people" label="Characters, shared and franchises">
                {w.characters.length > 0 && (
                  <div>
                    <h2 className="wr-h">Characters</h2>
                    <ul className="wr-chars">
                      {w.characters.map((ch) => (
                        <li key={ch.id}><Link href={ch.href}><b>{ch.name}</b></Link> <small>{ch.from}{ch.favorite ? " · favourite" : ""}{ch.rating != null ? ` · ${ch.rating}★` : ""}</small></li>
                      ))}
                    </ul>
                    <p className="hint">Only characters you rated or favourited, and only where you&apos;ve got to (Spoiler Shield).</p>
                  </div>
                )}
                {w.shared.length > 0 && (
                  <div>
                    <h2 className="wr-h">Together</h2>
                    <ul className="wr-list">
                      {w.shared.map((s) => <li key={s.spaceId}><Link href={`/together/${s.spaceId}`}>{s.name}</Link> <span className="hint">{plural(s.marks, "shared mark", "shared marks")}</span></li>)}
                    </ul>
                  </div>
                )}
                {w.newFranchises.length > 0 && (
                  <div>
                    <h2 className="wr-h">New franchises</h2>
                    <ul className="wr-list">
                      {w.newFranchises.map((f) => <li key={f.id}><Link href={f.href}>{f.name}</Link> <span className="hint">started {formatDate(f.firstDay)}</span></li>)}
                    </ul>
                  </div>
                )}
              </Reveal>
            )}

            {(w.finishes.length > 0 || w.milestones.length > 0) && (
              <Reveal className="wr-milestones" label="Milestones">
                <h2 className="wr-h">Milestones</h2>
                <ol className="wr-timeline">
                  {[...w.finishes.map((f) => ({ day: f.day, text: `${f.outcome === "abandoned" ? "Set aside" : "Finished"} ${f.title}`, href: f.href, tag: TYPE_LABEL[f.type] })), ...w.milestones.map((m) => ({ day: m.day, text: `${m.title} · ${m.mediaTitle}`, href: m.href, tag: "Milestone" }))]
                    .sort((a, b) => a.day.localeCompare(b.day))
                    .map((m, i) => (
                      <li key={i}><time dateTime={m.day}>{formatDate(m.day)}</time> <Link href={m.href}>{m.text}</Link> <span className="chip small">{m.tag}</span></li>
                    ))}
                </ol>
              </Reveal>
            )}

            <Reveal className="wr-outro" label="The end">
              <p className="hint">
                Every number here is a count of your own records{period.kind !== "lifetime" && w.facts.undated > 0 ? `; ${plural(w.facts.undated, "undated record is", "undated records are")} only in All time` : ""}. Estimated time is always labelled. Nothing was added or changed to make this.
              </p>
              <div className="wr-actions">
                <Link className="btn" href="/stats">Insights</Link>
                <Link className="btn ghost" href="/diary">Diary</Link>
              </div>
            </Reveal>
          </>
        )}
      </div>
    </Shell>
  );
}
