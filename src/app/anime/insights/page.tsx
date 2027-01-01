import Link from "next/link";
import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { AnimeNav } from "@/components/s4/anime/AnimeNav";
import { animeInsights } from "@/lib/s4/anime/analytics";

export const metadata = { title: "Anime insights" };
export const dynamic = "force-dynamic";

/** Library-wide anime analytics; per-title heatmaps and arc comparisons live on each title page. */
export default async function AnimeInsightsPage() {
  await requireOwnerPage("/anime/insights");
  const a = animeInsights();
  const canonTotal = Object.entries(a.canon).filter(([k]) => k !== "myFiller").reduce((s, [, v]) => s + v, 0);
  const canonBars: [string, number][] = [["Canon", a.canon.canon], ["Mixed", a.canon.mixed], ["Anime-original", a.canon.original], ["Filler", a.canon.filler], ["Recap", a.canon.recap], ["Special", a.canon.special], ["Unclassified", a.canon.unclassified]];
  return (
    <Shell active="anime">
      <header className="page-head an-head">
        <div>
          <p className="eyebrow">Anime · Insights</p>
          <h1>Your anime, in numbers</h1>
          <p className="sub">From your own records only. Averages use your ratings and show how many they rest on.</p>
        </div>
        <AnimeNav current="insights" />
      </header>
      <div className="an-insights">
        <section className="panel" aria-labelledby="ai-status">
          <h2 id="ai-status" className="panel-title">Airing vs completed</h2>
          <dl className="an-kpis">
            <div><dt>Series</dt><dd>{a.titles.total}</dd></div>
            <div><dt>Completed</dt><dd>{a.titles.completed}</dd></div>
            <div><dt>Watching</dt><dd>{a.titles.watching}</dd></div>
            <div><dt>Airing now</dt><dd>{a.titles.airing}</dd></div>
          </dl>
          <p className="hint">“Airing now” counts series matched to the catalogue with status Releasing.</p>
        </section>

        <section className="panel" aria-labelledby="ai-canon">
          <h2 id="ai-canon" className="panel-title">Canon vs filler (episodes watched)</h2>
          {canonTotal ? (
            <ul className="an-bars" role="list">
              {canonBars.filter(([, v]) => v).map(([k, v]) => (
                <li key={k}><span>{k}</span><span className="an-meter wide" role="img" aria-label={`${v} episodes`}><span style={{ width: `${(v / canonTotal) * 100}%` }} /></span><span className="an-dim">{v.toLocaleString()}</span></li>
              ))}
            </ul>
          ) : <p className="hint">No watched episodes yet.</p>}
          {a.canon.myFiller > 0 && <p className="hint">You marked {a.canon.myFiller.toLocaleString()} watched episodes as filler yourself.</p>}
          <p className="hint">Classification comes from episode metadata (with its source) — unclassified episodes are not assumed canon.</p>
        </section>

        <section className="panel" aria-labelledby="ai-top">
          <h2 id="ai-top" className="panel-title">Top episodes</h2>
          {a.topEpisodes.length ? (
            <ol className="an-list" role="list">
              {a.topEpisodes.map((e) => <li key={e.episodeId}><Link href={e.href}>{e.title}</Link><span className="an-dim">{e.label}</span><span>{e.rating}★</span></li>)}
            </ol>
          ) : <p className="hint">Rate episodes to see your best ones here ({a.ratedEpisodes} rated so far).</p>}
        </section>

        <section className="panel" aria-labelledby="ai-studios">
          <h2 id="ai-studios" className="panel-title">Studios</h2>
          {a.studios.length ? (
            <ul className="an-list" role="list">
              {a.studios.map((s) => <li key={s.name}><span>{s.name}</span><span className="an-dim">{s.titles} series</span><span>{s.avgRating != null ? `${s.avgRating}★ avg` : "no ratings"}</span></li>)}
            </ul>
          ) : <p className="hint">Studios come from credits you add or from the catalogue.</p>}
        </section>

        <section className="panel" aria-labelledby="ai-voices">
          <h2 id="ai-voices" className="panel-title">Voice actors</h2>
          {a.voices.length ? (
            <ul className="an-list" role="list">
              {a.voices.map((v) => <li key={v.name}><span>{v.favorite ? "★ " : ""}{v.name}</span><span className="an-dim">{v.credits} series</span></li>)}
            </ul>
          ) : <p className="hint">Add voice credits on a title page to track favourite voice actors.</p>}
        </section>

        <section className="panel" aria-labelledby="ai-fr">
          <h2 id="ai-fr" className="panel-title">Franchise completion</h2>
          {a.franchises.length ? (
            <ul className="an-list" role="list">
              {a.franchises.map((f) => <li key={f.id}><Link href={`/franchises/${f.id}`}>{f.name}</Link><span className="an-meter wide" role="img" aria-label={`${f.done} of ${f.total}`}><span style={{ width: `${(f.done / Math.max(1, f.total)) * 100}%` }} /></span><span className="an-dim">{f.done}/{f.total}</span></li>)}
            </ul>
          ) : <p className="hint">No franchises with anime in them yet.</p>}
        </section>

        <section className="panel" aria-labelledby="ai-rw">
          <h2 id="ai-rw" className="panel-title">Rewatches</h2>
          <p>{a.rewatches.episodes ? `${a.rewatches.episodes} episode rewatches across ${a.rewatches.titles} series.` : "No episode rewatches logged yet."}</p>
        </section>
      </div>
    </Shell>
  );
}
