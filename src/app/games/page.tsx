import Link from "next/link";
import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { Poster } from "@/components/Poster";
import { Stars } from "@/components/Stars";
import { getSettings } from "@/lib/repo/eco/prefs";
import { bossRanking, gamesOverview, listGames, shieldBosses } from "@/lib/s4/track/games";
import { fmtMinutes } from "@/lib/s4/track/labels";

export const metadata = { title: "Games" };
type SP = Record<string, string | undefined>;
const STATUS: [string, string][] = [["", "All"], ["watching", "Playing"], ["plan", "Want to play"], ["completed", "Finished"], ["on_hold", "On hold"], ["dropped", "Abandoned"]];
const SORTS: [string, string][] = [["recent", "Recently played"], ["time", "Most time recorded"], ["rating", "Your rating"], ["title", "Title"]];

const href = (sp: SP, patch: SP) => {
  const q = new URLSearchParams(Object.entries({ ...sp, ...patch }).filter(([, v]) => v) as [string, string][]);
  if (!("page" in patch)) q.delete("page");
  return `/games${q.toString() ? `?${q}` : ""}`;
};

export default async function GamesPage({ searchParams }: { searchParams: Promise<SP> }) {
  await requireOwnerPage("/games");
  const sp = await searchParams;
  const sort = (["recent", "time", "rating", "title"].includes(sp.sort ?? "") ? sp.sort : "recent") as "recent" | "time" | "rating" | "title";
  const page = Math.max(1, Number(sp.page) || 1);
  const o = gamesOverview();
  const r = listGames({ status: sp.status || undefined, platform: sp.platform?.slice(0, 60) || undefined, q: sp.q?.slice(0, 100) || undefined, sort, page });
  const bosses = shieldBosses(bossRanking({ limit: 8 }), getSettings().spoilerShield);
  const pages = Math.max(1, Math.ceil(r.total / r.pageSize));
  return (
    <Shell active="games">
      <header className="page-head">
        <div>
          <p className="eyebrow">Library</p>
          <h1>Games</h1>
          <p className="sub">Playthroughs, quests, bosses, achievements and DLC, each tracked on its own. Time shown is only what you recorded.</p>
        </div>
        <Link className="btn glass" href="/watch/games">Full game library →</Link>
      </header>
      <dl className="trk-facts">
        <div><dt>Games</dt><dd>{o.total}</dd></div>
        <div><dt>Playing</dt><dd>{o.playing}</dd></div>
        <div><dt>Finished</dt><dd>{o.finished}</dd></div>
        <div><dt>Recorded play time</dt><dd>{o.recordedMin ? fmtMinutes(o.recordedMin) : "—"}</dd></div>
      </dl>
      <nav className="trk-filters" aria-label="Filter games">
        <div className="seg">{STATUS.map(([k, l]) => <Link key={k} href={href(sp, { status: k || undefined })} aria-current={(sp.status ?? "") === k ? "page" : undefined}>{l}</Link>)}</div>
        <form action="/games" className="trk-search">
          {sp.status && <input type="hidden" name="status" value={sp.status} />}
          <select className="select" name="sort" aria-label="Sort" defaultValue={sort}>{SORTS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
          {o.platforms.length > 0 && <select className="select" name="platform" aria-label="Platform" defaultValue={sp.platform ?? ""}><option value="">All platforms</option>{o.platforms.map((p) => <option key={p.name} value={p.name}>{p.name} ({p.count})</option>)}</select>}
          <input className="input" type="search" name="q" aria-label="Search games" placeholder="Search" defaultValue={sp.q ?? ""} />
          <button className="btn small">Apply</button>
        </form>
      </nav>
      {r.items.length === 0 ? (
        <div className="empty-state"><p>No games match.</p><p className="hint"><Link href="/studio/new">Add a game</Link> to start tracking playthroughs.</p></div>
      ) : (
        <ul className="trk-grid">
          {r.items.map((g) => (
            <li key={g.id}>
              <Link href={g.href} className="trk-card">
                <Poster url={g.posterUrl} title={g.title} />
                <span className="tile-text">
                  <b>{g.title}</b>
                  <small>{[g.platform, g.recordedMin ? `${fmtMinutes(g.recordedMin)} recorded` : null].filter(Boolean).join(" · ") || "No time recorded"}</small>
                  <small>{[g.percent != null ? `${g.percent}% (you set)` : null, g.itemsTotal ? `${g.itemsDone}/${g.itemsTotal} tracked` : null, g.subtype === "visual_novel" ? "Visual novel" : null].filter(Boolean).join(" · ")}</small>
                  {g.rating != null && <Stars value={g.rating} size={12} />}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {pages > 1 && (
        <nav className="pager" aria-label="Pages">
          {page > 1 && <Link className="btn small ghost" href={href(sp, { page: String(page - 1) })}>← Previous</Link>}
          <span>Page {page} of {pages}</span>
          {page < pages && <Link className="btn small ghost" href={href(sp, { page: String(page + 1) })}>Next →</Link>}
        </nav>
      )}
      <section className="panel trk-bosses" aria-labelledby="boss-h">
        <h2 id="boss-h">Top bosses</h2>
        {bosses.length ? (
          <ol>{bosses.map((b) => <li key={b.id}>{b.withheld ? <em className="trk-withheld">Hidden (not defeated yet)</em> : b.title} <small>· <Link href={b.href}>{b.game}</Link></small> <Stars value={b.rating} size={12} /></li>)}</ol>
        ) : (
          <p className="hint">Rate bosses on a game&apos;s page to build your ranking. Only your ratings are used.</p>
        )}
      </section>
    </Shell>
  );
}
