import Link from "next/link";
import type { DnaDashboard, DnaFacetX } from "@/lib/intel/dna";
import { FacetActions, RemoveCorrection } from "./Corrections";

const DIM_TITLE: Record<DnaFacetX["dimension"], string> = {
  kind: "Formats",
  genre: "Genres",
  theme: "Themes & tags",
  franchise: "Franchises",
  creator: "Creators & studios",
  period: "Release periods",
  character: "Characters",
};
const DIMS: DnaFacetX["dimension"][] = ["genre", "theme", "franchise", "creator", "period", "character"];
const pct = (x: number | null) => (x == null ? "—" : `${Math.round(x * 100)}%`);
const CONF_TEXT = { low: "Low confidence", medium: "Medium confidence", high: "High confidence" } as const;

/** Enjoyment as a bar either side of your average (−1…1). */
function EnjoyBar({ v }: { v: number | null }) {
  if (v == null) return <span className="dna-none" title="No ratings yet">not rated</span>;
  const w = Math.abs(v) * 50;
  return (
    <span className="dna-enjoy" role="img" aria-label={`Enjoyment ${v > 0 ? "+" : ""}${v.toFixed(2)} versus your average`}>
      <span className="dna-enjoy-mid" />
      <span className={`dna-enjoy-fill ${v >= 0 ? "pos" : "neg"}`} style={v >= 0 ? { left: "50%", width: `${w}%` } : { right: "50%", width: `${w}%` }} />
    </span>
  );
}

function FacetTable({ dim, facets }: { dim: DnaFacetX["dimension"]; facets: DnaFacetX[] }) {
  const rated = facets.filter((f) => f.enjoyment != null);
  const top = [...rated].sort((a, b) => (b.enjoyment ?? 0) - (a.enjoyment ?? 0));
  // Favourites first; the lowest-rated only if they really are below your average; unrated fill in.
  const shown = top.length ? top.filter((f) => (f.enjoyment ?? 0) >= 0).slice(0, 6) : facets.slice(0, 6);
  const low = top.filter((f) => (f.enjoyment ?? 0) < 0 && !shown.includes(f)).slice(-3).reverse();
  const rest = facets.filter((f) => !shown.includes(f) && !low.includes(f));
  const row = (f: DnaFacetX) => (
    <tr key={`${f.dimension}:${f.key}`} className={f.adjusted ? "is-adjusted" : undefined}>
      <th scope="row">
        {f.href ? <Link href={f.href}>{f.value}</Link> : f.value}
        {f.adjusted ? <span className="dna-adj" title="You corrected this">corrected</span> : null}
      </th>
      <td><EnjoyBar v={f.enjoyment} /></td>
      <td className="num">{f.frequency}</td>
      <td className="num">{pct(f.completionRate)}</td>
      <td>
        <span className={`dna-conf c-${f.confidence}`} title={CONF_TEXT[f.confidence]}>n={f.n}</span>
      </td>
      <td>
        <details className="dna-ev">
          <summary>Evidence</summary>
          <ul>
            {f.evidence.map((e, i) => (
              <li key={i}>{e.href ? <Link href={e.href}>{e.text}</Link> : e.text}</li>
            ))}
          </ul>
          <FacetActions dimension={f.dimension} value={f.key} label={f.value} current={f.adjusted ?? null} />
        </details>
      </td>
    </tr>
  );
  return (
    <section className="dna-card" aria-labelledby={`dna-${dim}`}>
      <h2 id={`dna-${dim}`} className="display">{DIM_TITLE[dim]}</h2>
      {!facets.length ? (
        <p className="hint">Nothing recorded yet.</p>
      ) : (
        <div className="dna-scroll">
          <table className="dna-table">
            <thead>
              <tr>
                <th scope="col">{DIM_TITLE[dim]}</th>
                <th scope="col" title="How much more or less than your average you rate titles with it">Enjoyment</th>
                <th scope="col" title="Titles you've experienced with it, rated or not">How often</th>
                <th scope="col" title="Finished ÷ (finished + dropped)">Completion</th>
                <th scope="col" title="Ratings the enjoyment rests on">Sample</th>
                <th scope="col"><span className="tx-sr">Evidence</span></th>
              </tr>
            </thead>
            <tbody>
              {shown.map(row)}
              {low.length ? (
                <tr className="dna-sep"><td colSpan={6}>Rated lowest</td></tr>
              ) : null}
              {low.map(row)}
            </tbody>
          </table>
          {rest.length ? (
            <details className="dna-more">
              <summary>All {facets.length}</summary>
              <table className="dna-table">
                <tbody>{rest.map(row)}</tbody>
              </table>
            </details>
          ) : null}
        </div>
      )}
    </section>
  );
}

