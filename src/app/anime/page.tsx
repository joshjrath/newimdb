import Link from "next/link";
import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { AnimeNav } from "@/components/s4/anime/AnimeNav";
import { Shelf } from "@/components/s4/anime/Shelf";
import { animeHq, DATE_LABEL_TEXT } from "@/lib/s4/anime/hq";
import { posterSrc } from "@/lib/posterSrc";
import { nextFor } from "@/lib/s5/ux/nextUp";

export const metadata = { title: "Anime HQ" };
export const dynamic = "force-dynamic";

export default async function AnimeHqPage() {
  await requireOwnerPage("/anime");
  const hq = animeHq();
  const c = hq.counts;
  return (
    <Shell active="anime">
      <header className="page-head an-head">
        <div>
          <p className="eyebrow">Library · Anime</p>
          <h1>Anime HQ</h1>
          <p className="sub">
            {c.total ? `${c.total} series · ${c.watching} watching · ${c.completed} completed · ${c.planned} planned · ${c.episodesWatched.toLocaleString()} episodes watched` : "Nothing here yet — add an anime from Studio or the seasonal chart."}
          </p>
        </div>
        <AnimeNav current="hq" />
      </header>

      <div className="an-hq">
        <Shelf id="an-watching" title="Continue watching" items={hq.watching} next={nextFor(hq.watching.map((c) => c.id))} empty="Nothing in progress. Start something from your plan list below." more={{ href: "/watch/anime?status=watching", label: "All watching" }} />
        <Shelf id="an-airing" title="Airing now" items={hq.airing} empty="None of your series has a season on air." />

        <Shelf id="an-sequels" title="Sequels waiting for you" items={hq.sequels} empty="No recorded sequels to titles you've finished." />

        <section className="panel an-upcoming" aria-labelledby="an-up">
          <h2 id="an-up" className="panel-title">Upcoming</h2>
          {hq.upcoming.length ? (
            <ul className="an-list" role="list">
              {hq.upcoming.map((u) => (
                <li key={u.id}>
                  <Link href={u.href}>{u.title}</Link>
                  <span className="an-dim">{u.label ?? u.kind}</span>
                  <span className={`an-date d-${u.dateLabel}`}>
                    {u.date ?? "No date"} · <abbr title={u.dateLabel === "estimated" ? "Only the month, quarter or year is known" : u.dateLabel === "unconfirmed" ? "Announced without a confirmed date" : "Confirmed day"}>{DATE_LABEL_TEXT[u.dateLabel]}</abbr>
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="hint">No upcoming anime releases recorded. Dates appear here as the calendar learns them; nothing is guessed.</p>
          )}
        </section>


        <section className="panel an-recent" aria-labelledby="an-recent">
          <h2 id="an-recent" className="panel-title">Recently watched episodes</h2>
          {hq.recent.length ? (
            <ol className="an-list" role="list">
              {hq.recent.map((r) => (
                <li key={r.episodeId}>
                  <Link href={r.href}>{r.title}</Link>
                  <span className="an-dim">{r.label}{r.episodeTitle ? ` — ${r.episodeTitle}` : ""}</span>
                  <span className="an-dim">{r.rating != null ? `${r.rating}★ · ` : ""}{r.at.slice(0, 10)}</span>
                </li>
              ))}
            </ol>
          ) : (
            <p className="hint">Episodes you mark watched show up here.</p>
          )}
        </section>

        <Shelf id="an-planned" title="Planned" items={hq.planned} empty="Your plan-to-watch list is empty." more={{ href: "/watch/anime?status=plan", label: "All planned" }} />
        <Shelf id="an-backlog" title="Backlog" items={hq.backlog} empty="No backlog: nothing on hold, nothing planned for over six months." />
        <Shelf id="an-favs" title="Favourites" items={hq.favorites} empty="Series you rate 4.5★ or more appear here." />

        <section className="panel" aria-labelledby="an-fr">
          <div className="an-shelf-head">
            <h2 id="an-fr" className="panel-title">Franchise progress</h2>
            <Link className="an-more" href="/franchises">All franchises →</Link>
          </div>
          {hq.franchises.length ? (
            <ul className="an-list" role="list">
              {hq.franchises.map((f) => (
                <li key={f.id}>
                  <Link href={f.href}>{f.name}</Link>
                  <span className="an-meter wide" role="img" aria-label={`${f.done} of ${f.total} finished`}><span style={{ width: `${(f.done / Math.max(1, f.total)) * 100}%` }} /></span>
                  <span className="an-dim">{f.done}/{f.total}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="hint">Group related series, films and manga into a franchise to see progress here.</p>
          )}
        </section>

        <section className="panel" aria-labelledby="an-ad">
          <h2 id="an-ad" className="panel-title">Manga &amp; source progress</h2>
          {hq.adaptations.length ? (
            <ul className="an-list" role="list">
              {hq.adaptations.map((p) => (
                <li key={`${p.anime.id}-${p.source.id}`}>
                  <span><Link href={p.anime.href}>{p.anime.title}</Link> ↔ <Link href={p.source.href}>{p.source.title}</Link></span>
                  <span className="an-dim">{p.line}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="hint">Link an anime to its manga (relation “Original source”) and record chapter mappings on the title page to see where to continue reading.</p>
          )}
        </section>

        <section className="panel" aria-labelledby="an-recs">
          <div className="an-shelf-head">
            <h2 id="an-recs" className="panel-title">Recommended for you</h2>
            <Link className="an-more" href="/recommended?for=anime">More →</Link>
          </div>
          {hq.recs.items.length ? (
            <>
              <ul className="an-row" role="list">
                {hq.recs.items.map((r) => (
                  <li key={r.key}>
                    <a className="an-card" href={r.href ?? "#"}>
                      <span className="an-art">
                        {posterSrc(r.posterUrl) ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={posterSrc(r.posterUrl)!} alt="" loading="lazy" decoding="async" />
                        ) : (
                          <span className="an-art-fallback" aria-hidden="true">{r.title.slice(0, 2)}</span>
                        )}
                        {r.origin !== "library" && <span className="an-badge">{r.origin === "cached" ? "Catalogue" : r.origin}</span>}
                      </span>
                      <span className="an-card-title">{r.title}</span>
                      <span className="an-card-line">{r.reason}</span>
                    </a>
                  </li>
                ))}
              </ul>
              {hq.recs.basis && <p className="hint">Based on {hq.recs.basis}.</p>}
            </>
          ) : (
            <p className="hint">{hq.recs.state === "insufficient" ? "Rate a few more titles to get anime picks." : "No anime picks right now."}</p>
          )}
        </section>
      </div>
    </Shell>
  );
}
