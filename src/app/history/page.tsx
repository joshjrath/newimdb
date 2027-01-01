import Link from "next/link";
import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { getDb } from "@/lib/db";
import { CATEGORY_GROUPS, timeline, ZOOMS, type Zoom } from "@/lib/s5/history/timeline";
import { periodProfile, tasteEvolution, thisTimeInPastYears } from "@/lib/s5/history/profile";
import { listSnapshots, maybeTakeMonthlySnapshot } from "@/lib/s5/history/snapshot";
import { S5_ROUTES } from "@/lib/s5/contracts";
import { BASIS_TEXT, BasisChip, Empty, EntryRow, fmtDay, fmtMonth, Stars, Thumb, Bar } from "@/components/s5/history/ui";
import { SnapshotButton } from "@/components/s5/history/SnapshotButton";

export const metadata = { title: "Time Machine" };
export const dynamic = "force-dynamic";

const ZOOM_LABEL: Record<Zoom, string> = { day: "Day", week: "Week", month: "Month", year: "Year", custom: "Custom", lifetime: "Lifetime" };

export default async function HistoryPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireOwnerPage("/history");
  const sp = await searchParams;
  const db = getDb();
  // One snapshot per month, only when the Time Machine is opened; respects BACKGROUND_JOBS=off and the data freeze.
  maybeTakeMonthlySnapshot(db, { respectFreeze: true });
  const zoom = (ZOOMS.includes(sp.zoom as Zoom) ? sp.zoom : "month") as Zoom;
  const view = timeline({ zoom, anchor: sp.at, from: sp.from, to: sp.to, group: sp.group, page: Number(sp.page) || 1 }, db);
  const q = (o: Record<string, string | number | undefined | null>) => {
    const p = new URLSearchParams();
    const base = { zoom: view.zoom, at: view.anchor, from: view.zoom === "custom" ? view.range?.from : undefined, to: view.zoom === "custom" ? view.range?.to : undefined, group: view.group !== "all" ? view.group : undefined, ...o };
    for (const [k, v] of Object.entries(base)) if (v != null && v !== "") p.set(k, String(v));
    return `/history?${p.toString()}`;
  };
  const range = view.range;
  const first = view.page === 1;
  const profile = range && first ? periodProfile(range, db) : null;
  const evolution = first && (zoom === "lifetime" || zoom === "year") ? tasteEvolution(db) : null;
  const past = first && (zoom === "day" || zoom === "week" || zoom === "month") && !!range && range.from <= view.today && range.to >= view.today ? thisTimeInPastYears(db, { today: view.today, years: 3 }) : [];
  const snaps = first && zoom === "lifetime" ? listSnapshots(db).slice(0, 12) : [];
  const maxBucket = Math.max(1, ...view.buckets.map((b) => b.total));
  const zoomInto = (key: string) => (view.bucketUnit === "day" ? q({ zoom: "day", at: key, from: null, to: null, page: null }) : view.bucketUnit === "month" ? q({ zoom: "month", at: `${key}-01`, from: null, to: null, page: null }) : q({ zoom: "year", at: `${key}-01-01`, from: null, to: null, page: null }));
  const cov = view.coverage;
  return (
    <Shell active="stats">
      <header className="page-head tm-head">
        <div>
          <p className="eyebrow">Entertainment Time Machine</p>
          <h1>{range ? range.label : "Your whole history"}</h1>
          <p className="sub">Built only from dates you actually recorded. Nothing is filled in or guessed.</p>
        </div>
        <nav className="tm-head-links" aria-label="Related">
          <Link className="btn small" href={S5_ROUTES.timeMachineCompare}>Compare periods</Link>
          <Link className="btn small ghost" href={S5_ROUTES.ratingIntelligence}>Rating intelligence</Link>
          <Link className="btn small ghost" href="/dna">Taste DNA</Link>
        </nav>
      </header>

      <section className="tm-controls" aria-label="Time range">
        <nav className="seg tm-zoom" aria-label="Zoom">
          {ZOOMS.map((z) => (
            <Link key={z} aria-current={z === view.zoom ? "page" : undefined} href={q({ zoom: z, page: null, from: null, to: null })}>{ZOOM_LABEL[z]}</Link>
          ))}
        </nav>
        {view.prev || view.next ? (
          <div className="tm-step">
            {view.prev ? <Link className="btn small ghost" href={q({ at: view.prev, page: null })} aria-label="Earlier">← Earlier</Link> : null}
            <Link className="btn small ghost" href={q({ at: view.today, page: null })}>Today</Link>
            {view.next ? <Link className="btn small ghost" href={q({ at: view.next, page: null })} aria-label="Later">Later →</Link> : null}
          </div>
        ) : null}
        {view.zoom === "custom" ? (
          <form className="tm-custom" action="/history" method="get">
            <input type="hidden" name="zoom" value="custom" />
            {view.group !== "all" ? <input type="hidden" name="group" value={view.group} /> : null}
            <label>From <input type="date" name="from" defaultValue={range?.from} required /></label>
            <label>To <input type="date" name="to" defaultValue={range?.to} required /></label>
            <button className="btn small" type="submit">Show</button>
          </form>
        ) : null}
        <div className="filter-pills tm-groups" role="group" aria-label="What to show">
          {CATEGORY_GROUPS.map((g) => (
            <Link key={g.key} className="chip" aria-pressed={g.key === view.group} href={q({ group: g.key === "all" ? null : g.key, page: null })}>{g.label}</Link>
          ))}
        </div>
      </section>

      <section className="tm-coverage panel" aria-label="What this history is based on">
        <p>
          {cov.earliestRecorded ? <>Your dated records begin on <strong>{fmtDay(cov.earliestRecorded)}</strong>; nothing before that was recorded.</> : <>No dated records yet.</>}{" "}
          {cov.changesTrackedSince ? <>Rating, status and favourite changes are recorded from <strong>{fmtDay(cov.changesTrackedSince)}</strong> on.</> : <>Rating, status and favourite changes are recorded from your next change on — earlier changes weren&apos;t kept.</>}
          {cov.ratingHistorySince ? <> Rating Lab history since {fmtDay(cov.ratingHistorySince)}.</> : null}
          {cov.undated ? <> {cov.undated} record{cov.undated === 1 ? " has" : "s have"} no date and can&apos;t be placed on the timeline.</> : null}
        </p>
        <details className="tm-legend-wrap">
          <summary>What the labels mean</summary>
          <ul className="tm-legend" aria-label="Labels">
            {(["recorded", "derived", "correction", "retrospective", "current"] as const).map((b) => (
              <li key={b}><BasisChip basis={b} /> <span className="muted">{BASIS_TEXT[b].help}</span></li>
            ))}
          </ul>
        </details>
      </section>

      {view.buckets.length > 1 ? (
        <section className="tm-histogram" aria-label="Activity over the range">
          <ol>
            {view.buckets.map((b) => (
              <li key={b.key} title={`${b.label}: ${b.total} record${b.total === 1 ? "" : "s"}`}>
                <Link href={zoomInto(b.key)} aria-label={`${view.bucketUnit === "month" ? fmtMonth(b.key) : b.key}: ${b.total} records`}>
                  <span className="tm-hbar" style={{ height: `${Math.round((b.total / maxBucket) * 100)}%` }} data-empty={b.total === 0 || undefined} />
                </Link>
              </li>
            ))}
          </ol>
          <div className="tm-histogram-axis muted"><span>{view.buckets[0].label}</span><span>{view.buckets[view.buckets.length - 1].label}</span></div>
        </section>
      ) : null}

      <div className="tm-layout">
        <section className="tm-stream" aria-label="Timeline">
          {view.days.length === 0 ? (
            <Empty title="Nothing recorded in this range">
              {cov.earliestRecorded && range && range.to < cov.earliestRecorded ? `Your records start on ${fmtDay(cov.earliestRecorded)}. This period is before that, so it isn't known — not empty.` : "An empty period means nothing was recorded, not that nothing happened."}
            </Empty>
          ) : (
            view.days.map((d) => (
              <article key={d.day} className="tm-day">
                <h2 className="tm-day-h"><Link href={q({ zoom: "day", at: d.day, page: null, from: null, to: null })}>{fmtDay(d.day)}</Link></h2>
                <ul className="tm-entries">{d.entries.map((e) => <EntryRow key={e.key} e={e} />)}</ul>
              </article>
            ))
          )}
          {view.pages > 1 ? (
            <nav className="tm-pager" aria-label="Pages">
              {view.page > 1 ? <Link className="btn small ghost" href={q({ page: view.page - 1 })}>← Newer</Link> : <span />}
              <span className="muted">Page {view.page} of {view.pages} · {view.total} entries</span>
              {view.page < view.pages ? <Link className="btn small ghost" href={q({ page: view.page + 1 })}>Older →</Link> : <span />}
            </nav>
          ) : view.total ? <p className="muted tm-count">{view.total} entr{view.total === 1 ? "y" : "ies"}</p> : null}
        </section>

        <aside className="tm-side">
          {past.length ? (
            <section className="panel tm-card" aria-labelledby="tm-past">
              <h2 id="tm-past">This time in past years</h2>
              {past.map((p) => (
                <div key={p.yearsAgo} className="tm-past">
                  <h3><Link href={q({ zoom: "custom", from: p.range.from, to: p.range.to, at: null, page: null })}>{p.range.label}</Link> <span className="muted">{fmtDay(p.range.from, { day: "numeric", month: "short" })} – {fmtDay(p.range.to, { day: "numeric", month: "short", year: "numeric" })}</span></h3>
                  <ul className="tm-mini">
                    {p.titles.slice(0, 4).map((t) => (
                      <li key={t.id}><Thumb url={t.posterUrl} title={t.title} /><Link href={t.href}>{t.title}</Link>{t.recordedRatings.length ? <span className="muted"> · rated {t.recordedRatings.at(-1)!.rating}★ then</span> : t.currentRating != null ? <span className="muted"> · {t.currentRating}★ <em>as of now</em></span> : null}</li>
                    ))}
                  </ul>
                </div>
              ))}
            </section>
          ) : null}

          {profile && !profile.empty ? (
            <section className="panel tm-card" aria-labelledby="tm-prof">
              <h2 id="tm-prof">{range!.label} at a glance</h2>
              {profile.notRecordedBefore ? <p className="tm-note">Not recorded before {fmtDay(profile.notRecordedBefore)}.</p> : null}
              <dl className="tm-kpis">
                <div><dt>Titles</dt><dd>{profile.titles.length}</dd></div>
                <div><dt>Active days</dt><dd>{profile.facts.activeDays}</dd></div>
                <div><dt>Films</dt><dd>{profile.facts.films}</dd></div>
                <div><dt>Episodes</dt><dd>{profile.facts.episodes.tv + profile.facts.episodes.anime}</dd></div>
                <div><dt>Chapters</dt><dd>{profile.facts.chapters}</dd></div>
                <div><dt>Sessions</dt><dd>{profile.facts.sessions}</dd></div>
              </dl>
              {profile.defining.length ? (
                <>
                  <h3>Defining titles</h3>
                  <ul className="tm-mini">
                    {profile.defining.map((t) => (
                      <li key={t.id}><Thumb url={t.posterUrl} title={t.title} /><Link href={t.href}>{t.title}</Link> <span className="muted">· {t.activity} record{t.activity === 1 ? "" : "s"}</span>{" "}
                        {t.recordedRatings.length ? <span className="tm-stars" title="Rating you recorded in this period">{t.recordedRatings.at(-1)!.rating}★ then</span> : t.currentRating != null ? <span title="Today's rating — earlier values weren't kept"><Stars v={t.currentRating} /> <BasisChip basis="current" /></span> : null}
                      </li>
                    ))}
                  </ul>
                </>
              ) : null}
              {profile.franchises.length ? (
                <>
                  <h3>Franchises</h3>
                  <ul className="tm-list">{profile.franchises.slice(0, 5).map((f) => <li key={f.id}><Link href={`/franchises/${f.id}`}>{f.name}</Link> <span className="muted">· {f.titles} title{f.titles === 1 ? "" : "s"}, {f.activity} records</span></li>)}</ul>
                </>
              ) : null}
              {profile.genres.length ? (
                <>
                  <h3>Genres</h3>
                  <ul className="tm-list">{profile.genres.slice(0, 6).map((g) => <li key={g.genre}><span>{g.genre}</span> <Bar value={g.share} max={1} label={`${Math.round(g.share * 100)}% of titles`} /> <span className="muted">{Math.round(g.share * 100)}%</span></li>)}</ul>
                </>
              ) : null}
              {profile.animeFormats.length ? (
                <>
                  <h3>Anime by format</h3>
                  <ul className="tm-list">{profile.animeFormats.map((f) => <li key={f.format}>{f.format} <span className="muted">· {f.titles}{f.avgCurrent != null ? ` · ${f.avgCurrent}★ avg (as of now)` : ""}</span></li>)}</ul>
                </>
              ) : null}
              <p className="tm-note">
                Ratings recorded in this period: {profile.recorded.ratings.length ? `${profile.recorded.ratings.length}, averaging ${profile.recorded.avg}★` : "none"}. Current ratings of these titles average {profile.current.avg != null ? `${profile.current.avg}★ (${profile.current.rated} rated)` : "—"} — <em>as of now</em>.
              </p>
              <Link className="btn small ghost" href={`${S5_ROUTES.timeMachineCompare}?a=${range!.from}_${range!.to}`}>Compare with another period</Link>
            </section>
          ) : null}

          {evolution ? (
            <section className="panel tm-card" aria-labelledby="tm-evo">
              <h2 id="tm-evo">How your taste moved</h2>
              <p className="tm-note">{evolution.coverageNote}</p>
              {evolution.rising.length || evolution.falling.length ? (
                <div className="tm-two">
                  <div>
                    <h3>Rising</h3>
                    <ul className="tm-list">{evolution.rising.map((g) => <li key={g.genre}>{g.genre} <span className="muted">{Math.round(g.then * 100)}% → {Math.round(g.now * 100)}%</span></li>)}{!evolution.rising.length ? <li className="muted">Nothing clearly rising</li> : null}</ul>
                  </div>
                  <div>
                    <h3>Falling</h3>
                    <ul className="tm-list">{evolution.falling.map((g) => <li key={g.genre}>{g.genre} <span className="muted">{Math.round(g.then * 100)}% → {Math.round(g.now * 100)}%</span></li>)}{!evolution.falling.length ? <li className="muted">Nothing clearly falling</li> : null}</ul>
                  </div>
                </div>
              ) : <p className="muted">Genre shifts need at least 5 titles in each of the last two years.</p>}
              <h3>Rating generosity</h3>
              {evolution.generosity.points.length ? (
                <ul className="tm-list">{evolution.generosity.points.map((p) => <li key={p.year}>{p.year} <Bar value={p.avg} max={5} label={`${p.avg} stars`} /> <span>{p.avg}★</span> <span className="muted">({p.n})</span></li>)}</ul>
              ) : <p className="muted">Not enough ratings over time yet.</p>}
              <p className="tm-note">{evolution.generosity.note}</p>
              {evolution.emergingFranchises.length ? (
                <>
                  <h3>Emerging franchises</h3>
                  <ul className="tm-list">{evolution.emergingFranchises.map((f) => <li key={f.id}><Link href={`/franchises/${f.id}`}>{f.name}</Link> <span className="muted">· first {fmtDay(f.firstDay, { month: "short", year: "numeric" })}, {f.recent} records this year vs {f.before}</span></li>)}</ul>
                </>
              ) : null}
              {evolution.habits.length ? (<><h3>Habit changes</h3><ul className="tm-list">{evolution.habits.map((h) => <li key={h}>{h}</li>)}</ul></>) : null}
              {evolution.busiestMonths.length ? (
                <p className="tm-note">Busiest: {evolution.busiestMonths.map((m) => `${fmtMonth(m.month)} (${m.activity})`).join(", ")}.{evolution.quietestMonths.length ? ` Quietest active months: ${evolution.quietestMonths.map((m) => `${fmtMonth(m.month)} (${m.activity})`).join(", ")}.` : ""}</p>
              ) : null}
              {evolution.years.length ? (
                <table className="tm-table">
                  <caption className="tm-sr">Year by year</caption>
                  <thead><tr><th scope="col">Year</th><th scope="col">Titles</th><th scope="col">Active days</th><th scope="col">Top genres</th></tr></thead>
                  <tbody>{evolution.years.slice(-8).reverse().map((y) => <tr key={y.year}><th scope="row"><Link href={q({ zoom: "year", at: `${y.year}-01-01`, page: null })}>{y.year}</Link></th><td>{y.titles}</td><td>{y.activeDays}</td><td>{y.topGenres.map((g) => g.genre).join(", ") || "—"}</td></tr>)}</tbody>
                </table>
              ) : null}
            </section>
          ) : null}

          {zoom === "lifetime" ? (
            <section className="panel tm-card" aria-labelledby="tm-snap">
              <h2 id="tm-snap">Monthly snapshots</h2>
              <p className="tm-note">A snapshot records what was true when it was taken (top titles, favourite characters, top ranks, strongest genres). They start from now — past months are never filled in.</p>
              {snaps.length ? (
                <ul className="tm-list">{snaps.map((s) => <li key={s.periodKey}>{fmtMonth(s.periodKey)} <span className="muted">· taken {fmtDay(s.takenAt.slice(0, 10))} · top: {(s.data?.topTitles ?? []).slice(0, 3).map((t) => t.title).join(", ") || "—"}</span></li>)}</ul>
              ) : <p className="muted">No snapshots yet.</p>}
              <SnapshotButton />
            </section>
          ) : null}
        </aside>
      </div>
    </Shell>
  );
}

