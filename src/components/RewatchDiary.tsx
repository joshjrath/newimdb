import Link from "next/link";
import { Poster } from "./Poster";
import { Stars } from "./Stars";
import { mediaHref } from "@/lib/domain/links";
import { plural } from "@/lib/domain/text";
import type { RewatchDiaryEntry } from "@/lib/repo/rewatches";

const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
const monthOf = (d: string) => new Date(`${d.slice(0, 7)}-15T12:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });

/** Movies → Rewatches: every rewatch as a diary, and the films you go back to most. */
export function RewatchDiary({ entries, most, titles }: { entries: RewatchDiaryEntry[]; most: { mediaId: number; title: string; year: number | null; type: RewatchDiaryEntry["type"]; posterUrl: string | null; watches: number }[]; titles: number }) {
  if (!entries.length)
    return (
      <div className="rank-empty">
        <span aria-hidden="true">↻</span>
        <p>No rewatches yet. Open a film you&apos;ve seen and tap <b>+ Log a rewatch</b>. It stays one entry in your library, and each rewatch shows up here.</p>
      </div>
    );
  const months: [string, RewatchDiaryEntry[]][] = [];
  for (const e of entries) {
    const m = monthOf(e.watchedOn);
    if (months.at(-1)?.[0] === m) months.at(-1)![1].push(e);
    else months.push([m, [e]]);
  }
  return (
    <div className="stack">
      <p className="sub">{plural(entries.length, "rewatch", "rewatches")} of {plural(titles, "film", "films")}. Your movie count only counts each film once.</p>
      {most.length > 0 && (
        <section aria-labelledby="most-h" className="stack tight">
          <h2 id="most-h" className="section-h">Most rewatched</h2>
          <div className="rewatch-most">
            {most.map((m, i) => (
              <Link key={m.mediaId} href={mediaHref({ id: m.mediaId, title: m.title, type: m.type })} className="rewatch-most-item">
                <Poster url={m.posterUrl} title={m.title} />
                <span className="rw-times" aria-label={`Watched ${m.watches} times`}>×{m.watches}</span>
                {i === 0 && <span className="rw-crown" aria-hidden="true">↻</span>}
                <b>{m.title}</b>
              </Link>
            ))}
          </div>
        </section>
      )}
      {months.map(([month, list]) => (
        <section key={month} className="rewatch-month" aria-label={month}>
          <h2 className="section-h">{month}</h2>
          <ol className="rewatch-diary">
            {list.map((e) => (
              <li key={e.id}>
                <span className="rd-day">{Number(e.watchedOn.slice(8, 10))}</span>
                <Link href={mediaHref({ id: e.mediaId, title: e.title, type: e.type })} className="rd-poster"><Poster url={e.posterUrl} title={e.title} /></Link>
                <div className="rd-body">
                  <Link href={mediaHref({ id: e.mediaId, title: e.title, type: e.type })} className="rd-title">{e.title}</Link>
                  <span className="rd-meta">
                    {e.year && <span>{e.year}</span>}
                    <span className="rd-ord">{ordinal(e.ordinal)} watch</span>
                    {e.watchedIn && <span className={`where-badge ${e.watchedIn}`}>{e.watchedIn === "theater" ? "🎬 Theater" : "📺 Streaming"}</span>}
                  </span>
                  {e.note && <p className="rd-note">{e.note}</p>}
                </div>
                <div className="rd-rating">
                  {e.rating != null ? <Stars value={e.rating} /> : <span className="hint">No rating this time</span>}
                </div>
              </li>
            ))}
          </ol>
        </section>
      ))}
    </div>
  );
}
