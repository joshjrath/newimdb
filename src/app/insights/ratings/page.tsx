import Link from "next/link";
import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { getDb } from "@/lib/db";
import { loadLibrary } from "@/lib/intel/dna/library";
import { ratingIntel, MIN_GROUP, MIN_CORR, type Group } from "@/lib/s5/intel/ratings";
import { audienceView, type Pair } from "@/lib/s5/intel/audience";
import { likelyNext, FORECAST_LABEL } from "@/lib/s5/intel/predict";
import { franchisesToExplore } from "@/lib/s5/intel/franchise";
import { nostalgia } from "@/lib/s5/intel/nostalgia";
import { S5_ROUTES } from "@/lib/s5/contracts";
import { Bar, BasisChip, Empty, fmtDay, Thumb } from "@/components/s5/history/ui";
import { ReflectionDelete, ReflectionForm } from "@/components/s5/history/ReflectionForm";

export const metadata = { title: "Rating intelligence" };
export const dynamic = "force-dynamic";

function GroupTable({ title, data, empty }: { title: string; data: { groups: Group[]; thin: { label: string; n: number }[] }; empty: string }) {
  return (
    <section className="panel tm-card" aria-label={title}>
      <h3>{title}</h3>
      {data.groups.length ? (
        <table className="tm-table">
          <thead><tr><th scope="col">Group</th><th scope="col">Rated</th><th scope="col">Average</th><th scope="col">vs your average</th><th scope="col">Confidence</th></tr></thead>
          <tbody>
            {data.groups.map((g) => (
              <tr key={g.key}>
                <th scope="row" title={g.examples.map((e) => `${e.title} ${e.rating}★`).join(", ")}>{g.label}</th>
                <td>{g.n}</td>
                <td>{g.avg}★</td>
                <td className={g.vsMean != null && g.vsMean >= 0 ? "tm-up" : "tm-down"}>{g.vsMean != null ? `${g.vsMean >= 0 ? "+" : ""}${g.vsMean}★` : "—"}</td>
                <td>{g.confidence}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : <p className="muted">{empty}</p>}
      {data.thin.length ? <p className="tm-note">Not enough data (fewer than {MIN_GROUP} rated): {data.thin.slice(0, 8).map((t) => `${t.label} (${t.n})`).join(", ")}{data.thin.length > 8 ? ` and ${data.thin.length - 8} more` : ""}.</p> : null}
    </section>
  );
}

function PairList({ title, pairs, empty }: { title: string; pairs: Pair[]; empty: string }) {
  return (
    <div className="tm-pairs">
      <h4>{title}</h4>
      {pairs.length ? (
        <ul className="tm-mini">
          {pairs.slice(0, 6).map((p) => (
            <li key={`${p.id}-${p.audience.provider}`}>
              <Thumb url={p.posterUrl} title={p.title} />
              <Link href={p.href}>{p.title}</Link>
              <span className="muted"> · you {p.mine}★ ({p.minePct}) · {p.audience.provider} {p.audience.value}/{p.audience.scaleMax} ({p.audience.pct}) · {p.gap > 0 ? "+" : ""}{p.gap}</span>
            </li>
          ))}
        </ul>
      ) : <p className="muted">{empty}</p>}
    </div>
  );
}

export default async function RatingIntelPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireOwnerPage("/insights/ratings");
  const sp = await searchParams;
  const db = getDb();
  const lib = loadLibrary(db);
  const ri = ratingIntel(db, lib);
  const aud = audienceView(db, lib);
  const provider = aud.providers.find((p) => p.provider === sp.provider)?.provider ?? aud.providers[0]?.provider;
  const lists = provider ? aud.byProvider[provider] : null;
  const preds = likelyNext(db, { limit: 6 });
  const explore = franchisesToExplore(db, 4);
  const nos = nostalgia(db);
  const maxDist = Math.max(1, ...ri.distribution.map((d) => d.count));
  const reflectTitles = [...new Map([...nos.opinionChanges.map((o) => o.title), ...nos.longTerm.map((o) => o.title), ...nos.memoryTitles.map((o) => o.title), ...nos.consistentlyTop.map((o) => o.title), ...lib.filter((t) => t.rating != null).sort((a, b) => b.rating! - a.rating!).slice(0, 60).map((t) => ({ id: t.id, title: t.title }))].map((t) => [t.id, { id: t.id, title: t.title }])).values()];
  return (
    <Shell active="stats">
      <header className="page-head">
        <div>
          <p className="eyebrow"><Link href="/stats">Insights</Link></p>
          <h1>Rating intelligence</h1>
          <p className="sub">How you rate, what moves your ratings, and where you differ from the crowd — every number with its sample size.</p>
        </div>
        <nav className="tm-head-links" aria-label="Related">
          <Link className="btn small ghost" href="/lab">Rating Lab</Link>
          <Link className="btn small ghost" href="/dna">Taste DNA</Link>
          <Link className="btn small ghost" href={S5_ROUTES.timeMachine}>Time Machine</Link>
        </nav>
      </header>

      {ri.state === "empty" ? <Empty title="No ratings yet">Rate a few titles and this page fills in from your own ratings.</Empty> : (
        <>
          <section className="tm-grid-2">
            <section className="panel tm-card" aria-labelledby="ri-dist">
              <h2 id="ri-dist">Your ratings</h2>
              <dl className="tm-kpis">
                <div><dt>Rated</dt><dd>{ri.rated}</dd></div>
                <div><dt>Average</dt><dd>{ri.mean ?? "—"}★</dd></div>
                <div><dt>Spread (sd)</dt><dd>{ri.sd ?? "—"}</dd></div>
              </dl>
              <ol className="tm-dist" aria-label="Distribution of your ratings">
                {ri.distribution.map((d) => (
                  <li key={d.rating} title={`${d.rating}★: ${d.count}`}>
                    <span className="tm-dist-bar" style={{ height: `${Math.round((d.count / maxDist) * 100)}%` }} />
                    <span className="tm-dist-label">{d.rating}</span>
                  </li>
                ))}
              </ol>
              <table className="tm-table">
                <thead><tr><th scope="col">Format</th><th scope="col">Rated</th><th scope="col">Average</th></tr></thead>
                <tbody>{ri.byFormat.map((f) => <tr key={f.type}><th scope="row">{f.label}</th><td>{f.n}</td><td>{f.avg != null ? `${f.avg}★` : <span className="muted">not enough data</span>}</td></tr>)}</tbody>
              </table>
            </section>

            <section className="panel tm-card" aria-labelledby="ri-crit">
              <h2 id="ri-crit">Criteria most tied to your enjoyment</h2>
              <p className="tm-note">From your Rating Lab scores, per format (criteria are format-specific). r is the correlation with your overall rating; it needs {MIN_CORR}+ titles scored on both.</p>
              {ri.criteria.length ? (
                <table className="tm-table">
                  <thead><tr><th scope="col">Criterion</th><th scope="col">Format</th><th scope="col">Titles</th><th scope="col">r</th><th scope="col">Overall when ≥4 / ≤3</th></tr></thead>
                  <tbody>
                    {ri.criteria.slice(0, 14).map((c) => (
                      <tr key={`${c.key}|${c.format}`}>
                        <th scope="row">{c.label}</th><td>{c.formatLabel}</td><td>{c.n}</td>
                        <td>{c.r != null ? <>{c.r} <span className="muted">({c.strength})</span></> : <span className="muted">not enough data</span>}</td>
                        <td>{c.highAvg ?? "—"} / {c.lowAvg ?? "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : <Empty title="No criteria scores yet"><Link href="/lab">Score a few titles in the Rating Lab</Link> to see which criteria follow your enjoyment.</Empty>}
            </section>
          </section>

          <h2 className="tm-section-h">Where your ratings run high and low</h2>
          <div className="tm-grid-2">
            <GroupTable title="By genre" data={ri.genres} empty="No genre has enough rated titles yet." />
            <GroupTable title="By franchise" data={ri.franchises} empty="No franchise has enough rated titles yet." />
            <GroupTable title="By creator, studio or developer" data={ri.creators} empty="Not enough rated titles share a creator to say anything reliable." />
            <GroupTable title="By release period" data={ri.periods} empty="Not enough rated titles with a year." />
          </div>

          <div className="tm-grid-2">
            <section className="panel tm-card" aria-labelledby="ri-rw">
              <h2 id="ri-rw">First time vs rewatch / replay</h2>
              {ri.rewatch.pairs.length ? (
                <>
                  <p>At rewatches you rated {ri.rewatch.avgDiff! >= 0 ? "higher" : "lower"} than your current rating by {Math.abs(ri.rewatch.avgDiff!)}★ on average ({ri.rewatch.pairs.length} rewatches).</p>
                  <ul className="tm-list">{ri.rewatch.pairs.slice(0, 6).map((p) => <li key={`${p.id}-${p.day}`}><Link href={p.href}>{p.title}</Link> <span className="muted">· {p.atRewatch}★ on {fmtDay(p.day)} · {p.current}★ now</span></li>)}</ul>
                </>
              ) : <p className="muted">No rewatch or replay has its own rating yet.</p>}
              {ri.rewatch.episodeRewatch.n ? <p className="tm-note">Episodes: {ri.rewatch.episodeRewatch.n} rewatched with a rating — {ri.rewatch.episodeRewatch.avgFirst}★ first time vs {ri.rewatch.episodeRewatch.avgRewatch}★ on rewatch.</p> : null}
              <p className="tm-note">{ri.rewatch.note}</p>
            </section>
            <section className="panel tm-card" aria-labelledby="ri-time">
              <h2 id="ri-time">Rating behaviour over time</h2>
              {ri.overTime.length ? (
                <ul className="tm-list">{ri.overTime.map((y) => <li key={y.year}>{y.year} <Bar value={y.avg} max={5} label={`${y.avg} stars`} /> {y.avg}★ <span className="muted">({y.n} recorded)</span></li>)}</ul>
              ) : null}
              <ul className="tm-notes">{ri.notes.map((n) => <li key={n}>{n}</li>)}</ul>
            </section>
          </div>
        </>
      )}

      <section className="panel tm-card" aria-labelledby="ri-aud">
        <h2 id="ri-aud">You vs the audience</h2>
        {aud.state === "empty" ? (
          <Empty title="No audience scores with known provenance">Audience scores appear when a provider score is stored with its source and date (for example IMDb&apos;s ratings file). Nothing is fetched or made up here.</Empty>
        ) : (
          <>
            <div className="filter-pills" role="group" aria-label="Provider">
              {aud.providers.map((p) => <Link key={p.provider} className="chip" aria-pressed={p.provider === provider} href={`?provider=${encodeURIComponent(p.provider)}`}>{p.provider}</Link>)}
            </div>
            <table className="tm-table">
              <thead><tr><th scope="col">Provider</th><th scope="col">Compared</th><th scope="col">Average gap</th><th scope="col">You higher / lower</th><th scope="col">Source</th><th scope="col">Retrieved</th><th scope="col">Median votes</th></tr></thead>
              <tbody>{aud.providers.map((p) => <tr key={p.provider}><th scope="row">{p.provider}</th><td>{p.compared}</td><td>{p.avgGap != null ? `${p.avgGap > 0 ? "+" : ""}${p.avgGap}` : "—"}</td><td>{p.higher} / {p.lower}</td><td>{p.provenance.join(", ")}</td><td>{p.latest ? fmtDay(p.latest.slice(0, 10)) : "not recorded"}</td><td>{p.medianVotes?.toLocaleString("en-GB") ?? "—"}</td></tr>)}</tbody>
            </table>
            <ul className="tm-notes">{aud.notes.map((n) => <li key={n}>{n}</li>)}</ul>
            {lists ? (
              <div className="tm-grid-2">
                <PairList title="Enjoyed more than the audience" pairs={lists.enjoyedMore} empty="None by 15+ points." />
                <PairList title="Enjoyed less than the audience" pairs={lists.enjoyedLess} empty="None by 15+ points." />
                <PairList title="Underrated favourites (you 4.5★+, audience under 70)" pairs={lists.underratedFavourites} empty="None." />
                <PairList title="Acclaimed, but didn't land (audience 80+, you 3★ or less)" pairs={lists.acclaimedMisses} empty="None." />
                <div className="tm-pairs"><h4>Genres where you differ</h4>{lists.genresDiffer.length ? <ul className="tm-list">{lists.genresDiffer.map((g) => <li key={g.genre}>{g.genre} <span className="muted">· {g.avgGap > 0 ? "+" : ""}{g.avgGap} points over {g.n}</span></li>)}</ul> : <p className="muted">No genre with 3+ titles differs by 8+ points.</p>}</div>
                <div className="tm-pairs"><h4>Franchises where you align</h4>{lists.franchisesAlign.length ? <ul className="tm-list">{lists.franchisesAlign.map((f) => <li key={f.id}><Link href={`/franchises/${f.id}`}>{f.name}</Link> <span className="muted">· within {Math.abs(f.avgGap)} points over {f.n}</span></li>)}</ul> : <p className="muted">None with 2+ compared titles.</p>}</div>
              </div>
            ) : null}
          </>
        )}
      </section>

      <section className="panel tm-card" aria-labelledby="ri-pred">
        <h2 id="ri-pred">Predicted enjoyment</h2>
        <p className="tm-note">{FORECAST_LABEL} Built on the same taste model as <Link href="/recommended">Recommendations</Link>.</p>
        {preds.length ? (
          <ul className="tm-preds">
            {preds.map((p) => (
              <li key={p.mediaId} className="tm-pred">
                <div className="tm-pred-head">
                  <Link href={p.href}>{p.title}</Link>
                  {p.forecast ? <span className="tm-forecast" title={`Likely between ${p.forecast.low} and ${p.forecast.high}`}>≈{p.forecast.stars}★ <span className="muted">({p.forecast.low}–{p.forecast.high}) · {p.forecast.confidence} confidence</span></span> : null}
                </div>
                <details>
                  <summary>Why</summary>
                  <ul className="tm-list">{p.why.map((w) => <li key={w.text}>{w.text}</li>)}</ul>
                  {p.influences.length ? <p className="tm-note">Influenced by: {p.influences.map((i) => `${i.title} (${i.rating}★)`).join(", ")}</p> : null}
                  {p.risks.length ? <><p className="tm-note">Might reduce enjoyment:</p><ul className="tm-list">{p.risks.map((r) => <li key={r.text}>{r.text}</li>)}</ul></> : null}
                  <p className="tm-note">Confidence: {p.confidenceWhy}</p>
                </details>
              </li>
            ))}
          </ul>
        ) : <p className="muted">Forecasts need at least 5 ratings and unrated titles in your library whose traits you&apos;ve rated before.</p>}
        {explore.length ? (
          <>
            <h3>Franchises to explore next</h3>
            <ul className="tm-list">{explore.map((f) => <li key={f.id}><Link href={`/franchises/${f.id}`}>{f.name}</Link> <span className="muted">· start with {f.best.title} (≈{f.best.forecast?.stars}★, {f.best.forecast?.confidence}) · {f.unexplored} unexplored</span></li>)}</ul>
          </>
        ) : null}
      </section>

      <section className="panel tm-card" aria-labelledby="ri-nos">
        <h2 id="ri-nos">Nostalgia &amp; changing opinions</h2>
        <div className="tm-grid-2">
          <div>
            <h3>Opinions that changed</h3>
            {nos.opinionChanges.length ? <ul className="tm-list">{nos.opinionChanges.map((o) => <li key={o.title.id}><Link href={o.title.href}>{o.title.title}</Link> <span className="muted">· {o.ratings.map((r) => `${r.rating}★ (${fmtDay(r.day, { day: "numeric", month: "short", year: "numeric" })})`).join(" → ")}</span></li>)}</ul> : null}
            <h3>Long-term favourites</h3>
            {nos.longTerm.length ? <ul className="tm-list">{nos.longTerm.map((l) => <li key={l.title.id}><Link href={l.title.href}>{l.title.title}</Link> <span className="muted">· {l.title.rating}★ <BasisChip basis="current" /> · active {l.firstDay.slice(0, 4)}–{l.lastDay.slice(0, 4)}{l.rewatches ? ` · ${l.rewatches} rewatch${l.rewatches === 1 ? "" : "es"}` : ""}</span></li>)}</ul> : <p className="muted">None yet: a 4.5★+ title with activity spanning 3+ years.</p>}
          </div>
          <div>
            <h3>Tied to your memories</h3>
            {nos.memoryTitles.length ? <ul className="tm-list">{nos.memoryTitles.map((m) => <li key={m.title.id}><Link href={m.title.href}>{m.title.title}</Link> <span className="muted">· {m.memories} memor{m.memories === 1 ? "y" : "ies"}{m.journal ? `, ${m.journal} journal` : ""}</span></li>)}</ul> : <p className="muted">No memories linked to titles yet.</p>}
            <h3>Consistently at the top</h3>
            {nos.consistentlyTop.length ? <ul className="tm-list">{nos.consistentlyTop.map((c) => <li key={c.title.id}><Link href={c.title.href}>{c.title.title}</Link> <span className="muted">· {c.signals.join(", ")}</span></li>)}</ul> : <p className="muted">Nothing yet appears in several of your top lists, Hall of Fame or snapshots.</p>}
          </div>
        </div>
        <ul className="tm-notes">{nos.notes.map((n) => <li key={n}>{n}</li>)}</ul>
        <h3>Your reflections</h3>
        {nos.reflections.length ? (
          <ul className="tm-reflections">{nos.reflections.map((r) => <li key={r.id}><Link href={r.href}>{r.title}</Link> <span className="muted">· {fmtDay(r.createdAt.slice(0, 10))}</span><p>{r.body}</p><ReflectionDelete id={r.id} /></li>)}</ul>
        ) : <p className="muted">No reflections yet.</p>}
        <ReflectionForm titles={reflectTitles} />
      </section>
    </Shell>
  );
}
