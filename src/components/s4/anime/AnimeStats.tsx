import type { ArcStat, HeatmapRow, SeasonStat } from "@/lib/s4/anime/analytics";

/** Per-title analytics (server-rendered): episode heatmap, season progression, arc comparison. */
export function AnimeStats({ heat, seasons, arcs }: { heat: { rows: HeatmapRow[]; truncated: boolean; rated: number; total: number }; seasons: SeasonStat[]; arcs: ArcStat[] }) {
  const tone = (r: number | null, s: number) => (s === 2 ? "sk" : s === 0 ? "un" : r == null ? "nr" : `r${Math.round(r * 2)}`);
  return (
    <div className="an-stats">
      <section aria-labelledby="as-heat">
        <h3 id="as-heat" className="an-h3">Episode heatmap</h3>
        <p className="hint">{heat.rated} of {heat.total} episodes rated. Darker = your higher rating; hollow = not watched; striped = skipped.{heat.truncated ? " Very long series: the first 3,000 episodes are shown." : ""}</p>
        <div className="an-heat-legend" aria-hidden="true"><span className="c un" />not watched <span className="c nr" />watched, unrated <span className="c r4" />2★ <span className="c r7" />3.5★ <span className="c r10" />5★</div>
        {heat.rows.map((row) => (
          <div key={row.segmentId} className="an-heat-row">
            <span className="an-heat-label">{row.label}</span>
            <span className="an-heat-cells" role="img" aria-label={`${row.label}: ${row.cells.filter((c) => c[2] === 1).length} of ${row.cells.length} watched${row.cells.some((c) => c[1] != null) ? `, average ${(row.cells.filter((c) => c[1] != null).reduce((s, c) => s + (c[1] ?? 0), 0) / Math.max(1, row.cells.filter((c) => c[1] != null).length)).toFixed(2)}★` : ""}`}>
              {row.cells.map(([n, r, s]) => <span key={n} className={`c ${tone(r, s)}`} title={`Ep ${n}${r != null ? ` · ${r}★` : ""}`} />)}
            </span>
          </div>
        ))}
      </section>
      <section aria-labelledby="as-seasons">
        <h3 id="as-seasons" className="an-h3">Season progression</h3>
        <table className="an-table">
          <thead><tr><th scope="col">Season</th><th scope="col">Watched</th><th scope="col">Your average</th></tr></thead>
          <tbody>
            {seasons.map((s) => (
              <tr key={s.segmentId}><th scope="row">{s.label}</th><td>{s.watched}/{s.episodes}</td><td>{s.avgRating != null ? `${s.avgRating}★ (${s.rated} rated)` : "—"}</td></tr>
            ))}
          </tbody>
        </table>
      </section>
      {arcs.length > 0 && (
        <section aria-labelledby="as-arcs">
          <h3 id="as-arcs" className="an-h3">Arc comparison</h3>
          <table className="an-table">
            <thead><tr><th scope="col">Arc</th><th scope="col">Watched</th><th scope="col">Avg episode</th><th scope="col">Your arc rating</th></tr></thead>
            <tbody>
              {arcs.map((a) => (
                <tr key={a.id}><th scope="row">{a.name ?? <em className="an-dim">Hidden until you reach it</em>}</th><td>{a.watched}/{a.episodes}</td><td>{a.avgEpisode != null ? `${a.avgEpisode}★ (${a.rated})` : "—"}</td><td>{a.yourRating != null ? `${a.yourRating}★` : "—"}</td></tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}
