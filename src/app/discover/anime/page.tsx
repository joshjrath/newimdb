import Link from "next/link";
import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { DiscoverCard } from "@/components/discover/DiscoverCard";
import { DiscoverFilters } from "@/components/discover/DiscoverFilters";
import { discoverBrowse, type BrowseQuery } from "@/lib/repo/discover";
import { plural } from "@/lib/domain/text";

export const metadata = { title: "Browse anime" };

export default async function BrowseAnime({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireOwnerPage("/discover/anime");
  const sp = await searchParams;
  const q: BrowseQuery = {
    q: sp.q,
    genre: sp.genre,
    tag: sp.tag,
    format: sp.format,
    from: Number(sp.from) || undefined,
    to: Number(sp.to) || undefined,
    sort: (["match", "score", "popular", "new"] as const).find((s) => s === sp.sort) ?? "match",
    hideMine: sp.mine === "hide",
    firstParts: sp.parts !== "all",
    page: Number(sp.page) || 1,
  };
  const r = discoverBrowse(q);
  const page = q.page ?? 1;
  const href = (n: number) => `/discover/anime?${new URLSearchParams({ ...Object.fromEntries(Object.entries(sp).filter((e): e is [string, string] => Boolean(e[1]))), page: String(n) })}`;
  return (
    <Shell active="recommended">
      <Link className="crumb" href="/recommended?for=anime">← Anime recommendations</Link>
      <header className="page-head">
        <div>
          <h1>Browse anime</h1>
          <p className="sub">{plural(r.total, "title", "titles")} · ordered {q.sort === "match" ? "by how well they fit you" : q.sort === "score" ? "by AniList score" : q.sort === "popular" ? "by popularity" : "newest first"}</p>
        </div>
      </header>
      <DiscoverFilters genres={r.genres} tags={r.tags} />
      {r.cards.length ? (
        <div className="db-grid">
          {r.cards.map((c) => <DiscoverCard key={c.id} c={c} />)}
        </div>
      ) : (
        <p className="empty-state">Nothing matches. Try fewer filters.</p>
      )}
      {r.total > 48 && (
        <nav className="pager" aria-label="Pages">
          {page > 1 && <Link className="btn" href={href(page - 1)}>← Previous</Link>}
          <span>Page {page} of {Math.ceil(r.total / 48)}</span>
          {page * 48 < r.total && <Link className="btn" href={href(page + 1)}>Next →</Link>}
        </nav>
      )}
    </Shell>
  );
}
