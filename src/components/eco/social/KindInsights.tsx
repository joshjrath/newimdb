import Link from "next/link";
import { TYPE_LABEL, TYPE_TO_CATEGORY, type MediaType } from "@/lib/domain/types";
import type { KindInsight } from "@/lib/repo/eco/insights";

const hm = (min: number) => (min < 60 ? `${min} min` : `${Math.floor(min / 60).toLocaleString()} h${min % 60 ? ` ${min % 60} min` : ""}`);

/**
 * Insights per format, side by side. Each format keeps its own units (films, episodes, chapters,
 * pages, sessions) and they are never added together. Time is labelled recorded or estimated.
 */
export function KindInsights({ data, rangeLabel, ratings }: { data: KindInsight[]; rangeLabel: string; ratings: { type: string; rating: number; n: number }[] }) {
  if (!data.length) return null;
  const steps = [0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5];
  return (
    <section id="formats" className="ki" aria-labelledby="ki-h">
      <header className="ki-head">
        <h2 id="ki-h">Every format</h2>
        <p className="hint">
          In {rangeLabel}. Each format counts in its own units; they are never added together. <b>Recorded</b> time comes from sessions you timed or logged; <b>estimated</b> time comes from screen runtimes. Reading and play time are never estimated.
        </p>
      </header>
      <div className="ki-grid">
        {data.map((k) => {
          const dist = steps.map((s) => ratings.find((r) => r.type === k.type && r.rating === s)?.n ?? 0);
          const max = Math.max(1, ...dist);
          const cat = TYPE_TO_CATEGORY[k.type as MediaType];
          return (
            <article key={k.type} className={`ki-card t-${k.type}`} aria-labelledby={`ki-${k.type}`}>
              <header>
                <h3 id={`ki-${k.type}`}>
                  <Link href={cat ? `/watch/${cat}` : "/watch/all"}>{TYPE_LABEL[k.type as MediaType] ?? k.type}</Link>
                </h3>
                <small>{k.titles.toLocaleString()} in library</small>
              </header>
              <dl className="ki-units">
                {k.units.map((u) => (
                  <div key={u.label}>
                    <dd>{u.value.toLocaleString()}</dd>
                    <dt>{u.label}</dt>
                  </div>
                ))}
              </dl>
              <p className="ki-time">
                {k.time.recordedMin > 0 && <span className="rec">{hm(k.time.recordedMin)} recorded</span>}
                {k.time.estimatedMin > 0 && <span className="est">≈ {hm(k.time.estimatedMin)} estimated</span>}
                {k.time.recordedMin === 0 && k.time.estimatedMin === 0 && <span className="hint">No time recorded</span>}
              </p>
              <p className="ki-status">
                <span>{k.finished} finished</span>
                <span>{k.inProgress} in progress</span>
                <span>{k.planned} planned</span>
                {k.dropped > 0 && <span>{k.dropped} dropped</span>}
              </p>
              {k.rated > 0 && (
                <div className="ki-dist" aria-label={`Ratings for ${TYPE_LABEL[k.type as MediaType]}: average ${k.averageRating}`}>
                  <div className="ki-bars" aria-hidden="true">
                    {dist.map((n, i) => (
                      <span key={i} style={{ height: `${Math.max(n ? 8 : 2, (n / max) * 100)}%` }} title={`${steps[i]}★: ${n}`} />
                    ))}
                  </div>
                  <small>
                    {k.rated} rated · average {k.averageRating?.toFixed(2)}★
                  </small>
                </div>
              )}
              {k.topGenres.length > 0 && <p className="hint ki-genres">{k.topGenres.map((g) => g.name).join(" · ")}</p>}
            </article>
          );
        })}
      </div>
    </section>
  );
}
