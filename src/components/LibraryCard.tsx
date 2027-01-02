import Link from "next/link";
import type { ListItem } from "@/lib/repo/media";
import { excerpt } from "@/lib/domain/text";
import { mediaHref } from "@/lib/domain/links";
import { Stars } from "./Stars";
import { StatusPill } from "./StatusPill";
import { Poster } from "./Poster";
import { ProgressBar } from "./ProgressBar";
import { formatDate } from "@/lib/format";
import { TYPE_LABEL } from "@/lib/domain/types";
import { segmentCode, type Returning } from "@/lib/domain/progress";
import { CardActions } from "./hub/CardActions";

const DONE_WORD: Partial<Record<string, string>> = { game: "Played", book: "Read", manga: "Read", comic: "Read" };

export function LibraryCard({ m, returning, showType }: { m: ListItem; returning?: Returning; /** All Media: say what kind it is. */ showType?: boolean }) {
  const r = m.review;
  return (
    <article className="card">
      {/* the badge sits on the poster's corner, clear of the quick-actions button in the card's corner */}
      <div className="card-cover">
        <Poster url={m.posterUrl} title={m.title} />
        {returning && (
          <Link
            className={`card-new-season ${returning.state}`}
            href={`${mediaHref(m)}?segment=${returning.segment.id}#seg-${returning.segment.id}`}
            title={`${returning.state === "out" ? "A new season is out since you finished" : "A new season has been announced"} (${segmentCode(returning.segment)})`}
          >
            {returning.state === "out" ? "New" : "Soon"}<span className="cns-seg"> · {segmentCode(returning.segment)}</span>
          </Link>
        )}
      </div>
      <CardActions m={{ id: m.id, type: m.type, title: m.title, version: m.version, href: mediaHref(m), review: { rating: r.rating, status: r.status, watchedOn: r.watchedOn, watchedIn: r.watchedIn } }} />
      <div className="card-body">
        <h3 className="card-title">
          <Link href={mediaHref(m)}>{m.title}</Link>
        </h3>
        <div className="card-meta">
          {showType && <span className={`kind-tag t-${m.type}`}>{TYPE_LABEL[m.type]}</span>}
          {m.year && <span>{m.year}</span>}
          <Stars value={r.rating} />
          <StatusPill status={r.status} type={m.type} />
        </div>
        {m.imdb && (
          <div className="card-imdb">
            <span className="imdb-badge" title={m.imdb.votes ? `${m.imdb.votes.toLocaleString("en-GB")} votes on IMDb` : "IMDb rating"}>
              <b>IMDb</b> {m.imdb.rating.toFixed(1)}
            </span>
          </div>
        )}
        {r.body &&
          (r.spoiler ? (
            <p className="card-excerpt spoiler">Contains spoilers. Open to read.</p>
          ) : (
            <p className="card-excerpt">{excerpt(r.body, 70)}</p>
          ))}
        {m.progress && <ProgressBar p={m.progress} />}
        {m.kindProgress && (
          <div className={`kind-progress t-${m.type}`} title={m.kindProgress.label}>
            {m.kindProgress.percent != null && (
              <span className="kp-track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={m.kindProgress.percent} aria-label={m.kindProgress.label}>
                <span className="kp-fill" style={{ width: `${m.kindProgress.percent}%` }} />
              </span>
            )}
            <span className="kp-label">{m.kindProgress.label}</span>
          </div>
        )}
        <div className="card-meta">
          {r.watchedIn && <span className={`where-badge ${r.watchedIn}`}>{r.watchedIn === "theater" ? "🎬 Theater" : "📺 Streaming"}</span>}
          {r.watchedOn && <span>{DONE_WORD[m.type] ?? "Watched"} {formatDate(r.watchedOn)}</span>}
          {m.rewatches > 0 && (
            <span className="rewatch-badge" title={`Watched ${m.rewatches + 1} times`}>
              ↻ {m.rewatches}
            </span>
          )}
          {m.people.length > 0 && <span>With {m.people.map((p) => p.name).join(", ")}</span>}
          {m.tags.length > 0 && <span className="tags">{m.tags.join(", ")}</span>}
        </div>
      </div>
    </article>
  );
}