export function DnaView({ d }: { d: DnaDashboard }) {
  const { dna } = d;
  const maxDist = Math.max(1, ...d.distribution.map((x) => x.count));
  const maxYear = Math.max(1, ...d.evolution.map((e) => e.entries));
  const maxDay = Math.max(1, ...d.habits.weekday.map((w) => w.entries));
  const totalHabit = d.habits.solo + d.habits.shared;
  if (dna.state === "empty")
    return (
      <div className="empty-state">
        <b>No profile yet</b>
        <p>{dna.basis} Log or rate a few things and your Entertainment DNA will start to take shape.</p>
        <Link className="btn small" href="/watch/all">Go to your library</Link>
      </div>
    );
  return (
    <div className="dna">
      <section className="dna-summary" aria-label="Summary">
        <div className="dna-kpi">
          <span className="dna-kpi-n">{dna.averageRating?.toFixed(2) ?? "—"}★</span>
          <span className="hint">Your average rating{d.ratingSd != null ? ` (spread ±${d.ratingSd.toFixed(2)})` : ""}</span>
        </div>
        <div className="dna-kpi">
          <span className="dna-kpi-n">{d.ratedCount}</span>
          <span className="hint">ratings</span>
        </div>
        <p className="dna-basis">
          Built from {dna.basis.charAt(0).toLowerCase()}{dna.basis.slice(1)}. Enjoyment, how often, completion and popularity are kept apart; popularity isn&apos;t used at all.
        </p>
        {dna.state === "insufficient" ? (
          <p className="dna-warn" role="status">
            Early days: with fewer than 5 ratings every number here is low-confidence. It sharpens as you rate more.
          </p>
        ) : null}
      </section>

      <section className="dna-card" aria-labelledby="dna-formats">
        <h2 id="dna-formats" className="display">Across formats</h2>
        <div className="dna-scroll">
          <table className="dna-table">
            <thead>
              <tr><th scope="col">Format</th><th scope="col">Enjoyment</th><th scope="col">Experienced</th><th scope="col">Rated</th><th scope="col">Avg</th><th scope="col">Finished</th><th scope="col">Dropped</th><th scope="col">Active</th></tr>
            </thead>
            <tbody>
              {d.formats.map((f) => {
                const facet = dna.facets.find((x) => x.dimension === "kind" && x.key === f.type);
                return (
                  <tr key={f.type}>
                    <th scope="row">{f.label}</th>
                    <td><EnjoyBar v={facet?.enjoyment ?? null} /></td>
                    <td className="num">{f.experienced}</td>
                    <td className="num">{f.rated}</td>
                    <td className="num">{f.avg?.toFixed(2) ?? "—"}</td>
                    <td className="num">{f.finished}</td>
                    <td className="num">{f.dropped}</td>
                    <td className="num">{f.active}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <div className="dna-grid">
        <section className="dna-card" aria-labelledby="dna-dist">
          <h2 id="dna-dist" className="display">How you rate</h2>
          <div className="dna-hist" role="list">
            {d.distribution.map((x) => (
              <div key={x.rating} className="dna-hist-col" role="listitem" aria-label={`${x.rating} stars: ${x.count}`}>
                <span className="dna-hist-bar" style={{ height: `${(x.count / maxDist) * 100}%` }} />
                <span className="dna-hist-n">{x.count || ""}</span>
                <span className="dna-hist-x">{Math.floor(x.rating) || ""}{x.rating % 1 ? "½" : ""}</span>
              </div>
            ))}
          </div>
        </section>

        <section className="dna-card" aria-labelledby="dna-habits">
          <h2 id="dna-habits" className="display">Habits</h2>
          <div className="dna-week" role="list">
            {d.habits.weekday.map((w) => (
              <div key={w.day} className="dna-week-col" role="listitem" aria-label={`${w.day}: ${w.entries}`}>
                <span className="dna-week-bar" style={{ height: `${(w.entries / maxDay) * 100}%` }} />
                <span className="dna-hist-x">{w.day.slice(0, 2)}</span>
              </div>
            ))}
          </div>
          <dl className="dna-facts">
            <div><dt>Solo vs shared</dt><dd>{totalHabit ? `${Math.round((d.habits.solo / totalHabit) * 100)}% solo · ${d.habits.shared} shared` : "—"}</dd></div>
            <div><dt>Rewatches</dt><dd>{d.habits.rewatches}</dd></div>
            <div><dt>In a cinema</dt><dd>{d.habits.theater}</dd></div>
            <div><dt>Sessions</dt><dd>{d.habits.sessions.count ? `${d.habits.sessions.count}, median ${d.habits.sessions.medianMin} min` : "none recorded"}</dd></div>
          </dl>
          {d.habits.undated ? <p className="hint">{d.habits.undated} records have no usable date and aren&apos;t in the charts.</p> : null}
        </section>
      </div>

      <section className="dna-card" aria-labelledby="dna-evo">
        <h2 id="dna-evo" className="display">How it has changed</h2>
        {d.evolution.length < 2 ? (
          <p className="hint">Needs dated records from at least two years.</p>
        ) : (
          <ol className="dna-evo">
            {d.evolution.map((e) => (
              <li key={e.year}>
                <span className="dna-evo-year">{e.year}</span>
                <span className="dna-evo-track"><span className="dna-evo-bar" style={{ width: `${(e.entries / maxYear) * 100}%` }} /></span>
                <span className="dna-evo-meta">
                  {e.entries} records{e.avg != null ? ` · avg ${e.avg.toFixed(2)}★ (${e.rated} rated)` : ""}
                  {e.topKind ? ` · mostly ${e.topKind}` : ""}
                  {e.topGenre ? ` · best-rated genre ${e.topGenre}` : ""}
                </span>
              </li>
            ))}
          </ol>
        )}
      </section>

      {DIMS.map((dim) => (
        <FacetTable key={dim} dim={dim} facets={dna.facets.filter((f) => f.dimension === dim)} />
      ))}

      {d.criteria.length ? (
        <section className="dna-card" aria-labelledby="dna-crit">
          <h2 id="dna-crit" className="display">Detailed criteria</h2>
          <ul className="dna-crit">
            {d.criteria.map((c) => (
              <li key={c.key}>
                <b>{c.label}</b> avg {c.avg.toFixed(2)}★ over {c.n}{c.vsOverall != null ? ` · ${c.vsOverall >= 0 ? "+" : ""}${c.vsOverall.toFixed(2)} vs the overall rating` : ""}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="dna-card" aria-labelledby="dna-corr">
        <h2 id="dna-corr" className="display">Your corrections</h2>
        <p className="hint">Corrections steer your profile and recommendations. They never change a rating or any history.</p>
        {d.adjustments.length ? (
          <ul className="dna-corr">
            {d.adjustments.map((a) => (
              <li key={a.id}>
                <span>{a.dimension}: <b>{a.value}</b> — {a.stance.replace("_", " ")}</span>
                <RemoveCorrection dimension={a.dimension} value={a.value} stance={a.stance} />
              </li>
            ))}
          </ul>
        ) : (
          <p className="hint">None yet. Open “Evidence” on any row to correct it.</p>
        )}
      </section>
    </div>
  );
}
