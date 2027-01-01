import Link from "next/link";
import { notFound } from "next/navigation";
import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { Poster } from "@/components/Poster";
import { DiscoverCard } from "@/components/discover/DiscoverCard";
import { formatLabel, stars } from "@/lib/domain/discoverText";
import { TitleActions } from "@/components/discover/TitleActions";
import { discoverTitle } from "@/lib/repo/discover";
import { getCatalog } from "@/lib/repo/catalog";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  return { title: getCatalog(Number((await params).id))?.title ?? "Anime" };
}

const REL: Record<string, string> = { PREQUEL: "Before this", SEQUEL: "Next", PARENT: "Main story", SIDE_STORY: "Side story", SPIN_OFF: "Spin-off", ALTERNATIVE: "Another version", SUMMARY: "Recap" };
const SOURCE: Record<string, string> = { MANGA: "Manga", LIGHT_NOVEL: "Light novel", ORIGINAL: "Original", VISUAL_NOVEL: "Visual novel", NOVEL: "Novel", WEB_NOVEL: "Web novel", VIDEO_GAME: "Game" };

export default async function DiscoverTitlePage({ params }: { params: Promise<{ id: string }> }) {
  const id = Number((await params).id);
  await requireOwnerPage(`/discover/anime/${id}`);
  const p = Number.isInteger(id) ? discoverTitle(id) : null;
  if (!p) notFound();
  const { entry: e, card: c } = p;
  const tags = e.tags.filter((t) => !t.spoiler && t.rank >= 50).slice(0, 14);
  const follows = p.related.find((r) => r.type === "PREQUEL" && r.card?.mine);
  return (
    <Shell active="recommended">
      <Link className="crumb" href="/recommended?for=anime">← Anime recommendations</Link>
      <article className="dt" style={e.color ? ({ "--dt": e.color } as React.CSSProperties) : undefined}>
        <div className="dt-hero">
          <Poster url={e.cover} title={e.title} priority />
          <div className="dt-head">
            <h1>{e.title}</h1>
            {e.romaji && e.romaji !== e.title && <p className="dt-alt" lang="ja-Latn">{e.romaji}</p>}
            <p className="dt-meta">
              {[e.year, formatLabel(e.format), e.episodes && e.format !== "MOVIE" ? `${e.episodes} episodes` : null, e.duration ? `${e.duration} min` : null, e.source ? SOURCE[e.source] ?? null : null, e.studios[0]]
                .filter(Boolean)
                .join(" · ")}
              {e.status === "RELEASING" && <span className="dt-airing">Airing</span>}
              {e.status === "NOT_YET_RELEASED" && <span className="dt-airing soon">Not out yet</span>}
            </p>
            <div className="dt-fit">
              {c.mine ? (
                <Link className="dt-mine" href={c.mine.href}>In your list{c.mine.status ? ` · ${c.mine.status === "plan" ? "Plan to watch" : c.mine.status}` : ""} →</Link>
              ) : (
                <>
                  <span className="dt-match"><b>{c.match}%</b> match</span>
                  <span className="dt-pred" title="What your ratings suggest you'd give it">You&apos;d likely rate it <b>{stars(c.predicted)}</b> <small>({c.predicted})</small></span>
                </>
              )}
              {e.score != null && <span className="dt-aud">AniList <b>{e.score}%</b> · {e.popularity.toLocaleString("en-GB")} fans</span>}
            </div>
            {!c.mine && <TitleActions id={e.anilistId} title={e.title} into={follows?.card?.mine?.mediaId ?? null} intoTitle={follows?.card?.title ?? null} />}
            {e.genres.length > 0 && (
              <div className="chips">
                {e.genres.map((g) => <Link key={g} className="chip" href={`/discover/anime?genre=${encodeURIComponent(g)}`}>{g}</Link>)}
              </div>
            )}
          </div>
        </div>

        {(p.reasons.length > 0 || c.fans.length > 0) && !c.mine && (
          <section className="panel dt-why" aria-labelledby="why-h">
            <h2 id="why-h">Why it fits you (or doesn&apos;t)</h2>
            <p className="hint">From {p.examples} anime you&apos;ve rated or dropped: how far above or below your average you rate shows with each of these.</p>
            <ul>
              {p.reasons.map((r) => (
                <li key={r.label} className={r.value > 0 ? "up" : "down"}>
                  <span>{r.label}</span>
                  <i style={{ width: `${Math.min(100, Math.abs(r.value) * 220)}%` }} />
                </li>
              ))}
            </ul>
            {c.fans.length > 0 && (
              <p>
                Fans of {c.fans.map((f, i) => <span key={f}>{i > 0 && " and "}<b>{f}</b></span>)}, which you rated highly, recommend it.
              </p>
            )}
          </section>
        )}

        {e.description && (
          <section className="panel dt-about" aria-labelledby="about-h">
            <h2 id="about-h">About</h2>
            <p>{e.description}</p>
            {tags.length > 0 && (
              <div className="dt-tags">
                {tags.map((t) => (
                  <Link key={t.name} className="dt-tag" href={`/discover/anime?tag=${encodeURIComponent(t.name)}`} style={{ "--rank": `${t.rank}%` } as React.CSSProperties}>
                    {t.name} <small>{t.rank}%</small>
                  </Link>
                ))}
              </div>
            )}
          </section>
        )}

        {p.related.some((r) => r.card) && (
          <section className="dh-row" aria-labelledby="rel-h">
            <header><h2 id="rel-h">In this series</h2></header>
            <div className="dh-strip">
              {p.related.filter((r) => r.card).map((r) => <DiscoverCard key={r.id} c={r.card!} extra={REL[r.type] ?? r.type} />)}
            </div>
          </section>
        )}

        {p.similar.length > 0 && (
          <section className="dh-row" aria-labelledby="sim-h">
            <header>
              <h2 id="sim-h">More like this</h2>
              <span className="hint">Alike in what they&apos;re about, then ordered by your taste</span>
            </header>
            <div className="dh-strip">
              {p.similar.map((s) => <DiscoverCard key={s.id} c={s} extra={s.shared.length ? `Also: ${s.shared.join(", ")}` : undefined} />)}
            </div>
          </section>
        )}
      </article>
    </Shell>
  );
}
